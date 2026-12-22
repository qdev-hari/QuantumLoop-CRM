// Attendance: punching in and out, Office / WFH, managers' WFH decisions, holidays and the
// working week. Statuses are worked out by dayStatus() in packages/shared/attendance.ts.
import {
  type AttendanceMode,
  addToTotals,
  type DayStatus,
  DEFAULT_WORKING_DAYS,
  dayStatus,
  emptyTotals,
  type LeaveType,
  type MonthTotals,
  needsDecision,
  type WfhDecision,
  weekdayIndex,
} from "@crm/shared/attendance";
import { caseNumber } from "@crm/shared/records";
import { addDays, istParts, todayIst } from "@crm/shared/time";
import { and, asc, sql as dsql, eq, gte, inArray, isNull, lte, ne } from "drizzle-orm";
import { db, type Tx } from "../../db/client";
import {
  attendanceDays,
  attendanceHolidays,
  attendanceRequests,
  attendanceSettings,
  caseVisits,
  notifications,
  roles,
  userRoles,
  users,
} from "../../db/schema";
import { accessOf } from "../../lib/access";
import { changesIn, logActivity } from "../../lib/audit";
import type { CurrentUser, Viewer } from "../../lib/context";
import { badRequest, forbidden, notFound } from "../../lib/errors";
import { broadcast, pushCounts } from "../../lib/realtime";
import { allowedFor, type Ids, within } from "../../lib/scope";
import { outer } from "../../lib/sqlx";
import { afterCommit, transaction } from "../../lib/tx";
import { viewersWhere } from "../../lib/viewer";
import { currentTenant } from "../../tenancy/context";
import { notify } from "../notifications/service";

export type Actor = Pick<CurrentUser, "id" | "name" | "role">;
type Row = typeof attendanceDays.$inferSelect;

/** Active managers: they approve, and their "waiting for approval" count changes with attendance. */
export async function activeManagerIds(reader: Tx = db) {
  const rows = await reader
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, "manager"), isNull(users.deactivatedAt)));
  return rows.map((r) => r.id);
}

/** People below the Manager level whose roles let them decide attendance, with whom they reach. */
async function limitedDeciders(reader: Tx = db): Promise<Viewer[]> {
  const list = await viewersWhere(
    and(
      ne(users.role, "manager"),
      dsql`EXISTS (SELECT 1 FROM ${userRoles} ur JOIN ${roles} r ON r.id = ur.role_id
        WHERE ur.user_id = "users"."id" AND 'attendance.approve' = ANY(r.permissions))`,
    ),
    reader,
  );
  return list.filter((d) => d.grants.can["attendance.approve"]);
}

/**
 * Who is told that this person's attendance waits for a decision: whoever below the Manager level
 * reaches them, or the managers when there is nobody closer. Managers can decide either way.
 */
export async function decidersFor(personId: number, reader: Tx = db): Promise<number[]> {
  const near: number[] = [];
  for (const d of await limitedDeciders(reader))
    if (d.id !== personId && within(await allowedFor(d, "attendance.approve", reader), personId))
      near.push(d.id);
  return near.length ? near : (await activeManagerIds(reader)).filter((id) => id !== personId);
}

/** After a commit: refresh attendance screens everywhere and the deciders' approval count. */
export const changed = () =>
  afterCommit(() => {
    broadcast({ type: "invalidate", keys: ["attendance"] });
    void Promise.all([activeManagerIds(), limitedDeciders()])
      .then(([ids, near]) => pushCounts(...ids, ...near.map((d) => d.id)))
      .catch(() => {});
  });

// ---------- settings, holidays, people ----------

export async function getSettings(reader: Tx = db) {
  const [row] = await reader.select().from(attendanceSettings).where(eq(attendanceSettings.id, 1));
  return {
    workingDays: row?.workingDays ?? DEFAULT_WORKING_DAYS,
    selfieIn: row?.selfieIn ?? false,
    selfieOut: row?.selfieOut ?? false,
    location: row?.location ?? false,
  };
}

export type Evidence = { selfieIn: boolean; selfieOut: boolean; location: boolean };
export async function saveSettings(actor: Actor, workingDays: number[], evidence?: Evidence) {
  const days = [...new Set(workingDays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
  if (!days.length) throw badRequest("Choose at least one working day.");
  const old = await getSettings();
  await transaction(async (tx) => {
    await tx
      .insert(attendanceSettings)
      .values({ id: 1, workingDays: days, ...evidence, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: attendanceSettings.id,
        set: { workingDays: days, ...evidence, updatedAt: new Date() },
      });
    await logActivity(tx, actor, "Updated attendance settings", "attendance", null, "", days.join(","), {
      ...(changesIn(old, { workingDays: days, ...evidence }) ?? {}),
    });
    changed();
  });
  return getSettings();
}

export async function holidayMap(first: string, last: string, reader: Tx = db) {
  const rows = await reader
    .select({ day: attendanceHolidays.day, name: attendanceHolidays.name })
    .from(attendanceHolidays)
    .where(and(gte(attendanceHolidays.day, first), lte(attendanceHolidays.day, last)));
  return new Map(rows.map((r) => [r.day, r.name]));
}

/** Approved leave by "userId:date" over a range (one person, or everyone when userId is null). */
export async function leaveMap(first: string, last: string, userId: number | null = null, reader: Tx = db) {
  const rows = await reader
    .select({
      userId: attendanceRequests.userId,
      day: attendanceRequests.day,
      endDay: attendanceRequests.endDay,
      leaveType: attendanceRequests.leaveType,
    })
    .from(attendanceRequests)
    .where(
      and(
        eq(attendanceRequests.kind, "leave"),
        eq(attendanceRequests.status, "approved"),
        lte(attendanceRequests.day, last),
        gte(dsql`coalesce(${attendanceRequests.endDay}, ${attendanceRequests.day})`, first),
        userId === null ? undefined : eq(attendanceRequests.userId, userId),
      ),
    );
  const map = new Map<string, LeaveType>();
  for (const r of rows)
    for (let d = r.day; d <= (r.endDay ?? r.day); d = addDays(d, 1))
      if (d >= first && d <= last) map.set(`${r.userId}:${d}`, (r.leaveType ?? "other") as LeaveType);
  return map;
}

export async function listHolidays(year: number) {
  return db
    .select()
    .from(attendanceHolidays)
    .where(and(gte(attendanceHolidays.day, `${year}-01-01`), lte(attendanceHolidays.day, `${year}-12-31`)))
    .orderBy(asc(attendanceHolidays.day));
}

function cleanHoliday(input: { day: string; name: string }) {
  const name = input.name.trim().slice(0, 100);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.day)) throw badRequest("Choose the holiday's date.");
  if (!name) throw badRequest("Give the holiday a name.");
  return { day: input.day, name };
}

/** Adding a holiday for a past date is allowed: that day's statuses change for everyone. */
export async function addHoliday(actor: Actor, input: { day: string; name: string }) {
  const values = cleanHoliday(input);
  return transaction(async (tx) => {
    const [taken] = await tx.select().from(attendanceHolidays).where(eq(attendanceHolidays.day, values.day));
    if (taken) throw badRequest(`${values.day} is already a holiday (${taken.name}).`);
    const [row] = await tx
      .insert(attendanceHolidays)
      .values({ ...values, createdBy: actor.id })
      .returning();
    await logActivity(tx, actor, "Added holiday", "attendance", row!.id, `${values.day} ${values.name}`);
    changed();
    return row!;
  });
}

export async function updateHoliday(actor: Actor, id: number, input: { day: string; name: string }) {
  const values = cleanHoliday(input);
  return transaction(async (tx) => {
    const [clash] = await tx
      .select()
      .from(attendanceHolidays)
      .where(and(eq(attendanceHolidays.day, values.day), ne(attendanceHolidays.id, id)));
    if (clash) throw badRequest(`${values.day} is already a holiday (${clash.name}).`);
    const [row] = await tx
      .update(attendanceHolidays)
      .set(values)
      .where(eq(attendanceHolidays.id, id))
      .returning();
    if (!row) throw notFound("Holiday not found.");
    await logActivity(tx, actor, "Changed holiday", "attendance", id, `${values.day} ${values.name}`);
    changed();
    return row;
  });
}

export async function deleteHoliday(actor: Actor, id: number) {
  await transaction(async (tx) => {
    const [row] = await tx.delete(attendanceHolidays).where(eq(attendanceHolidays.id, id)).returning();
    if (!row) throw notFound("Holiday not found.");
    await logActivity(tx, actor, "Removed holiday", "attendance", id, `${row.day} ${row.name}`);
    changed();
  });
}

export type Person = { id: number; name: string; role: string; from: string; until: string | null };

/**
 * People whose attendance is kept: anyone whose roles include Attendance. Deactivated people are
 * included only with `withInactive`, for months they were still here.
 */
export async function attendancePeople({ withInactive = false } = {}): Promise<Person[]> {
  const rows = await db
    .select({
      id: users.id,
      name: users.name,
      role: users.role,
      joinedOn: users.joinedOn,
      createdAt: users.createdAt,
      deactivatedAt: users.deactivatedAt,
      held: dsql<Array<{ name: string; modules: string[] }>>`coalesce((
        SELECT json_agg(json_build_object('name', r.name, 'modules', r.modules))
        FROM ${userRoles} ur JOIN ${roles} r ON r.id = ur.role_id WHERE ur.user_id = ${outer(users.id)}
      ), '[]'::json)`,
    })
    .from(users)
    .where(withInactive ? undefined : isNull(users.deactivatedAt))
    .orderBy(asc(users.name));
  return rows
    .filter((r) => accessOf(r.role as CurrentUser["role"], r.held).modules.includes("attendance"))
    .map((r) => ({
      id: r.id,
      name: r.name,
      role: r.role,
      from: r.joinedOn ?? todayIst(r.createdAt),
      until: r.deactivatedAt ? todayIst(r.deactivatedAt) : null,
    }));
}

async function personSpan(userId: number) {
  const [u] = await db
    .select({ joinedOn: users.joinedOn, createdAt: users.createdAt, deactivatedAt: users.deactivatedAt })
    .from(users)
    .where(eq(users.id, userId));
  if (!u) throw notFound("Person not found.");
  return {
    from: u.joinedOn ?? todayIst(u.createdAt),
    until: u.deactivatedAt ? todayIst(u.deactivatedAt) : null,
  };
}

// ---------- reading days ----------

const minutesOf = (r: Pick<Row, "punchInAt" | "punchOutAt">) =>
  r.punchOutAt ? Math.max(0, Math.round((r.punchOutAt.getTime() - r.punchInAt.getTime()) / 60_000)) : null;

export function showDay(r: Row, today: string) {
  return {
    id: r.id,
    mode: r.mode as AttendanceMode,
    punchInAt: r.punchInAt,
    punchOutAt: r.punchOutAt,
    minutes: minutesOf(r),
    missedPunchOut: !r.punchOutAt && r.day < today,
    decision: r.decision as WfhDecision | null,
    decisionNote: r.decisionNote,
    decidedAt: r.decidedAt,
    corrected: r.correctedBy !== null,
  };
}

function monthRange(month: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw badRequest("Choose a month.");
  const [y, m] = month.split("-").map(Number);
  const days = new Date(Date.UTC(y!, m!, 0)).getUTCDate();
  const first = `${month}-01`;
  return {
    first,
    last: addDays(first, days - 1),
    dates: Array.from({ length: days }, (_, i) => addDays(first, i)),
  };
}

const asRecord = (r: Row) => ({ mode: r.mode as AttendanceMode, decision: r.decision as WfhDecision | null });

/** One person's month: each day's status and punches, and the totals. */
export async function personMonth(userId: number, month: string, now = new Date()) {
  const today = todayIst(now);
  const { first, last, dates } = monthRange(month);
  const [{ workingDays }, holidays, span, rows, leave] = await Promise.all([
    getSettings(),
    holidayMap(first, last),
    personSpan(userId),
    db
      .select()
      .from(attendanceDays)
      .where(
        and(eq(attendanceDays.userId, userId), gte(attendanceDays.day, first), lte(attendanceDays.day, last)),
      ),
    leaveMap(first, last, userId),
  ]);
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const totals = emptyTotals();
  const days = dates.map((date) => {
    const r = byDay.get(date) ?? null;
    const onLeave = leave.get(`${userId}:${date}`) ?? null;
    const status = dayStatus({
      date,
      today,
      record: r && asRecord(r),
      holiday: holidays.has(date),
      leave: onLeave,
      workingDays,
      from: span.from,
      until: span.until,
    });
    addToTotals(totals, status, r ? minutesOf(r) : null);
    return {
      date,
      status,
      holiday: holidays.get(date) ?? null,
      leaveType: status === "on_leave" ? onLeave : null,
      record: r ? showDay(r, today) : null,
    };
  });
  return { month, today, workingDays, days, totals };
}

/** The signed-in person's today: what to show on the punch card. */
export async function myToday(userId: number, now = new Date()) {
  const today = todayIst(now);
  const [{ workingDays }, holidays, [row], leave] = await Promise.all([
    getSettings(),
    holidayMap(today, today),
    db
      .select()
      .from(attendanceDays)
      .where(and(eq(attendanceDays.userId, userId), eq(attendanceDays.day, today))),
    leaveMap(today, today, userId),
  ]);
  const status = dayStatus({
    date: today,
    today,
    record: row ? asRecord(row) : null,
    holiday: holidays.has(today),
    leave: leave.get(`${userId}:${today}`) ?? null,
    workingDays,
  });
  return {
    date: today,
    status,
    holiday: holidays.get(today) ?? null,
    workingDay: workingDays.includes(weekdayIndex(today)),
    record: row ? showDay(row, today) : null,
  };
}

// ---------- punching ----------

async function todayRow(tx: Tx, userId: number, today: string) {
  const [row] = await tx
    .select()
    .from(attendanceDays)
    .where(and(eq(attendanceDays.userId, userId), eq(attendanceDays.day, today)))
    .for("update");
  return row;
}

/** Tell the managers (not the person themself) about a WFH day, once per person per day. */
async function tellManagersAboutWfh(tx: Tx, person: Actor, day: string) {
  const holiday = await holidayMap(day, day, tx);
  if (holiday.size) return; // a holiday needs no decision
  for (const id of await decidersFor(person.id, tx)) {
    const [sent] = await tx
      .select({ id: notifications.id })
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, id),
          eq(notifications.kind, "attendance_wfh"),
          eq(notifications.actorId, person.id),
          eq(notifications.dueOn, day),
        ),
      );
    if (sent) continue;
    await notify(tx, {
      userId: id,
      kind: "attendance_wfh",
      actorId: person.id,
      dueOn: day,
      title: `${person.name} is working from home today`,
      body: "Approve or reject it in Team attendance.",
    });
  }
}

export async function punchIn(person: Actor, mode: AttendanceMode, now = new Date()) {
  const today = todayIst(now);
  await transaction(async (tx) => {
    const row = await todayRow(tx, person.id, today);
    if (row && !row.punchOutAt) throw badRequest("You are already punched in.");
    if (row) {
      // Back after punching out: the day keeps its first punch-in and continues.
      await tx
        .update(attendanceDays)
        .set({ punchOutAt: null, updatedAt: now })
        .where(eq(attendanceDays.id, row.id));
    } else {
      await tx
        .insert(attendanceDays)
        .values({ userId: person.id, day: today, mode, punchInAt: now, updatedAt: now });
      if (mode === "wfh") await tellManagersAboutWfh(tx, person, today);
    }
    changed();
  });
  return myToday(person.id, now);
}

/**
 * Nobody punches out in the middle of a visit: the day would end while they are still at a borrower's
 * door. Read from the visits directly: the cases module itself reads attendance.
 */
export async function refuseDuringVisit(personId: number, reader: Tx = db) {
  if (!currentTenant().modules.includes("cases")) return;
  const [busy] = await reader
    .select({ caseId: caseVisits.caseId })
    .from(caseVisits)
    .where(and(eq(caseVisits.assigneeId, personId), eq(caseVisits.status, "started")))
    .limit(1);
  if (busy) throw badRequest(`Finish your visit for ${caseNumber(busy.caseId)} first, then punch out.`);
}

export async function punchOut(person: Actor, now = new Date()) {
  const today = todayIst(now);
  await transaction(async (tx) => {
    await refuseDuringVisit(person.id, tx);
    const row = await todayRow(tx, person.id, today);
    if (!row || row.punchOutAt) throw badRequest("You are not punched in.");
    await tx
      .update(attendanceDays)
      .set({ punchOutAt: now, updatedAt: now })
      .where(eq(attendanceDays.id, row.id));
    changed();
  });
  return myToday(person.id, now);
}

/** Switch today between Office and WFH, until a manager has decided the WFH. */
export async function switchMode(person: Actor, mode: AttendanceMode, now = new Date()) {
  const today = todayIst(now);
  await transaction(async (tx) => {
    const row = await todayRow(tx, person.id, today);
    if (!row) throw badRequest("Punch in first.");
    if (row.decision)
      throw badRequest("A manager has already decided today's WFH, so it can no longer be changed.");
    if (row.mode === mode) return;
    await tx.update(attendanceDays).set({ mode, updatedAt: now }).where(eq(attendanceDays.id, row.id));
    if (mode === "wfh") await tellManagersAboutWfh(tx, person, today);
    changed();
  });
  return myToday(person.id, now);
}

// ---------- managers ----------

/** WFH days waiting for a decision, oldest first (holidays never wait). */
export async function pendingApprovals(only: Ids = null) {
  const rows = await db
    .select({ row: attendanceDays, name: users.name })
    .from(attendanceDays)
    .innerJoin(users, eq(users.id, attendanceDays.userId))
    .leftJoin(attendanceHolidays, eq(attendanceHolidays.day, attendanceDays.day))
    .where(
      and(eq(attendanceDays.mode, "wfh"), isNull(attendanceDays.decision), isNull(attendanceHolidays.id)),
    )
    .orderBy(asc(attendanceDays.day), asc(users.name));
  const today = todayIst();
  return rows
    .filter(({ row }) => within(only, row.userId))
    .map(({ row, name }) => ({ ...showDay(row, today), userId: row.userId, name, day: row.day }));
}

/** People never decide their own days, except the only manager there is. */
export async function mayDecideOwn(tx: Tx, me: Actor) {
  return me.role === "manager" && (await otherActiveManagers(tx, me.id)) === 0;
}

async function otherActiveManagers(tx: Tx, managerId: number) {
  const rows = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, "manager"), isNull(users.deactivatedAt), ne(users.id, managerId)));
  return rows.length;
}

export async function decide(
  manager: Actor,
  ids: number[],
  decision: WfhDecision,
  note: string,
  only: Ids = null,
) {
  const unique = [...new Set(ids)];
  if (!unique.length) throw badRequest("Choose the days to decide.");
  const text = note.trim().slice(0, 500) || null;
  return transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(attendanceDays)
      .where(inArray(attendanceDays.id, unique))
      .for("update");
    // Days of people out of reach look the same as days that are not there.
    if (rows.length !== unique.length || rows.some((r) => !within(only, r.userId)))
      throw notFound("Some of those days no longer exist.");
    const days = rows.map((r) => r.day).sort();
    const holidays = await holidayMap(days[0]!, days.at(-1)!, tx);
    const ownAllowed = await mayDecideOwn(tx, manager);
    for (const r of rows) {
      if (!needsDecision(asRecord(r), holidays.has(r.day)))
        throw badRequest("Only WFH days still waiting for a decision can be approved or rejected.");
      if (r.userId === manager.id && !ownAllowed)
        throw forbidden("Another manager has to decide your own WFH days.");
    }
    const now = new Date();
    const names = new Map(
      (
        await tx
          .select({ id: users.id, name: users.name })
          .from(users)
          .where(
            inArray(
              users.id,
              rows.map((r) => r.userId),
            ),
          )
      ).map((u) => [u.id, u.name]),
    );
    for (const r of rows) {
      await tx
        .update(attendanceDays)
        .set({ decision, decidedBy: manager.id, decidedAt: now, decisionNote: text, updatedAt: now })
        .where(eq(attendanceDays.id, r.id));
      await logActivity(
        tx,
        manager,
        decision === "approved" ? "Approved WFH" : "Rejected WFH",
        "attendance",
        r.id,
        `${names.get(r.userId) ?? "Someone"} ${r.day}`,
        text ?? "",
      );
      if (r.userId !== manager.id)
        await notify(tx, {
          userId: r.userId,
          kind: "attendance_decision",
          actorId: manager.id,
          title:
            decision === "approved"
              ? `Your WFH on ${r.day} was approved`
              : `Your WFH on ${r.day} was rejected and counts as leave`,
          body: text,
        });
    }
    changed();
    return { decided: rows.length };
  });
}

/** Everyone today: their status and punches. */
export async function teamToday(now = new Date(), only: Ids = null) {
  const today = todayIst(now);
  const [people, { workingDays }, holidays, rows, leave] = await Promise.all([
    attendancePeople(),
    getSettings(),
    holidayMap(today, today),
    db.select().from(attendanceDays).where(eq(attendanceDays.day, today)),
    leaveMap(today, today),
  ]);
  const byUser = new Map(rows.map((r) => [r.userId, r]));
  return {
    date: today,
    holiday: holidays.get(today) ?? null,
    people: people
      .filter((p) => within(only, p.id))
      .map((p) => {
        const r = byUser.get(p.id) ?? null;
        return {
          id: p.id,
          name: p.name,
          status: dayStatus({
            date: today,
            today,
            record: r && asRecord(r),
            holiday: holidays.has(today),
            leave: leave.get(`${p.id}:${today}`) ?? null,
            workingDays,
            from: p.from,
            until: p.until,
          }),
          record: r ? showDay(r, today) : null,
        };
      }),
  };
}

/** The monthly register: every person × every day, with totals. */
export async function register(month: string, now = new Date(), only: Ids = null) {
  const today = todayIst(now);
  const { first, last, dates } = monthRange(month);
  const [people, { workingDays }, holidays, rows, leave] = await Promise.all([
    attendancePeople({ withInactive: true }),
    getSettings(),
    holidayMap(first, last),
    db
      .select()
      .from(attendanceDays)
      .where(and(gte(attendanceDays.day, first), lte(attendanceDays.day, last))),
    leaveMap(first, last),
  ]);
  const byKey = new Map(rows.map((r) => [`${r.userId}:${r.day}`, r]));
  const rowsOut = people
    // Someone who left before this month, or joins after it, is not on its register.
    .filter((p) => within(only, p.id) && p.from <= last && (!p.until || p.until >= first))
    .map((p) => {
      const totals: MonthTotals = emptyTotals();
      const days = dates.map((date) => {
        const r = byKey.get(`${p.id}:${date}`) ?? null;
        const onLeave = leave.get(`${p.id}:${date}`) ?? null;
        const status: DayStatus = dayStatus({
          date,
          today,
          record: r && asRecord(r),
          holiday: holidays.has(date),
          leave: onLeave,
          workingDays,
          from: p.from,
          until: p.until,
        });
        addToTotals(totals, status, r ? minutesOf(r) : null);
        return {
          status,
          id: r?.id ?? null,
          leaveType: status === "on_leave" ? onLeave : null,
          minutes: r ? minutesOf(r) : null,
          missedPunchOut: r ? !r.punchOutAt && r.day < today : false,
        };
      });
      return { id: p.id, name: p.name, days, totals };
    });
  return {
    month,
    today,
    dates,
    holidays: Object.fromEntries(holidays),
    people: rowsOut,
  };
}

/** An instant as IST "HH:MM". */
const clockTime = (at: Date | null) => {
  if (!at) return null;
  const p = istParts(at);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
};

export const hhmm = (v: string | null | undefined) => (v && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null);

/** A manager corrects a day's punch times (for a missed punch-out, say). Times are IST, that day. */
export async function correctTimes(
  manager: Actor,
  id: number,
  input: { punchIn: string; punchOut: string | null; reason: string },
  only: Ids = null,
) {
  const inAt = hhmm(input.punchIn);
  const outAt = input.punchOut ? hhmm(input.punchOut) : null;
  const reason = input.reason.trim().slice(0, 500);
  if (!inAt || (input.punchOut && !outAt)) throw badRequest("Enter times as HH:MM.");
  if (!reason) throw badRequest("Say why the times are being changed.");
  return transaction(async (tx) => {
    const [row] = await tx.select().from(attendanceDays).where(eq(attendanceDays.id, id)).for("update");
    if (!row || !within(only, row.userId)) throw notFound("That day was not found.");
    if (row.userId === manager.id && !(await mayDecideOwn(tx, manager)))
      throw forbidden("Someone else has to correct your own times.");
    const [person] = await tx.select({ name: users.name }).from(users).where(eq(users.id, row.userId));
    const toInstant = (t: string) => new Date(`${row.day}T${t}:00+05:30`);
    const punchInAt = toInstant(inAt);
    const punchOutAt = outAt ? toInstant(outAt) : null;
    if (punchOutAt && punchOutAt <= punchInAt) throw badRequest("The punch-out must be after the punch-in.");
    if (!punchOutAt && row.day < todayIst()) throw badRequest("Enter the punch-out time for a past day.");
    await tx
      .update(attendanceDays)
      .set({ punchInAt, punchOutAt, correctedBy: manager.id, updatedAt: new Date() })
      .where(eq(attendanceDays.id, id));
    await logActivity(
      tx,
      manager,
      "Corrected attendance times",
      "attendance",
      id,
      `${person?.name ?? "Someone"} ${row.day}`,
      `${inAt}–${outAt ?? ""}`,
      {
        before: { punchIn: clockTime(row.punchInAt), punchOut: clockTime(row.punchOutAt) },
        after: { punchIn: inAt, punchOut: outAt },
        reason,
      },
    );
    changed();
    return { ok: true };
  });
}
