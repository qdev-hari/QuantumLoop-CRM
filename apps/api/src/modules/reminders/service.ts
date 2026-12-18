// Personal reminders (app.py L2659-2927, SPEC 13.1). Each user sees only their own; another
// user's reminder is a 404.
import { addDays, daysInMonth, isIsoDate, todayIst } from "@crm/shared/time";
import { and, asc, sql as dsql, eq, gte, inArray, lt, ne } from "drizzle-orm";
import { db, type Tx } from "../../db/client";
import { personalReminders } from "../../db/schema";
import { badRequest, found } from "../../lib/errors";
import { connectedUserIds, pushCounts } from "../../lib/realtime";
import { afterCommit, transaction } from "../../lib/tx";
import { perTenant } from "../../tenancy/context";
import {
  advancePast,
  buildReminder,
  fromWall,
  type ReminderInput,
  reminderOccurrences,
  repeatLabel,
  repeatPreset,
  toWall,
  type WallTime,
} from "./recurrence";

type Row = typeof personalReminders.$inferSelect;

export type ReminderStatus = "due" | "snoozed" | "upcoming" | "completed" | "scheduled";

export type ReminderItem = {
  /** Unique per shown entry: upcoming repeats share their series id. */
  key: string;
  id: number;
  title: string;
  notes: string;
  /** IST wall-clock "YYYY-MM-DDTHH:MM" of this entry. */
  remindAt: WallTime;
  date: string;
  time: string;
  completed: boolean;
  repeat: string;
  upcoming: boolean;
  due: boolean;
  snoozed: boolean;
  snoozedUntil: WallTime | null;
  status: ReminderStatus;
  /** The stored series, for the edit dialog. */
  series: {
    remindAt: WallTime;
    preset: string;
    repeatUnit: string;
    repeatEvery: number;
    repeatDays: number[];
    repeatUntil: string | null;
  };
};

function seriesOf(row: Row) {
  const remindAt = toWall(row.remindAt);
  return {
    remindAt,
    preset: repeatPreset({ ...row, remindAt }),
    repeatUnit: row.repeatUnit,
    repeatEvery: row.repeatEvery,
    repeatDays: row.repeatDays,
    repeatUntil: row.repeatUntil,
  };
}

function show(row: Row, when: WallTime, upcoming: boolean, now: WallTime): ReminderItem {
  const snoozedUntil = row.snoozedUntil ? toWall(row.snoozedUntil) : null;
  const due = !upcoming && !row.completed && when <= now;
  const snoozed = Boolean(snoozedUntil && snoozedUntil > now && !upcoming);
  const status: ReminderStatus = row.completed
    ? "completed"
    : upcoming
      ? "upcoming"
      : snoozed
        ? "snoozed"
        : due
          ? "due"
          : "scheduled";
  return {
    key: upcoming ? `${row.id}@${when}` : String(row.id),
    id: row.id,
    title: row.title,
    notes: row.notes ?? "",
    remindAt: when,
    date: when.slice(0, 10),
    time: when.slice(11, 16),
    completed: row.completed,
    repeat: repeatLabel(row),
    upcoming,
    due,
    snoozed,
    snoozedUntil,
    status,
    series: seriesOf(row),
  };
}

/** `reminder_day`: a valid date with 1 < year < 9999, else today in IST. */
export function reminderDay(value: string | null | undefined): string {
  if (value && isIsoDate(value)) {
    const year = Number(value.slice(0, 4));
    if (year > 1 && year < 9999) return value;
  }
  return todayIst();
}

/** Stored reminders in the month plus computed later occurrences of repeating ones. */
export async function monthView(userId: number, day: string, nowAt = new Date()) {
  const first = `${day.slice(0, 7)}-01`;
  const last = `${day.slice(0, 7)}-${String(daysInMonth(Number(day.slice(0, 4)), Number(day.slice(5, 7)))).padStart(2, "0")}`;
  const start = fromWall(`${first}T00:00`);
  const end = fromWall(`${addDays(last, 1)}T00:00`);
  const now = toWall(nowAt);
  const items: ReminderItem[] = [];
  const stored = await db
    .select()
    .from(personalReminders)
    .where(
      and(
        eq(personalReminders.userId, userId),
        gte(personalReminders.remindAt, start),
        lt(personalReminders.remindAt, end),
      ),
    )
    .orderBy(asc(personalReminders.remindAt), asc(personalReminders.id));
  for (const row of stored) items.push(show(row, toWall(row.remindAt), false, now));
  // Repeating reminders are stored once, at their next occurrence; the later ones are worked out here.
  const repeating = await db
    .select()
    .from(personalReminders)
    .where(
      and(
        eq(personalReminders.userId, userId),
        ne(personalReminders.repeatUnit, ""),
        eq(personalReminders.completed, false),
        lt(personalReminders.remindAt, end),
      ),
    );
  for (const row of repeating) {
    for (const when of reminderOccurrences({ ...row, remindAt: toWall(row.remindAt) }, first, last))
      items.push(show(row, when, true, now));
  }
  items.sort((a, b) => (a.remindAt < b.remindAt ? -1 : a.remindAt > b.remindAt ? 1 : a.id - b.id));
  return { month: day.slice(0, 7), day, first, last, today: todayIst(nowAt), now, items };
}

async function ownReminder(tx: Tx, userId: number, id: number) {
  const [row] = await tx
    .select()
    .from(personalReminders)
    .where(and(eq(personalReminders.id, id), eq(personalReminders.userId, userId)))
    .for("update");
  return found(row, "Reminder not found.");
}

export async function getReminder(userId: number, id: number) {
  const row = await ownReminder(db, userId, id);
  return show(row, toWall(row.remindAt), false, toWall(new Date()));
}

function fieldsOrError(input: ReminderInput) {
  const result = buildReminder(input);
  if (!result.ok) throw badRequest(result.error);
  const f = result.fields;
  return {
    title: f.title,
    notes: f.notes,
    remindAt: fromWall(f.remindAt),
    repeatUnit: f.repeatUnit,
    repeatEvery: f.repeatEvery,
    repeatDays: f.repeatDays,
    repeatUntil: f.repeatUntil,
  };
}

export async function createReminder(userId: number, input: ReminderInput) {
  const values = fieldsOrError(input);
  return transaction(async (tx) => {
    const [row] = await tx
      .insert(personalReminders)
      .values({ ...values, userId })
      .returning();
    afterCommit(() => pushCounts(userId));
    return show(row!, toWall(row!.remindAt), false, toWall(new Date()));
  });
}

export async function updateReminder(userId: number, id: number, input: ReminderInput) {
  return transaction(async (tx) => {
    await ownReminder(tx, userId, id);
    const values = fieldsOrError(input);
    // Saving clears any snooze; the completed flag is kept, as in Flask.
    const [row] = await tx
      .update(personalReminders)
      .set({ ...values, snoozedUntil: null })
      .where(and(eq(personalReminders.id, id), eq(personalReminders.userId, userId)))
      .returning();
    afterCommit(() => pushCounts(userId));
    return show(row!, toWall(row!.remindAt), false, toWall(new Date()));
  });
}

/**
 * Complete: on a repeating reminder, keep this occurrence as a finished one-off and move the series
 * past now (skipping missed ones), deleting it when it has ended. On a one-off, set the flag.
 */
export async function completeReminder(userId: number, id: number, nowAt = new Date()) {
  return transaction(async (tx) => {
    const row = await ownReminder(tx, userId, id);
    const day = toWall(row.remindAt).slice(0, 10);
    let next: WallTime | null = null;
    let ended = false;
    if (row.repeatUnit && !row.completed) {
      await tx.insert(personalReminders).values({
        userId,
        title: row.title,
        notes: row.notes,
        remindAt: row.remindAt,
        completed: true,
      });
      next = advancePast({ ...row, remindAt: toWall(row.remindAt) }, toWall(nowAt));
      if (next === null) {
        ended = true;
        await tx.delete(personalReminders).where(eq(personalReminders.id, id));
      } else {
        await tx
          .update(personalReminders)
          .set({ remindAt: fromWall(next), snoozedUntil: null })
          .where(eq(personalReminders.id, id));
      }
    } else {
      await tx
        .update(personalReminders)
        .set({ completed: true, snoozedUntil: null })
        .where(eq(personalReminders.id, id));
    }
    afterCommit(() => pushCounts(userId));
    return { ok: true as const, day, next, ended };
  });
}

export async function reopenReminder(userId: number, id: number) {
  return transaction(async (tx) => {
    const row = await ownReminder(tx, userId, id);
    await tx
      .update(personalReminders)
      .set({ completed: false, snoozedUntil: null })
      .where(eq(personalReminders.id, id));
    afterCommit(() => pushCounts(userId));
    return { ok: true as const, day: toWall(row.remindAt).slice(0, 10) };
  });
}

/** Snooze one hour from now, or until tomorrow 09:00 IST. v2: only a due reminder can be snoozed. */
export async function snoozeReminder(
  userId: number,
  id: number,
  until: "hour" | "tomorrow",
  nowAt = new Date(),
) {
  return transaction(async (tx) => {
    const row = await ownReminder(tx, userId, id);
    if (row.completed || row.remindAt.getTime() > nowAt.getTime())
      throw badRequest("Only a reminder that is due can be snoozed.");
    const now = toWall(nowAt);
    const later =
      until === "hour"
        ? toWall(new Date(fromWall(now).getTime() + 3_600_000))
        : `${addDays(now.slice(0, 10), 1)}T09:00`;
    await tx
      .update(personalReminders)
      .set({ snoozedUntil: fromWall(later) })
      .where(eq(personalReminders.id, id));
    afterCommit(() => pushCounts(userId));
    return { ok: true as const, day: toWall(row.remindAt).slice(0, 10), snoozedUntil: later };
  });
}

export async function deleteReminder(userId: number, id: number) {
  return transaction(async (tx) => {
    const row = await ownReminder(tx, userId, id);
    await tx.delete(personalReminders).where(eq(personalReminders.id, id));
    afterCommit(() => pushCounts(userId));
    return { ok: true as const, day: toWall(row.remindAt).slice(0, 10) };
  });
}

// ---- minute tick (SPEC 13.4 "Due reminders") ----

const last = perTenant(() => ({ tick: null as Date | null }));

/**
 * Connected users with a reminder that became due, or whose snooze ended, in (since, now]. One
 * query; their counts are pushed so the badge appears without polling.
 */
export async function usersWithNewlyDue(userIds: number[], since: Date, now: Date) {
  if (!userIds.length) return [];
  const s = since.toISOString();
  const n = now.toISOString();
  const rows = await db
    .selectDistinct({ userId: personalReminders.userId })
    .from(personalReminders)
    .where(
      and(
        inArray(personalReminders.userId, userIds),
        eq(personalReminders.completed, false),
        dsql`(
          (${personalReminders.remindAt} > ${s}::timestamptz AND ${personalReminders.remindAt} <= ${n}::timestamptz
            AND (${personalReminders.snoozedUntil} IS NULL OR ${personalReminders.snoozedUntil} <= ${n}::timestamptz))
          OR (${personalReminders.snoozedUntil} > ${s}::timestamptz AND ${personalReminders.snoozedUntil} <= ${n}::timestamptz
            AND ${personalReminders.remindAt} <= ${n}::timestamptz)
        )`,
      ),
    );
  return rows.map((r) => r.userId);
}

export async function pushDueReminders(now = new Date()) {
  const since = last().tick ?? new Date(now.getTime() - 60_000);
  last().tick = now;
  const ids = await usersWithNewlyDue(connectedUserIds(), since, now);
  if (ids.length) pushCounts(...ids);
}
