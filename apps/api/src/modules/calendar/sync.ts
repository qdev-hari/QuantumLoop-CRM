// Keeps each connected person's "QuantumLoop CRM" Google calendar in step with the CRM.
//
// Every minute the job works out the events a person should have (dated tasks assigned to them or
// created by them with nobody assigned, their reminders, follow-ups on leads they own, and the
// meetings they are in), compares
// each with the hash of what was last sent, and sends only the differences. Nothing in the task, reminder or lead code has to remember
// to call it, and a missed run (Google down, server restart) is caught up by the next one.
import { closedStages, findField, optionLabel, stageLabel } from "@crm/shared/records";
import { addDays, todayIst } from "@crm/shared/time";
import { and, eq, gte, inArray, isNotNull, isNull, ne, notInArray, or, type SQL, sql } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { db } from "../../db/client";
import {
  calendarConnections,
  calendarEvents,
  companies,
  leads,
  meetingPeople,
  meetings,
  personalReminders,
  projects,
  users,
  workTaskAssignees,
  workTasks,
} from "../../db/schema";
import { env } from "../../env";
import type { AppEnv } from "../../lib/context";
import { perTenant } from "../../tenancy/context";
import { leadConfig, taskConfig } from "../customize/service";
import { toWall } from "../reminders/recurrence";
import {
  contentHash,
  eventId,
  type Kind,
  leadEvent,
  meetingEvent,
  reminderEvent,
  type TaskRow,
  taskEvent,
} from "./events";
import { accessToken, calendarApi, forgetAccessToken, GoogleError, type GoogleEvent } from "./google";
import { unseal } from "./secrets";

/** Items dated before this many days ago are left alone in Google once sent. */
const LOOKBACK_DAYS = 30;
/** Google calls per person per run; a first sync of a long list finishes over a few minutes. */
const MAX_CALLS = 120;

type Wanted = Map<string, { kind: Kind; itemId: number; event: GoogleEvent }>;
const keyOf = (kind: Kind, itemId: number) => `${kind}:${itemId}`;

/** The events a person should have, for the items matching `scope` (a date window, or some ids). */
async function wantedEvents(
  userId: number,
  scope: { since: string } | { ids: Record<Kind, number[]> },
): Promise<Wanted> {
  const wanted: Wanted = new Map();
  const ids = "ids" in scope ? scope.ids : null;
  const since = "since" in scope ? scope.since : null;
  const sinceAt = since ? new Date(`${since}T00:00:00+05:30`) : null;

  if (!ids || ids.task.length) {
    const assigned = sql`EXISTS (SELECT 1 FROM ${workTaskAssignees} a WHERE a.task_id = ${workTasks.id} AND a.user_id = ${userId})`;
    const unassigned = sql`NOT EXISTS (SELECT 1 FROM ${workTaskAssignees} a WHERE a.task_id = ${workTasks.id})`;
    const taskScope: SQL[] = [
      // Assigned to them, or theirs: created by them with nobody assigned.
      or(assigned, and(eq(workTasks.createdBy, userId), unassigned))!,
      or(isNotNull(workTasks.startDate), isNotNull(workTasks.dueDate))!,
    ];
    if (since) taskScope.push(sql`coalesce(${workTasks.dueDate}, ${workTasks.startDate}) >= ${since}`);
    if (ids) taskScope.push(inArray(workTasks.id, ids.task));
    const tasks: TaskRow[] = await db
      .select({
        id: workTasks.id,
        title: workTasks.title,
        description: workTasks.description,
        status: workTasks.status,
        closedAs: workTasks.closedAs,
        priority: workTasks.priority,
        startDate: workTasks.startDate,
        dueDate: workTasks.dueDate,
        startTime: workTasks.startTime,
        dueTime: workTasks.dueTime,
        estimateMinutes: workTasks.estimateMinutes,
        projectName: projects.name,
      })
      .from(workTasks)
      .leftJoin(projects, eq(projects.id, workTasks.projectId))
      .where(and(...taskScope));
    const setup = tasks.length ? await taskConfig() : null;
    const priorities = (setup && findField(setup, "priority")?.options) ?? [];
    for (const t of tasks) {
      const event = taskEvent(
        {
          ...t,
          status: stageLabel(setup!, t.status),
          priority: t.priority && optionLabel(priorities, t.priority),
        },
        userId,
      );
      if (event) wanted.set(keyOf("task", t.id), { kind: "task", itemId: t.id, event });
    }
  }

  if (!ids || ids.reminder.length) {
    const reminderScope: SQL[] = [eq(personalReminders.userId, userId)];
    if (sinceAt)
      reminderScope.push(
        or(
          gte(personalReminders.remindAt, sinceAt),
          and(ne(personalReminders.repeatUnit, ""), eq(personalReminders.completed, false)),
        )!,
      );
    if (ids) reminderScope.push(inArray(personalReminders.id, ids.reminder));
    const reminders = await db
      .select()
      .from(personalReminders)
      .where(and(...reminderScope));
    for (const r of reminders) {
      const event = reminderEvent({ ...r, remindAt: toWall(r.remindAt) }, userId);
      wanted.set(keyOf("reminder", r.id), { kind: "reminder", itemId: r.id, event });
    }
  }

  if (!ids || ids.lead.length) {
    const config = await leadConfig();
    const leadScope: SQL[] = [
      eq(leads.ownerId, userId),
      isNotNull(leads.followUpDate),
      notInArray(leads.stage, closedStages(config)),
    ];
    if (since) leadScope.push(gte(leads.followUpDate, since));
    if (ids) leadScope.push(inArray(leads.id, ids.lead));
    const rows = await db
      .select({
        id: leads.id,
        name: leads.name,
        phone: leads.phone,
        stage: leads.stage,
        followUpDate: leads.followUpDate,
        companyName: companies.name,
        followupNote: leads.followupNote,
      })
      .from(leads)
      .leftJoin(companies, eq(companies.id, leads.companyId))
      .where(and(...leadScope));
    for (const l of rows) {
      const event = leadEvent(
        { ...l, stage: stageLabel(config, l.stage), followUpDate: l.followUpDate! },
        userId,
      );
      wanted.set(keyOf("lead", l.id), { kind: "lead", itemId: l.id, event });
    }
  }

  if (!ids || ids.meeting.length) {
    const meetingScope: SQL[] = [
      sql`EXISTS (SELECT 1 FROM ${meetingPeople} p WHERE p.meeting_id = ${meetings.id} AND p.user_id = ${userId})`,
      isNull(meetings.cancelledAt),
    ];
    if (sinceAt) meetingScope.push(gte(meetings.startsAt, sinceAt));
    if (ids) meetingScope.push(inArray(meetings.id, ids.meeting));
    const rows = await db
      .select({
        id: meetings.id,
        title: meetings.title,
        notes: meetings.notes,
        startsAt: meetings.startsAt,
        durationMinutes: meetings.durationMinutes,
        meetUrl: meetings.meetUrl,
        createdBy: meetings.createdBy,
        by: users.name,
      })
      .from(meetings)
      .leftJoin(users, eq(users.id, meetings.createdBy))
      .where(and(...meetingScope));
    for (const m of rows) {
      const event = meetingEvent(
        { ...m, startsAt: toWall(m.startsAt), by: m.createdBy === userId ? null : m.by },
        userId,
      );
      wanted.set(keyOf("meeting", m.id), { kind: "meeting", itemId: m.id, event });
    }
  }
  return wanted;
}

export type SyncResult = { status: string; created: number; updated: number; removed: number; more: boolean };

class CalendarGone extends Error {}

const inFlightOf = perTenant(() => new Map<number, Promise<SyncResult | null>>());
const queuedOf = perTenant(() => new Map<number, Promise<SyncResult | null>>());

/**
 * Brings one person's Google calendar up to date. Never throws: problems are saved on the
 * connection. Runs for one person never overlap, so two never race to create the calendar or the
 * same event: a call while one is running gets one more run after it (shared by every such call),
 * which sees whatever changed meanwhile.
 */
export function syncUser(userId: number, now?: Date): Promise<SyncResult | null> {
  const inFlight = inFlightOf();
  const queued = queuedOf();
  const running = inFlight.get(userId);
  if (running) {
    let next = queued.get(userId);
    if (!next) {
      next = running.then(() => {
        queued.delete(userId);
        return syncUser(userId);
      });
      queued.set(userId, next);
    }
    return next;
  }
  const run = runSync(userId, now ?? new Date()).finally(() => inFlight.delete(userId));
  inFlight.set(userId, run);
  return run;
}

async function runSync(userId: number, now: Date): Promise<SyncResult | null> {
  const [conn] = await db.select().from(calendarConnections).where(eq(calendarConnections.userId, userId));
  if (!conn) return null;
  const result: SyncResult = { status: conn.status, created: 0, updated: 0, removed: 0, more: false };
  if (conn.status === "reconnect" || conn.status === "removed") return result;
  const refreshToken = await unseal(conn.refreshToken);
  const save = async (fields: Partial<typeof calendarConnections.$inferInsert>) => {
    await db.update(calendarConnections).set(fields).where(eq(calendarConnections.userId, userId));
    if (fields.status) result.status = fields.status;
  };
  if (!refreshToken) {
    await save({
      status: "reconnect",
      lastError: "The saved Google access could not be read. Connect again.",
    });
    return result;
  }

  try {
    const google = calendarApi(await accessToken(refreshToken));
    let calendarId = conn.calendarId;
    if (!calendarId) {
      calendarId = await google.createCalendar();
      await save({ calendarId });
    }
    const cal = calendarId;
    let calls = 0;
    const spend = () => {
      calls += 1;
      if (calls > MAX_CALLS) {
        result.more = true;
        return false;
      }
      return true;
    };
    // A 404 on the calendar itself means the person deleted it in Google.
    const onCalendar = async <T>(fn: () => Promise<T>): Promise<T> => {
      try {
        return await fn();
      } catch (err) {
        if (err instanceof GoogleError && err.status === 404) throw new CalendarGone();
        throw err;
      }
    };

    const since = addDays(todayIst(now), -LOOKBACK_DAYS);
    const wanted = await wantedEvents(userId, { since });
    const sent = await db.select().from(calendarEvents).where(eq(calendarEvents.userId, userId));
    const sentByKey = new Map(sent.map((s) => [keyOf(s.kind as Kind, s.itemId), s]));

    // Sent before but not wanted now: still wanted outside the date window (old: stop tracking it),
    // or gone (deleted, unassigned, no date, lead closed): remove the event.
    const missing = sent.filter((s) => !wanted.has(keyOf(s.kind as Kind, s.itemId)));
    if (missing.length) {
      const idsOf = (kind: Kind) => missing.filter((s) => s.kind === kind).map((s) => s.itemId);
      const stillThere = await wantedEvents(userId, {
        ids: {
          task: idsOf("task"),
          reminder: idsOf("reminder"),
          lead: idsOf("lead"),
          meeting: idsOf("meeting"),
        },
      });
      for (const s of missing) {
        if (stillThere.has(keyOf(s.kind as Kind, s.itemId)) || s.detached) {
          await db.delete(calendarEvents).where(eq(calendarEvents.id, s.id));
          continue;
        }
        if (!spend()) break;
        await onCalendar(() => google.deleteEvent(cal, s.googleEventId));
        await db.delete(calendarEvents).where(eq(calendarEvents.id, s.id));
        result.removed += 1;
      }
    }

    for (const [key, item] of wanted) {
      const hash = contentHash(item.event);
      const prior = sentByKey.get(key);
      if (prior && (prior.detached || prior.contentHash === hash)) continue;
      if (!spend()) break;
      if (prior) {
        // Deleted in Google: leave it deleted, and leave the CRM item as it is.
        // Google answers 404 both for a deleted event and for a deleted calendar.
        const current = await google.getEvent(cal, prior.googleEventId);
        if (!current && !(await google.calendarExists(cal))) throw new CalendarGone();
        if (!current) {
          await db
            .update(calendarEvents)
            .set({ detached: true, updatedAt: now })
            .where(eq(calendarEvents.id, prior.id));
          continue;
        }
        await onCalendar(() => google.updateEvent(cal, prior.googleEventId, item.event));
        await db
          .update(calendarEvents)
          .set({ contentHash: hash, updatedAt: now })
          .where(eq(calendarEvents.id, prior.id));
        result.updated += 1;
      } else {
        const id = eventId(item.kind, item.itemId, userId);
        // An earlier run may have added it and stopped before saving the row: then update it.
        const added = await onCalendar(() => google.insertEvent(cal, item.event));
        if (!added) await onCalendar(() => google.updateEvent(cal, id, item.event));
        await db
          .insert(calendarEvents)
          .values({
            userId,
            kind: item.kind,
            itemId: item.itemId,
            googleEventId: id,
            contentHash: hash,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [calendarEvents.userId, calendarEvents.kind, calendarEvents.itemId],
            set: { googleEventId: id, contentHash: hash, detached: false, updatedAt: now },
          });
        result.created += 1;
      }
    }
    await save({ status: "active", lastError: null, lastSyncedAt: now });
  } catch (err) {
    if (err instanceof CalendarGone) {
      await save({
        status: "removed",
        lastError: "The QuantumLoop CRM calendar was deleted in Google. Connect again to create a new one.",
      });
    } else if (err instanceof GoogleError && (err.reason === "invalid_grant" || err.status === 401)) {
      forgetAccessToken(refreshToken);
      await save({
        status: err.reason === "invalid_grant" ? "reconnect" : "error",
        lastError:
          err.reason === "invalid_grant"
            ? "Google access was removed or has expired. Connect again."
            : "Google refused the request. It will be tried again.",
      });
    } else {
      console.error(`calendar sync for user ${userId} failed`, err);
      await save({ status: "error", lastError: err instanceof Error ? err.message : String(err) });
    }
  }
  return result;
}

const job = perTenant(() => ({ running: false, again: false }));

/**
 * Every connection that is not waiting for its owner to reconnect: the minute job, and the run a
 * change in the CRM asks for. A request while a run is going gets one more pass after it.
 */
export async function syncAll() {
  const state = job();
  if (state.running) {
    state.again = true;
    return;
  }
  state.running = true;
  try {
    do {
      state.again = false;
      const conns = await db
        .select({ userId: calendarConnections.userId })
        .from(calendarConnections)
        .innerJoin(users, eq(users.id, calendarConnections.userId))
        .where(and(inArray(calendarConnections.status, ["active", "error"]), isNull(users.deactivatedAt)));
      for (const c of conns) await syncUser(c.userId);
    } while (state.again);
  } finally {
    state.running = false;
  }
}

/** Changes under these API paths can change someone's events (task, project name, reminder, lead, meeting). */
const WATCHED = /^\/api\/(tasks|projects|reminders|leads|meetings)(\/|$)/;

export const autoSync = {
  /** Off in tests unless a test turns it on; the minute job still runs everywhere. */
  enabled: env.NODE_ENV !== "test",
  delayMs: 2000,
};
const soon = perTenant(() => ({ timer: null as ReturnType<typeof setTimeout> | null }));

/** Sync soon. Calls within the delay share one run, so a burst of edits costs one pass. */
export function requestSync() {
  const state = soon();
  if (!autoSync.enabled || state.timer) return;
  state.timer = setTimeout(() => {
    state.timer = null;
    void syncAll().catch((err) => console.error("calendar sync after a change failed", err));
  }, autoSync.delayMs);
}

/** API middleware: after a successful change to tasks, projects, reminders or leads, sync soon. */
export const syncAfterChanges: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  if (c.req.method !== "GET" && c.req.method !== "HEAD" && c.res.status < 400 && WATCHED.test(c.req.path))
    requestSync();
};
