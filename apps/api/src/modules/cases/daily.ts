// The recovery daily report: what each person did on a day, worked out from what they recorded, plus
// the note they write (the same note as Team Work's daily summary). Nothing is copied, so a payment
// verified or a visit corrected later shows in the report at once.
//
// Who a figure belongs to: a visit to the person it was given to, counted on the day it ended; a payment
// or promise to whoever recorded it; a closed case to the person it was assigned to when it closed; a
// follow-up to whoever set it.
import { caseNumber } from "@crm/shared/records";
import { daysBetween, isIsoDate, todayIst } from "@crm/shared/time";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { db } from "../../db/client";
import {
  attendanceDays,
  borrowers,
  caseFollowups,
  casePayments,
  cases,
  caseVisits,
  users,
  workReports,
} from "../../db/schema";
import type { Viewer } from "../../lib/context";
import { badRequest, forbidden } from "../../lib/errors";
import { type Ids, seenIn, within } from "../../lib/scope";
import { viewersWhere } from "../../lib/viewer";
import { dayBounds, modulePeople } from "../teamwork/service";

export const RANGE_MAX_DAYS = 92;

export type Figures = {
  visits: number;
  unsuccessful: number;
  /** Planned for the day (or the days) and not made. */
  notMade: number;
  collected: number;
  payments: number;
  verified: number;
  promises: number;
  promised: number;
  closed: number;
  followUps: number;
};
export const NO_FIGURES: Figures = {
  visits: 0,
  unsuccessful: 0,
  notMade: 0,
  collected: 0,
  payments: 0,
  verified: 0,
  promises: 0,
  promised: 0,
  closed: 0,
  followUps: 0,
};

export function addUp(rows: Figures[]): Figures {
  const out = { ...NO_FIGURES };
  for (const r of rows) for (const k of Object.keys(out) as Array<keyof Figures>) out[k] += r[k];
  out.collected = Math.round(out.collected * 100) / 100;
  out.verified = Math.round(out.verified * 100) / 100;
  out.promised = Math.round(out.promised * 100) / 100;
  return out;
}

/** Each person's figures from `from` to `to`, both IST days included. */
export async function figuresBy(from: string, to: string): Promise<Map<number, Figures>> {
  const start = dayBounds(from).start.toISOString();
  const end = dayBounds(to).end.toISOString();
  const inRange = (col: unknown) => sql`${col} >= ${start}::timestamptz AND ${col} < ${end}::timestamptz`;
  const [made, missed, money, closed, followUps] = await Promise.all([
    db.execute<{ u: number; done: number; failed: number }>(sql`
      SELECT assignee_id AS u, count(*) FILTER (WHERE status = 'completed')::int AS done,
        count(*) FILTER (WHERE status = 'unsuccessful')::int AS failed
      FROM ${caseVisits}
      WHERE assignee_id IS NOT NULL AND status IN ('completed', 'unsuccessful') AND ${inRange(caseVisits.endedAt)}
      GROUP BY 1`),
    db.execute<{ u: number; n: number }>(sql`
      SELECT assignee_id AS u, count(*)::int AS n FROM ${caseVisits}
      WHERE assignee_id IS NOT NULL AND status IN ('scheduled', 'started') AND day >= ${from} AND day <= ${to}
      GROUP BY 1`),
    db.execute<{ u: number; kind: string; n: number; amount: number; verified: number }>(sql`
      SELECT created_by AS u, kind, count(*) FILTER (WHERE status NOT IN ('rejected', 'withdrawn'))::int AS n,
        coalesce(sum(amount) FILTER (WHERE status NOT IN ('rejected', 'withdrawn')), 0)::float8 AS amount,
        coalesce(sum(amount) FILTER (WHERE status = 'verified'), 0)::float8 AS verified
      FROM ${casePayments}
      WHERE created_by IS NOT NULL AND ${inRange(casePayments.createdAt)}
      GROUP BY 1, 2`),
    db.execute<{ u: number; n: number }>(sql`
      SELECT assignee_id AS u, count(*)::int AS n FROM ${cases}
      WHERE assignee_id IS NOT NULL AND ${inRange(cases.closedAt)} GROUP BY 1`),
    db.execute<{ u: number; n: number }>(sql`
      SELECT created_by AS u, count(*)::int AS n FROM ${caseFollowups}
      WHERE created_by IS NOT NULL AND ${inRange(caseFollowups.createdAt)} GROUP BY 1`),
  ]);
  const out = new Map<number, Figures>();
  const of = (u: number) => {
    const f = out.get(u) ?? { ...NO_FIGURES };
    out.set(u, f);
    return f;
  };
  for (const r of made) Object.assign(of(r.u), { visits: r.done, unsuccessful: r.failed });
  for (const r of missed) of(r.u).notMade = r.n;
  for (const r of money) {
    const f = of(r.u);
    if (r.kind === "reported") Object.assign(f, { payments: r.n, collected: r.amount, verified: r.verified });
    else Object.assign(f, { promises: r.n, promised: r.amount });
  }
  for (const r of closed) of(r.u).closed = r.n;
  for (const r of followUps) of(r.u).followUps = r.n;
  return out;
}

const anything = (f: Figures) =>
  Boolean(f.visits || f.unsuccessful || f.payments || f.promises || f.closed || f.followUps);

/**
 * The people someone may see the reports of: everyone with Recovery, as far as their role reaches, and
 * anyone else in reach with figures in the period, such as someone who has since left (item 41), so
 * past totals do not change when people do.
 */
async function peopleSeen(only: Ids, figures: Map<number, Figures>) {
  const current = (await modulePeople("cases")).filter((p) => within(only, p.id));
  const known = new Set(current.map((p) => p.id));
  const others = [...figures.keys()].filter((id) => !known.has(id) && within(only, id));
  const more = others.length
    ? await db
        .select({ id: users.id, name: users.name, gone: users.deactivatedAt })
        .from(users)
        .where(inArray(users.id, others))
    : [];
  return [
    ...current.map((p) => ({ id: p.id, name: p.name, active: true })),
    ...more.map((p) => ({ id: p.id, name: p.name, active: p.gone === null })),
  ].sort((a, b) => a.name.localeCompare(b.name));
}

/** Field work on the day: a visit made, a payment reported or a promise noted. Not office work. */
const fieldWork = (f: Figures) => Boolean(f.visits || f.unsuccessful || f.payments || f.promises);

export async function canSeeRecoveryDay(viewer: Viewer, userId: number) {
  return viewer.id === userId || within(await seenIn(viewer, "cases"), userId);
}

/** One person's day: the figures, what is behind them, their attendance and their note. */
export async function recoveryDay(viewer: Viewer, userId: number, day: string, now = new Date()) {
  if (!isIsoDate(day)) throw badRequest("Choose a day.");
  if (!(await canSeeRecoveryDay(viewer, userId)))
    throw forbidden("Only their managers can see other people's reports.");
  const { start, end } = dayBounds(day);
  const [s, e] = [start.toISOString(), end.toISOString()];
  const inDay = (col: unknown) => sql`${col} >= ${s}::timestamptz AND ${col} < ${e}::timestamptz`;
  const [[person], figures, visits, payments, closed, [report], [att]] = await Promise.all([
    db.select({ id: users.id, name: users.name }).from(users).where(eq(users.id, userId)),
    figuresBy(day, day),
    db
      .select({
        id: caseVisits.id,
        caseId: caseVisits.caseId,
        borrower: borrowers.name,
        status: caseVisits.status,
        outcome: caseVisits.outcome,
        failReason: caseVisits.failReason,
        endedAt: caseVisits.endedAt,
      })
      .from(caseVisits)
      .innerJoin(cases, eq(cases.id, caseVisits.caseId))
      .innerJoin(borrowers, eq(borrowers.id, cases.borrowerId))
      .where(
        and(
          eq(caseVisits.assigneeId, userId),
          sql`((${caseVisits.status} IN ('completed', 'unsuccessful') AND ${inDay(caseVisits.endedAt)})
            OR (${caseVisits.status} IN ('scheduled', 'started') AND ${caseVisits.day} = ${day}))`,
        ),
      )
      .orderBy(sql`${caseVisits.endedAt} NULLS LAST`, caseVisits.id)
      .limit(300),
    db
      .select({
        id: casePayments.id,
        caseId: casePayments.caseId,
        borrower: borrowers.name,
        kind: casePayments.kind,
        amount: casePayments.amount,
        extent: casePayments.extent,
        day: casePayments.day,
        status: casePayments.status,
      })
      .from(casePayments)
      .innerJoin(cases, eq(cases.id, casePayments.caseId))
      .innerJoin(borrowers, eq(borrowers.id, cases.borrowerId))
      // One withdrawn as a mistake is not part of anyone's day.
      .where(
        and(
          eq(casePayments.createdBy, userId),
          inDay(casePayments.createdAt),
          ne(casePayments.status, "withdrawn"),
        ),
      )
      .orderBy(casePayments.createdAt)
      .limit(300),
    db
      .select({ id: cases.id, borrower: borrowers.name, stage: cases.stage, closeReason: cases.closeReason })
      .from(cases)
      .innerJoin(borrowers, eq(borrowers.id, cases.borrowerId))
      .where(and(eq(cases.assigneeId, userId), inDay(cases.closedAt)))
      .limit(300),
    db
      .select()
      .from(workReports)
      .where(and(eq(workReports.userId, userId), eq(workReports.day, day))),
    db
      .select()
      .from(attendanceDays)
      .where(and(eq(attendanceDays.userId, userId), eq(attendanceDays.day, day))),
  ]);
  if (!person) throw badRequest("That person was not found.");
  const number = <T extends { caseId: number }>(r: T) => ({ ...r, number: caseNumber(r.caseId) });
  return {
    person,
    day,
    today: todayIst(now),
    editable: userId === viewer.id && day === todayIst(now),
    figures: figures.get(userId) ?? { ...NO_FIGURES },
    visits: visits.map(number),
    payments: payments.map(number),
    closed: closed.map((c) => ({ ...c, caseId: c.id, number: caseNumber(c.id) })),
    report: report
      ? { done: report.done, blockers: report.blockers, plan: report.plan, updatedAt: report.updatedAt }
      : null,
    attendance: att ? { mode: att.mode, punchInAt: att.punchInAt, punchOutAt: att.punchOutAt } : null,
  };
}

/** Everyone's day in one table, with who has not written their note. */
export async function recoveryTeamDay(day: string, only: Ids) {
  if (!isIsoDate(day)) throw badRequest("Choose a day.");
  const [figures, reports, atts, viewers] = await Promise.all([
    figuresBy(day, day),
    db.select().from(workReports).where(eq(workReports.day, day)),
    db.select().from(attendanceDays).where(eq(attendanceDays.day, day)),
    viewersWhere(undefined),
  ]);
  const people = await peopleSeen(only, figures);
  // The note is owed by active people who can be given cases (D9).
  const works = new Set(viewers.filter((v) => v.worksCases).map((v) => v.id));
  const reportBy = new Map(reports.map((r) => [r.userId, r]));
  const attBy = new Map(atts.map((a) => [a.userId, a]));
  const rows = people.map((p) => {
    const f = figures.get(p.id) ?? { ...NO_FIGURES };
    const report = reportBy.get(p.id);
    const att = attBy.get(p.id);
    return {
      id: p.id,
      name: p.name,
      active: p.active,
      worked: Boolean(att || anything(f) || report),
      // Punched in or out in the field that day; setting a follow-up from the office is not enough.
      owes: p.active && works.has(p.id) && Boolean(att || fieldWork(f)),
      figures: f,
      attendance: att ? { mode: att.mode, punchInAt: att.punchInAt, punchOutAt: att.punchOutAt } : null,
      report: report ? { done: report.done, blockers: report.blockers, plan: report.plan } : null,
    };
  });
  const shown = rows.filter((r) => r.worked || r.figures.notMade);
  return {
    day,
    people: shown,
    totals: addUp(shown.map((r) => r.figures)),
    notSubmitted: rows.filter((r) => r.owes && !r.report).map((r) => ({ id: r.id, name: r.name })),
  };
}

/** Totals per person over a range of days. */
export async function recoveryRange(from: string, to: string, only: Ids) {
  if (!isIsoDate(from) || !isIsoDate(to) || from > to) throw badRequest("Choose a start and an end date.");
  if (daysBetween(from, to) >= RANGE_MAX_DAYS) throw badRequest(`Choose at most ${RANGE_MAX_DAYS} days.`);
  const [figures, notes] = await Promise.all([
    figuresBy(from, to),
    db.execute<{ u: number; n: number }>(sql`
      SELECT user_id AS u, count(*)::int AS n FROM ${workReports}
      WHERE day >= ${from} AND day <= ${to} GROUP BY 1`),
  ]);
  const people = await peopleSeen(only, figures);
  const noteBy = new Map(notes.map((r) => [r.u, r.n]));
  const rows = people
    .map((p) => ({
      id: p.id,
      name: p.name,
      active: p.active,
      figures: figures.get(p.id) ?? { ...NO_FIGURES },
      notes: noteBy.get(p.id) ?? 0,
    }))
    .filter((r) => anything(r.figures) || r.figures.notMade || r.notes);
  return {
    from,
    to,
    days: daysBetween(from, to) + 1,
    people: rows,
    totals: addUp(rows.map((r) => r.figures)),
  };
}

export async function rangeWorkbook(from: string, to: string, only: Ids, company: string) {
  const report = await recoveryRange(from, to, only);
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = company;
  const ws = wb.addWorksheet("Daily report totals", { views: [{ state: "frozen", xSplit: 1, ySplit: 1 }] });
  const heads = [
    "Name",
    "Visits made",
    "Unsuccessful visits",
    "Planned, not made",
    "Payments reported",
    "Amount reported (₹)",
    "Of it verified (₹)",
    "Promises",
    "Amount promised (₹)",
    "Cases closed",
    "Follow-ups set",
    "Notes written",
  ];
  ws.addRow(heads);
  ws.getRow(1).font = { bold: true };
  ws.getColumn(1).width = 26;
  for (let i = 2; i <= heads.length; i += 1) ws.getColumn(i).width = 16;
  const line = (name: string, f: Figures, notes: number | string) => [
    name,
    f.visits,
    f.unsuccessful,
    f.notMade,
    f.payments,
    f.collected,
    f.verified,
    f.promises,
    f.promised,
    f.closed,
    f.followUps,
    notes,
  ];
  for (const p of report.people) ws.addRow(line(p.name, p.figures, p.notes));
  ws.addRow(
    line(
      "Total",
      report.totals,
      report.people.reduce((n, p) => n + p.notes, 0),
    ),
  ).font = { bold: true };
  for (const col of [6, 7, 9]) ws.getColumn(col).numFmt = "#,##0.00";
  ws.addRow([]);
  ws.addRow([
    `From ${from} to ${to}. Amounts are as reported by staff; "verified" is what has been checked.`,
  ]);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}
