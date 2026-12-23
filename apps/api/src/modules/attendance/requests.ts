// Correction requests ("I forgot to punch") and leave requests, and managers' decisions on them.
import {
  type AttendanceMode,
  LEAVE_LABELS,
  type LeaveType,
  REQUEST_DAYS_BACK,
  type WfhDecision,
} from "@crm/shared/attendance";
import { caseNumber } from "@crm/shared/records";
import { addDays, daysBetween, todayIst } from "@crm/shared/time";
import { and, asc, desc, sql as dsql, eq, gte, inArray, lte } from "drizzle-orm";
import { db, type Tx } from "../../db/client";
import {
  attendanceDays,
  attendancePunches,
  attendanceRequests,
  cases,
  caseVisits,
  users,
} from "../../db/schema";
import { logActivity } from "../../lib/audit";
import { badRequest, forbidden, notFound } from "../../lib/errors";
import { type Ids, within } from "../../lib/scope";
import { transaction } from "../../lib/tx";
import { currentTenant } from "../../tenancy/context";
import { notify } from "../notifications/service";
import { type Actor, changed, decidersFor, hhmm, leaveMap, mayDecideOwn } from "./service";

type Request = typeof attendanceRequests.$inferSelect;

const MAX_LEAVE_DAYS = 31;

function show(r: Request) {
  return {
    id: r.id,
    kind: r.kind as "correction" | "leave",
    status: r.status as "pending" | "approved" | "rejected" | "cancelled",
    day: r.day,
    endDay: r.endDay,
    mode: r.mode as AttendanceMode | null,
    punchIn: r.punchIn,
    punchOut: r.punchOut,
    leaveType: r.leaveType as LeaveType | null,
    reason: r.reason,
    decisionNote: r.decisionNote,
    decidedAt: r.decidedAt,
    createdAt: r.createdAt,
  };
}

/** A line describing a request, for notifications and the activity log. */
function describe(r: Pick<Request, "kind" | "day" | "endDay" | "leaveType">) {
  if (r.kind === "leave") {
    const label = LEAVE_LABELS[(r.leaveType ?? "other") as LeaveType].toLowerCase();
    return r.endDay && r.endDay !== r.day ? `${label} ${r.day} to ${r.endDay}` : `${label} on ${r.day}`;
  }
  return `attendance correction for ${r.day}`;
}

async function tellManagers(tx: Tx, person: Actor, r: Request) {
  for (const id of await decidersFor(person.id, tx)) {
    await notify(tx, {
      userId: id,
      kind: "attendance_request",
      actorId: person.id,
      title: `${person.name} asked for ${describe(r)}`,
      body: r.reason || "Approve or reject it in Team attendance.",
    });
  }
}

const reasonOf = (text: string) => text.trim().slice(0, 500);

function checkReach(day: string, today: string) {
  if (day < addDays(today, -REQUEST_DAYS_BACK))
    throw badRequest(`Requests can go back up to ${REQUEST_DAYS_BACK} days.`);
}

export async function requestCorrection(
  person: Actor,
  input: { day: string; mode: AttendanceMode; punchIn: string; punchOut: string | null; reason: string },
  now = new Date(),
) {
  const today = todayIst(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.day)) throw badRequest("Choose the day to correct.");
  if (input.day >= today)
    throw badRequest("Corrections are for past days. For today, punch in or out as usual.");
  checkReach(input.day, today);
  const punchIn = hhmm(input.punchIn);
  const punchOut = input.punchOut ? hhmm(input.punchOut) : null;
  if (!punchIn || !punchOut) throw badRequest("Enter the punch-in and punch-out times as HH:MM.");
  if (punchOut <= punchIn) throw badRequest("The punch-out must be after the punch-in.");
  const reason = reasonOf(input.reason);
  if (!reason) throw badRequest("Say what happened, for the manager.");
  return transaction(async (tx) => {
    const [open] = await tx
      .select({ id: attendanceRequests.id })
      .from(attendanceRequests)
      .where(
        and(
          eq(attendanceRequests.userId, person.id),
          eq(attendanceRequests.kind, "correction"),
          eq(attendanceRequests.day, input.day),
          eq(attendanceRequests.status, "pending"),
        ),
      );
    if (open) throw badRequest("You already have a correction waiting for that day.");
    const [row] = await tx
      .insert(attendanceRequests)
      .values({
        userId: person.id,
        kind: "correction",
        day: input.day,
        mode: input.mode,
        punchIn,
        punchOut,
        reason,
      })
      .returning();
    await tellManagers(tx, person, row!);
    changed();
    return show(row!);
  });
}

export async function requestLeave(
  person: Actor,
  input: { day: string; endDay: string | null; leaveType: LeaveType; reason: string },
  now = new Date(),
) {
  const today = todayIst(now);
  const start = input.day;
  const end = input.endDay || input.day;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end))
    throw badRequest("Choose the dates.");
  if (end < start) throw badRequest("The last day must be on or after the first.");
  if (daysBetween(start, end) >= MAX_LEAVE_DAYS)
    throw badRequest(`Ask for up to ${MAX_LEAVE_DAYS} days at a time.`);
  checkReach(start, today);
  const reason = reasonOf(input.reason);
  return transaction(async (tx) => {
    const [overlap] = await tx
      .select({ id: attendanceRequests.id })
      .from(attendanceRequests)
      .where(
        and(
          eq(attendanceRequests.userId, person.id),
          eq(attendanceRequests.kind, "leave"),
          inArray(attendanceRequests.status, ["pending", "approved"]),
          lte(attendanceRequests.day, end),
          gte(dsql`coalesce(${attendanceRequests.endDay}, ${attendanceRequests.day})`, start),
        ),
      );
    if (overlap) throw badRequest("You already have leave asked for or approved on some of those days.");
    const [row] = await tx
      .insert(attendanceRequests)
      .values({
        userId: person.id,
        kind: "leave",
        day: start,
        endDay: end === start ? null : end,
        leaveType: input.leaveType,
        reason,
      })
      .returning();
    await tellManagers(tx, person, row!);
    changed();
    return show(row!);
  });
}

/** Take back your own request while it is still waiting. */
export async function cancelRequest(person: Actor, id: number) {
  await transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(attendanceRequests)
      .where(and(eq(attendanceRequests.id, id), eq(attendanceRequests.userId, person.id)))
      .for("update");
    if (!row) throw notFound("Request not found.");
    if (row.status !== "pending") throw badRequest("Only a request still waiting can be cancelled.");
    await tx.update(attendanceRequests).set({ status: "cancelled" }).where(eq(attendanceRequests.id, id));
    changed();
  });
}

/** The person's own requests: everything waiting, and the last 60 days of the rest. */
export async function myRequests(userId: number, now = new Date()) {
  const since = addDays(todayIst(now), -60);
  const rows = await db
    .select()
    .from(attendanceRequests)
    .where(
      and(
        eq(attendanceRequests.userId, userId),
        dsql`(${attendanceRequests.status} = 'pending' OR ${attendanceRequests.createdAt} >= ${since}::date)`,
      ),
    )
    .orderBy(desc(attendanceRequests.createdAt));
  return rows.map(show);
}

/** Requests waiting for a manager, oldest first. */
export async function pendingRequests(only: Ids = null) {
  const all = await db
    .select({ r: attendanceRequests, name: users.name })
    .from(attendanceRequests)
    .innerJoin(users, eq(users.id, attendanceRequests.userId))
    .where(eq(attendanceRequests.status, "pending"))
    .orderBy(asc(attendanceRequests.createdAt));
  const rows = all.filter(({ r }) => within(only, r.userId));
  const days = await Promise.all(
    rows
      .filter(({ r }) => r.kind === "correction")
      .map(async ({ r }) => {
        const [current] = await db
          .select()
          .from(attendanceDays)
          .where(and(eq(attendanceDays.userId, r.userId), eq(attendanceDays.day, r.day)));
        return [r.id, current ?? null] as const;
      }),
  );
  const currentById = new Map(days);
  return rows.map(({ r, name }) => {
    const current = currentById.get(r.id);
    return {
      ...show(r),
      userId: r.userId,
      name,
      // For a correction: what the day shows now, so the manager can compare.
      current: current
        ? {
            mode: current.mode as AttendanceMode,
            punchInAt: current.punchInAt,
            punchOutAt: current.punchOutAt,
          }
        : null,
    };
  });
}

export async function decideRequests(
  manager: Actor,
  ids: number[],
  decision: WfhDecision,
  note: string,
  only: Ids = null,
) {
  const unique = [...new Set(ids)];
  if (!unique.length) throw badRequest("Choose the requests to decide.");
  const text = note.trim().slice(0, 500) || null;
  return transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(attendanceRequests)
      .where(inArray(attendanceRequests.id, unique))
      .for("update");
    if (rows.length !== unique.length || rows.some((r) => !within(only, r.userId)))
      throw notFound("Some of those requests no longer exist.");
    const ownAllowed = await mayDecideOwn(tx, manager);
    for (const r of rows) {
      if (r.status !== "pending")
        throw badRequest("Only requests still waiting can be approved or rejected.");
      if (r.userId === manager.id && !ownAllowed)
        throw forbidden("Another manager has to decide your own requests.");
    }
    const now = new Date();
    const names = new Map(
      (await tx.select({ id: users.id, name: users.name }).from(users)).map((u) => [u.id, u.name]),
    );
    const clashes: Clash[] = [];
    for (const r of rows) {
      await tx
        .update(attendanceRequests)
        .set({ status: decision, decidedBy: manager.id, decidedAt: now, decisionNote: text })
        .where(eq(attendanceRequests.id, r.id));
      if (decision === "approved" && r.kind === "correction") await applyCorrection(tx, manager, r);
      if (decision === "approved" && r.kind === "leave")
        clashes.push(...(await visitsOnLeave(tx, manager, r, names.get(r.userId) ?? "Someone")));
      await logActivity(
        tx,
        manager,
        decision === "approved" ? "Approved attendance request" : "Rejected attendance request",
        "attendance",
        r.id,
        `${names.get(r.userId) ?? "Someone"}: ${describe(r)}`,
        text ?? "",
        { before: { status: "pending" }, after: { status: decision }, reason: text },
      );
      if (r.userId !== manager.id)
        await notify(tx, {
          userId: r.userId,
          kind: "attendance_decision",
          actorId: manager.id,
          title: `Your request for ${describe(r)} was ${decision}`,
          body: text,
        });
    }
    changed();
    return { decided: rows.length, visits: clashes };
  });
}

type Clash = { id: number; caseId: number; number: string; day: string };

/**
 * Visits still planned for someone on the days their leave was just approved. Nothing is moved or
 * cancelled: the approver is told, and each case's manager hears. Read here rather than through the
 * cases module, which itself reads attendance.
 */
async function visitsOnLeave(tx: Tx, manager: Actor, r: Request, name: string): Promise<Clash[]> {
  if (!currentTenant().modules.includes("cases")) return [];
  const away = await leaveMap(r.day, r.endDay ?? r.day, r.userId, tx);
  const rows = await tx
    .select({ id: caseVisits.id, caseId: caseVisits.caseId, day: caseVisits.day, managerId: cases.managerId })
    .from(caseVisits)
    .innerJoin(cases, eq(cases.id, caseVisits.caseId))
    .where(
      and(
        eq(caseVisits.assigneeId, r.userId),
        eq(caseVisits.status, "scheduled"),
        gte(caseVisits.day, r.day),
        lte(caseVisits.day, r.endDay ?? r.day),
      ),
    )
    .orderBy(asc(caseVisits.day), asc(caseVisits.id));
  const out: Clash[] = [];
  for (const v of rows.filter((v) => away.has(`${r.userId}:${v.day}`))) {
    const number = caseNumber(v.caseId);
    out.push({ id: v.id, caseId: v.caseId, number, day: v.day });
    if (v.managerId && v.managerId !== manager.id)
      await notify(tx, {
        userId: v.managerId,
        kind: "case_visit",
        caseId: v.caseId,
        actorId: manager.id,
        title: `Visit for ${number} falls on approved leave`,
        body: `${name} is away that day.`,
      });
  }
  return out;
}

/** An approved correction writes the day: created if there was none, else replaced. A WFH day
 * corrected by a manager counts as approved. */
async function applyCorrection(tx: Tx, manager: Actor, r: Request) {
  const at = (t: string) => new Date(`${r.day}T${t}:00+05:30`);
  const values = {
    mode: r.mode ?? "office",
    punchInAt: at(r.punchIn!),
    punchOutAt: r.punchOut ? at(r.punchOut) : null,
    correctedBy: manager.id,
    updatedAt: new Date(),
    ...(r.mode === "wfh"
      ? { decision: "approved", decidedBy: manager.id, decidedAt: new Date() }
      : { decision: null, decidedBy: null, decidedAt: null }),
  };
  await tx
    .insert(attendanceDays)
    .values({ userId: r.userId, day: r.day, ...values })
    .onConflictDoUpdate({ target: [attendanceDays.userId, attendanceDays.day], set: values });
}

/** How many things wait for a decision from someone who reaches `only` (null: everyone). */
export async function pendingCount(only: Ids = null, reader: Tx = db) {
  const rows = await reader.execute<{ user_id: number }>(dsql`
    SELECT d.user_id FROM ${attendanceDays} d
      WHERE d.mode = 'wfh' AND d.decision IS NULL
        AND NOT EXISTS (SELECT 1 FROM attendance_holidays h WHERE h.day = d.day)
    UNION ALL SELECT user_id FROM ${attendanceRequests} WHERE status = 'pending'
    UNION ALL SELECT user_id FROM ${attendancePunches} WHERE needs_review
  `);
  return rows.filter((r) => within(only, r.user_id)).length;
}

/** For the dashboard: today's numbers. */
export async function todaySummary(people: Array<{ status: string }>, deciding: Ids = null) {
  const count = (...s: string[]) => people.filter((p) => s.includes(p.status)).length;
  return {
    office: count("present"),
    wfh: count("wfh_pending", "wfh_approved"),
    onLeave: count("on_leave", "leave"),
    notIn: count("not_in"),
    waiting: await pendingCount(deciding),
  };
}
