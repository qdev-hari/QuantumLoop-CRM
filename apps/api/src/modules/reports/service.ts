// The reports themselves. Each returns columns and rows; the page and the files are drawn from the same
// result, so what is downloaded is what was shown. A download is limited further, to the people and cases
// someone's role lets them export.
import { seesOthers } from "@crm/shared/access";
import { DAY_STATUS, dayStatus, hoursLabel, LEAVE_LABELS } from "@crm/shared/attendance";
import {
  caseNumber,
  customFields,
  findField,
  optionLabel,
  PAID_EXTENTS,
  PLACE_CHECKS,
  type PlaceCheck,
  showValue,
  stageLabel,
} from "@crm/shared/records";
import type { ReportColumn, ReportKey, ReportRow } from "@crm/shared/reports";
import { addDays, daysBetween, nowTimeIst, todayIst } from "@crm/shared/time";
import { and, asc, between, desc, eq, gte, lte, ne, notInArray, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../../db/client";
import {
  attendanceDays,
  attendancePunches,
  borrowers,
  branches,
  caseEvents,
  caseFollowups,
  casePayments,
  cases,
  caseVisits,
  lenders,
  users,
  workTasks,
} from "../../db/schema";
import type { CurrentUser } from "../../lib/context";
import { badRequest } from "../../lib/errors";
import { allowedFor, both, type Ids, seenIn, within } from "../../lib/scope";
import { istDate, outer } from "../../lib/sqlx";
import { attendancePeople, getSettings, holidayMap, leaveMap } from "../attendance/service";
import { casesIn, visibleCases, workOf } from "../cases/policy";
import { caseConfig, taskConfig } from "../customize/service";
import { assignedWithin } from "../dashboard/numbers";
import { openTasks } from "../tasks/rules";
import { caseMatches, type Filters, isOneOf } from "./filters";

export type ReportInput = {
  me: CurrentUser;
  from: string;
  to: string;
  f: Filters;
  stage?: string;
  status?: string;
  outcome?: string;
  /** Only what the person may download. */
  exporting: boolean;
  limit: number;
};
export type ReportResult = { columns: ReportColumn[]; rows: ReportRow[] };

const person = alias(users, "person");
const manager = alias(users, "manager");
const closedBy = alias(users, "closed_by");

const exportable = (q: ReportInput): SQL | undefined =>
  q.exporting ? casesIn(q.me, q.me.grants.can["reports.export"]) : undefined;
const stageIs = (q: ReportInput) => (q.stage ? eq(cases.stage, q.stage) : undefined);
async function peopleFor(q: ReportInput, module: "attendance" | "tasks" | "cases"): Promise<Ids> {
  const seen = both(await seenIn(q.me, module), q.f.people);
  return q.exporting ? both(seen, await allowedFor(q.me, "reports.export")) : seen;
}
const clock = (at: Date | null) => (at ? nowTimeIst(at) : null);

const CASE_COLUMNS: ReportColumn[] = [
  { key: "number", label: "Case", link: "case" },
  { key: "borrower", label: "Borrower" },
  { key: "lender", label: "Lender" },
  { key: "reference", label: "Bank reference" },
];
const caseFields = {
  caseId: cases.id,
  borrower: borrowers.name,
  lender: lenders.name,
  reference: cases.reference,
  branch: branches.name,
  stage: cases.stage,
};

// ---------- visits ----------

async function visits(q: ReportInput): Promise<ReportResult> {
  const config = await caseConfig();
  const rows = await db
    .select({
      ...caseFields,
      v: caseVisits,
      person: person.name,
      casePriority: cases.priority,
      photos: sql<number>`(SELECT count(*)::int FROM case_visit_photos p WHERE p.visit_id = ${outer(caseVisits.id)})`,
    })
    .from(caseVisits)
    .innerJoin(cases, eq(cases.id, caseVisits.caseId))
    .innerJoin(borrowers, eq(borrowers.id, cases.borrowerId))
    .innerJoin(lenders, eq(lenders.id, cases.lenderId))
    .leftJoin(branches, eq(branches.id, cases.branchId))
    .leftJoin(person, eq(person.id, caseVisits.assigneeId))
    .where(
      and(
        workOf(q.me, caseVisits.assigneeId),
        exportable(q),
        caseMatches(q.f, caseVisits.assigneeId),
        between(caseVisits.day, q.from, q.to),
        stageIs(q),
        q.status ? eq(caseVisits.status, q.status) : undefined,
        q.outcome
          ? sql`(${caseVisits.outcome} = ${q.outcome} OR ${caseVisits.failReason} = ${q.outcome})`
          : undefined,
      ),
    )
    .orderBy(desc(caseVisits.day), asc(person.name), asc(caseVisits.id))
    .limit(q.limit);
  const status: Record<string, string> = {
    scheduled: "Planned",
    started: "Under way",
    completed: "Completed",
    unsuccessful: "Unsuccessful",
    cancelled: "Cancelled",
  };
  const today = todayIst();
  return {
    columns: [
      { key: "day", label: "Date", type: "date", link: "visit" },
      { key: "person", label: "Person" },
      ...CASE_COLUMNS,
      { key: "branch", label: "Branch" },
      { key: "priority", label: "Priority" },
      { key: "status", label: "Status" },
      { key: "outcome", label: "Outcome or reason" },
      { key: "remark", label: "Notes" },
      { key: "started", label: "Started" },
      { key: "ended", label: "Submitted" },
      { key: "minutes", label: "Minutes", type: "number" },
      { key: "place", label: "Location at start" },
      { key: "metres", label: "Metres away", type: "number" },
      { key: "reason", label: "Reason given" },
      { key: "photos", label: "Photos", type: "number" },
    ],
    rows: rows.map(({ v, ...r }) => ({
      ...r,
      number: caseNumber(r.caseId),
      visitId: v.id,
      day: v.day,
      priority: v.priority ?? r.casePriority,
      status: v.status === "scheduled" && v.day < today ? "Missed" : (status[v.status] ?? v.status),
      outcome: v.outcome
        ? optionLabel(config.lists.visitOutcomes, v.outcome)
        : v.failReason
          ? optionLabel(config.lists.failReasons, v.failReason)
          : v.cancelReason,
      remark: v.remark,
      started: clock(v.startedAt),
      ended: clock(v.endedAt),
      minutes:
        v.startedAt && v.endedAt ? Math.round((v.endedAt.getTime() - v.startedAt.getTime()) / 60_000) : null,
      place: v.startCheck ? PLACE_CHECKS[v.startCheck as PlaceCheck] : null,
      metres: v.startMetres,
      reason: [v.startReason ?? v.windowReason, v.photoReason && `No photo: ${v.photoReason}`]
        .filter(Boolean)
        .join("; "),
    })),
  };
}

// ---------- pending ----------

async function pending(q: ReportInput): Promise<ReportResult> {
  const config = await caseConfig();
  const today = todayIst();
  const closed = config.stages.filter((s) => s.kind !== "open").map((s) => s.key);
  const open = closed.length ? notInArray(cases.stage, closed) : undefined;
  const wants = (kind: string) => !q.status || q.status === kind;
  const base = { ...caseFields, priority: cases.priority, person: person.name, manager: manager.name };
  const still = { movedFrom: sql<string | null>`NULL` };
  const out: ReportRow[] = [];
  const add = (
    kind: string,
    rows: Array<
      { caseId: number | null; stage: string | null; due: string | null; what: string | null } & ReportRow
    >,
  ) => {
    for (const r of rows)
      out.push({
        ...r,
        kind,
        number: r.caseId ? caseNumber(r.caseId) : null,
        stage: r.stage ? stageLabel(config, r.stage) : null,
        late: r.due && r.due < today ? daysBetween(r.due, today) : null,
      });
  };

  if (wants("unassigned") && !q.f.chosen)
    add(
      "Case not assigned",
      await db
        .select({ ...base, ...still, due: sql<string | null>`NULL`, what: sql<string | null>`NULL` })
        .from(cases)
        .innerJoin(borrowers, eq(borrowers.id, cases.borrowerId))
        .innerJoin(lenders, eq(lenders.id, cases.lenderId))
        .leftJoin(branches, eq(branches.id, cases.branchId))
        .leftJoin(person, eq(person.id, cases.assigneeId))
        .leftJoin(manager, eq(manager.id, cases.managerId))
        .where(
          and(
            visibleCases(q.me),
            exportable(q),
            caseMatches(q.f, cases.assigneeId),
            open,
            sql`${cases.assigneeId} IS NULL`,
          ),
        )
        .orderBy(asc(cases.createdAt))
        .limit(q.limit),
    );

  const visitRows = (where: SQL) =>
    db
      .select({
        ...base,
        due: caseVisits.day,
        movedFrom: caseVisits.movedFrom,
        what: sql<string | null>`coalesce(${caseVisits.failReason}, ${caseVisits.instructions})`,
      })
      .from(caseVisits)
      .innerJoin(cases, eq(cases.id, caseVisits.caseId))
      .innerJoin(borrowers, eq(borrowers.id, cases.borrowerId))
      .innerJoin(lenders, eq(lenders.id, cases.lenderId))
      .leftJoin(branches, eq(branches.id, cases.branchId))
      .leftJoin(person, eq(person.id, caseVisits.assigneeId))
      .leftJoin(manager, eq(manager.id, cases.managerId))
      .where(
        and(
          workOf(q.me, caseVisits.assigneeId),
          exportable(q),
          caseMatches(q.f, caseVisits.assigneeId),
          open,
          where,
        ),
      )
      .orderBy(asc(caseVisits.day))
      .limit(q.limit);
  if (wants("missed"))
    add(
      "Missed visit",
      await visitRows(sql`${caseVisits.status} = 'scheduled' AND ${caseVisits.day} < ${today}`),
    );
  if (wants("failed"))
    // The last visit failed, and neither another visit nor a follow-up is planned.
    add(
      "Unsuccessful, nothing planned",
      await visitRows(sql`${caseVisits.status} = 'unsuccessful'
        AND NOT EXISTS (SELECT 1 FROM case_visits v WHERE v.case_id = ${cases.id} AND v.id > ${caseVisits.id} AND v.status <> 'cancelled')
        AND NOT EXISTS (SELECT 1 FROM case_followups f WHERE f.case_id = ${cases.id} AND f.status = 'open')`),
    );

  const followUps = (where: SQL) =>
    db
      .select({ ...base, ...still, due: caseFollowups.day, what: caseFollowups.reason })
      .from(caseFollowups)
      .innerJoin(cases, eq(cases.id, caseFollowups.caseId))
      .innerJoin(borrowers, eq(borrowers.id, cases.borrowerId))
      .innerJoin(lenders, eq(lenders.id, cases.lenderId))
      .leftJoin(branches, eq(branches.id, cases.branchId))
      .leftJoin(person, eq(person.id, caseFollowups.ownerId))
      .leftJoin(manager, eq(manager.id, cases.managerId))
      .where(
        and(
          workOf(q.me, caseFollowups.ownerId),
          exportable(q),
          caseMatches(q.f, caseFollowups.ownerId),
          eq(caseFollowups.status, "open"),
          where,
        ),
      )
      .orderBy(asc(caseFollowups.day))
      .limit(q.limit);
  if (wants("late")) add("Follow-up overdue", await followUps(sql`${caseFollowups.day} < ${today}`));
  if (wants("due")) add("Follow-up due today", await followUps(sql`${caseFollowups.day} = ${today}`));

  if (q.me.modules.includes("tasks") && seesOthers(q.me.grants, "tasks")) {
    const only = await peopleFor(q, "tasks");
    const task = (where: SQL | undefined) =>
      db
        .select({
          ...base,
          // The case's own columns stay empty for someone the case is not open to.
          caseId: sql<number | null>`${cases.id}`,
          stage: sql<string | null>`${cases.stage}`,
          priority: sql<string | null>`coalesce(${workTasks.priority}, ${cases.priority})`,
          person: sql<
            string | null
          >`(SELECT string_agg(u.name, ', ' ORDER BY u.name) FROM work_task_assignees a JOIN users u ON u.id = a.user_id WHERE a.task_id = ${outer(workTasks.id)})`,
          due: workTasks.dueDate,
          movedFrom: workTasks.movedFrom,
          what: sql<string | null>`concat_ws(': ', ${workTasks.title}, ${workTasks.closeReason})`,
        })
        .from(workTasks)
        .leftJoin(cases, and(eq(cases.id, workTasks.caseId), visibleCases(q.me), exportable(q)))
        .leftJoin(borrowers, eq(borrowers.id, cases.borrowerId))
        .leftJoin(lenders, eq(lenders.id, cases.lenderId))
        .leftJoin(branches, eq(branches.id, cases.branchId))
        .leftJoin(manager, eq(manager.id, cases.managerId))
        .where(
          and(
            where,
            q.f.lender ? eq(cases.lenderId, q.f.lender) : undefined,
            q.f.priority
              ? sql`coalesce(${workTasks.priority}, ${cases.priority}) = ${q.f.priority}`
              : undefined,
          ),
        )
        .orderBy(sql`${workTasks.dueDate} NULLS LAST`, asc(workTasks.id))
        .limit(q.limit);
    const nobody = sql`NOT EXISTS (SELECT 1 FROM work_task_assignees a WHERE a.task_id = ${workTasks.id})`;
    const given = and(assignedWithin(only), sql`NOT (${nobody})`);
    const active = openTasks;
    const overdue = sql`${workTasks.dueDate} < ${today}`;
    if (wants("task_late")) add("Task overdue", await task(and(active, given, overdue)));
    // With nobody on it, whoever made it says whose it is.
    if (wants("task_unassigned") && !q.f.chosen)
      add("Task not assigned", await task(and(active, nobody, isOneOf(workTasks.createdBy, only))));
    if (wants("task_failed"))
      add(
        "Task unsuccessful",
        await task(
          and(
            eq(workTasks.closedAs, "lost"),
            given,
            sql`${workTasks.completedAt} > now() - interval '30 days'`,
          ),
        ),
      );
    if (wants("task_open")) add("Task given", await task(and(active, given, sql`${overdue} IS NOT TRUE`)));
    if (q.status === "moved")
      add("Task moved", await task(and(active, given, sql`${workTasks.movedFrom} IS NOT NULL`)));
  }
  if (wants("planned"))
    add(
      "Visit planned",
      await visitRows(
        sql`(${caseVisits.status} = 'started' OR (${caseVisits.status} = 'scheduled' AND ${caseVisits.day} >= ${today}))`,
      ),
    );
  // Already listed above under what they are now, so only on their own when asked for.
  if (q.status === "moved")
    add(
      "Visit moved",
      await visitRows(sql`${caseVisits.status} = 'scheduled' AND ${caseVisits.movedFrom} IS NOT NULL`),
    );
  return {
    columns: [
      { key: "kind", label: "What" },
      { key: "what", label: "Detail" },
      ...CASE_COLUMNS,
      { key: "person", label: "Person" },
      { key: "manager", label: "Managed by" },
      { key: "branch", label: "Branch" },
      { key: "priority", label: "Priority" },
      { key: "stage", label: "Stage" },
      { key: "due", label: "Due", type: "date" },
      { key: "late", label: "Days late", type: "number" },
      { key: "movedFrom", label: "Moved from", type: "date" },
    ],
    rows: out.slice(0, q.limit),
  };
}

// ---------- case activity ----------

async function activity(q: ReportInput): Promise<ReportResult> {
  const config = await caseConfig();
  const on = istDate(caseEvents.createdAt);
  const rows = await db
    .select({ ...caseFields, e: caseEvents })
    .from(caseEvents)
    .innerJoin(cases, eq(cases.id, caseEvents.caseId))
    .innerJoin(borrowers, eq(borrowers.id, cases.borrowerId))
    .innerJoin(lenders, eq(lenders.id, cases.lenderId))
    .leftJoin(branches, eq(branches.id, cases.branchId))
    .where(
      and(
        visibleCases(q.me),
        exportable(q),
        caseMatches(q.f, cases.assigneeId),
        sql`${on} BETWEEN ${q.from} AND ${q.to}`,
        stageIs(q),
      ),
    )
    .orderBy(desc(caseEvents.id))
    .limit(q.limit);
  return {
    columns: [
      { key: "day", label: "Date", type: "date" },
      { key: "time", label: "Time" },
      ...CASE_COLUMNS,
      { key: "event", label: "What happened" },
      { key: "detail", label: "Detail" },
      { key: "person", label: "By" },
      { key: "stage", label: "Stage now" },
    ],
    rows: rows.map(({ e, ...r }) => ({
      ...r,
      number: caseNumber(r.caseId),
      stage: stageLabel(config, r.stage),
      day: todayIst(e.createdAt),
      time: clock(e.createdAt),
      event: e.event,
      detail: e.detail,
      person: e.userName,
    })),
  };
}

// ---------- promises and payments ----------

async function payments(q: ReportInput): Promise<ReportResult> {
  const config = await caseConfig();
  const rows = await db
    .select({ ...caseFields, p: casePayments, person: person.name, decided: closedBy.name })
    .from(casePayments)
    .innerJoin(cases, eq(cases.id, casePayments.caseId))
    .innerJoin(borrowers, eq(borrowers.id, cases.borrowerId))
    .innerJoin(lenders, eq(lenders.id, cases.lenderId))
    .leftJoin(branches, eq(branches.id, cases.branchId))
    .leftJoin(person, eq(person.id, casePayments.createdBy))
    .leftJoin(closedBy, eq(closedBy.id, casePayments.decidedBy))
    .where(
      and(
        visibleCases(q.me),
        exportable(q),
        caseMatches(q.f, cases.assigneeId),
        between(casePayments.day, q.from, q.to),
        stageIs(q),
        // A withdrawn one was a mistake: listed only when asked for.
        q.status ? eq(casePayments.status, q.status) : ne(casePayments.status, "withdrawn"),
      ),
    )
    .orderBy(desc(casePayments.day), desc(casePayments.id))
    .limit(q.limit);
  const status: Record<string, string> = {
    open: "Promise waiting",
    kept: "Promise kept",
    broken: "Promise broken",
    unverified: "Reported, not verified",
    verified: "Verified",
    rejected: "Could not verify",
    withdrawn: "Withdrawn as a mistake",
  };
  return {
    columns: [
      { key: "day", label: "Date", type: "date" },
      { key: "kind", label: "Kind" },
      { key: "amount", label: "Amount (₹)", type: "money" },
      { key: "extent", label: "Full or partial" },
      { key: "status", label: "Status" },
      ...CASE_COLUMNS,
      { key: "branch", label: "Branch" },
      { key: "channel", label: "How paid" },
      { key: "receipt", label: "Receipt or UTR" },
      { key: "person", label: "Noted by" },
      { key: "decided", label: "Checked by" },
      { key: "note", label: "Note" },
      { key: "stage", label: "Stage" },
    ],
    rows: rows.map(({ p, ...r }) => ({
      ...r,
      number: caseNumber(r.caseId),
      stage: stageLabel(config, r.stage),
      day: p.day,
      kind: p.kind === "promise" ? "Promise" : "Reported payment",
      amount: p.amount,
      extent: p.extent && PAID_EXTENTS[p.extent],
      status: status[p.status] ?? p.status,
      channel: p.channel,
      receipt: p.reference,
      note: [p.note, p.decisionNote].filter(Boolean).join(" · ") || null,
    })),
  };
}

// ---------- attendance ----------

async function attendanceRows(q: ReportInput, only: Ids) {
  const today = todayIst();
  const [people, { workingDays }, holidays, days, leave, punches, places] = await Promise.all([
    attendancePeople({ withInactive: true }),
    getSettings(),
    holidayMap(q.from, q.to),
    db
      .select()
      .from(attendanceDays)
      .where(and(gte(attendanceDays.day, q.from), lte(attendanceDays.day, q.to))),
    leaveMap(q.from, q.to),
    db
      .select()
      .from(attendancePunches)
      .where(and(gte(attendancePunches.day, q.from), lte(attendancePunches.day, q.to))),
    db
      .select({ id: users.id, code: users.employeeCode, branch: branches.name })
      .from(users)
      .leftJoin(branches, eq(branches.id, users.branchId)),
  ]);
  const record = new Map(days.map((d) => [`${d.userId}:${d.day}`, d]));
  const where = new Map(places.map((p) => [p.id, p]));
  const out = [];
  for (let day = q.to; day >= q.from; day = addDays(day, -1)) {
    if (day > today) continue;
    for (const p of people) {
      if (!within(only, p.id)) continue;
      const r = record.get(`${p.id}:${day}`);
      const onLeave = leave.get(`${p.id}:${day}`) ?? null;
      const status = dayStatus({
        date: day,
        today,
        record: r
          ? { mode: r.mode as "office" | "wfh", decision: r.decision as "approved" | "rejected" | null }
          : null,
        holiday: holidays.has(day),
        leave: onLeave,
        workingDays,
        from: p.from,
        until: p.until,
      });
      if (status === "none") continue;
      const mine = punches.filter((x) => x.userId === p.id && x.day === day);
      out.push({ p, day, r, status, onLeave, mine, place: where.get(p.id) });
    }
  }
  return out;
}

const minutesOf = (r: { punchInAt: Date; punchOutAt: Date | null } | undefined) =>
  r?.punchOutAt ? Math.max(0, Math.round((r.punchOutAt.getTime() - r.punchInAt.getTime()) / 60_000)) : null;

async function attendance(q: ReportInput): Promise<ReportResult> {
  if (daysBetween(q.from, q.to) > 92) throw badRequest("Choose up to three months for attendance.");
  const today = todayIst();
  const rows = await attendanceRows(q, await peopleFor(q, "attendance"));
  return {
    columns: [
      { key: "day", label: "Date", type: "date" },
      { key: "person", label: "Person" },
      { key: "code", label: "Employee ID" },
      { key: "branch", label: "Branch" },
      { key: "status", label: "Status" },
      { key: "in", label: "In" },
      { key: "out", label: "Out" },
      { key: "hours", label: "Hours" },
      { key: "exceptions", label: "Exceptions" },
      { key: "corrected", label: "Corrected" },
    ],
    rows: rows.slice(0, q.limit).map(({ p, day, r, status, onLeave, mine, place }) => {
      const minutes = minutesOf(r);
      const odd = [
        r && !r.punchOutAt && day < today && "No punch-out",
        ...mine
          .filter((x) => x.note)
          .map((x) => `Punch ${x.kind}: ${x.note}${x.needsReview ? " (to look at)" : ""}`),
      ].filter(Boolean);
      return {
        day,
        person: p.name,
        code: place?.code ?? null,
        branch: place?.branch ?? null,
        status: onLeave && status === "on_leave" ? LEAVE_LABELS[onLeave] : DAY_STATUS[status].label,
        in: clock(r?.punchInAt ?? null),
        out: clock(r?.punchOutAt ?? null),
        hours: minutes === null ? null : hoursLabel(minutes),
        exceptions: odd.join("; ") || null,
        corrected: r?.correctedBy ? "Yes" : null,
      };
    }),
  };
}

// ---------- tasks ----------

async function tasks(q: ReportInput): Promise<ReportResult> {
  const today = todayIst();
  const config = await taskConfig();
  const priorities = findField(config, "priority")?.options ?? [];
  const extra = customFields(config).filter((f) => f.inList && !f.hidden);
  const names = extra.some((f) => f.type === "person")
    ? new Map((await db.select({ id: users.id, name: users.name }).from(users)).map((u) => [u.id, u.name]))
    : new Map<number, string>();
  const open = openTasks;
  const status = {
    open,
    late: sql`${open} AND ${workTasks.dueDate} < ${today}`,
    moved: sql`${workTasks.movedFrom} IS NOT NULL`,
    done: eq(workTasks.closedAs, "won"),
    failed: eq(workTasks.closedAs, "lost"),
    cancelled: eq(workTasks.closedAs, "stopped"),
  }[q.status ?? ""];
  const rows = await db
    .select({
      title: workTasks.title,
      status: workTasks.status,
      closedAs: workTasks.closedAs,
      custom: workTasks.custom,
      priority: workTasks.priority,
      due: sql<string>`${workTasks.dueDate}::text`,
      finished: workTasks.completedAt,
      caseId: workTasks.caseId,
      movedFrom: workTasks.movedFrom,
      reason: sql<string | null>`coalesce(${workTasks.closeReason}, ${workTasks.moveReason})`,
      person: sql<
        string | null
      >`(SELECT string_agg(u.name, ', ' ORDER BY u.name) FROM work_task_assignees a JOIN users u ON u.id = a.user_id WHERE a.task_id = ${outer(workTasks.id)})`,
    })
    .from(workTasks)
    .where(and(assignedWithin(await peopleFor(q, "tasks")), between(workTasks.dueDate, q.from, q.to), status))
    .orderBy(desc(workTasks.dueDate), asc(workTasks.id))
    .limit(q.limit);
  return {
    columns: [
      { key: "due", label: "Due", type: "date" },
      { key: "title", label: config.names.one },
      { key: "number", label: "Case", link: "case" },
      { key: "person", label: "Given to" },
      { key: "status", label: "Status" },
      { key: "priority", label: "Priority" },
      { key: "late", label: "Days late", type: "number" },
      { key: "finished", label: "Finished", type: "date" },
      { key: "movedFrom", label: "Moved from", type: "date" },
      { key: "reason", label: "Reason given" },
      ...extra.map((f) => ({ key: `c:${f.key}`, label: f.label })),
    ],
    rows: rows.map(({ custom, ...r }) => ({
      ...r,
      ...Object.fromEntries(
        extra.map((f) => [`c:${f.key}`, showValue(f, custom[f.key], (id) => names.get(id)) || null]),
      ),
      status: stageLabel(config, r.status),
      priority: r.priority && optionLabel(priorities, r.priority),
      number: r.caseId ? caseNumber(r.caseId) : null,
      late: !r.closedAs && r.due < today ? daysBetween(r.due, today) : null,
      finished: r.finished ? todayIst(r.finished) : null,
    })),
  };
}

// ---------- by person ----------

async function people(q: ReportInput): Promise<ReportResult> {
  const only = await peopleFor(q, "cases");
  const everyone = await db
    .select({ id: users.id, name: users.name, branch: branches.name })
    .from(users)
    .leftJoin(branches, eq(branches.id, users.branchId))
    .where(sql`${users.deactivatedAt} IS NULL`)
    .orderBy(asc(users.name));
  const today = todayIst();
  const n = (cond: SQL) => sql<number>`count(*) FILTER (WHERE ${cond})::int`;
  const visitStats = await db
    .select({
      id: caseVisits.assigneeId,
      planned: n(sql`${caseVisits.status} <> 'cancelled'`),
      done: n(sql`${caseVisits.status} = 'completed'`),
      failed: n(sql`${caseVisits.status} = 'unsuccessful'`),
      missed: n(sql`${caseVisits.status} = 'scheduled' AND ${caseVisits.day} < ${today}`),
    })
    .from(caseVisits)
    .innerJoin(cases, eq(cases.id, caseVisits.caseId))
    .where(
      and(
        workOf(q.me, caseVisits.assigneeId),
        exportable(q),
        caseMatches(q.f, caseVisits.assigneeId),
        between(caseVisits.day, q.from, q.to),
      ),
    )
    .groupBy(caseVisits.assigneeId);
  const followStats = await db
    .select({
      id: caseFollowups.ownerId,
      done: n(
        sql`${caseFollowups.status} = 'done' AND ${istDate(caseFollowups.doneAt)} BETWEEN ${q.from} AND ${q.to}`,
      ),
      late: n(sql`${caseFollowups.status} = 'open' AND ${caseFollowups.day} < ${today}`),
    })
    .from(caseFollowups)
    .innerJoin(cases, eq(cases.id, caseFollowups.caseId))
    .where(and(workOf(q.me, caseFollowups.ownerId), exportable(q), caseMatches(q.f, caseFollowups.ownerId)))
    .groupBy(caseFollowups.ownerId);
  const openCases = await db
    .select({ id: cases.assigneeId, n: sql<number>`count(*)::int` })
    .from(cases)
    .where(
      and(
        visibleCases(q.me),
        exportable(q),
        caseMatches(q.f, cases.assigneeId),
        sql`${cases.closedAt} IS NULL`,
      ),
    )
    .groupBy(cases.assigneeId);
  // Only where their role shows them other people's attendance, and for a length it can be worked out in.
  const withDays = q.me.modules.includes("attendance") && daysBetween(q.from, q.to) <= 92;
  const present = new Map<number, number>();
  if (withDays)
    for (const r of await attendanceRows(q, both(only, await peopleFor(q, "attendance"))))
      if (r.r && r.status !== "leave") present.set(r.p.id, (present.get(r.p.id) ?? 0) + 1);

  return {
    columns: [
      { key: "person", label: "Person" },
      { key: "branch", label: "Branch" },
      ...(withDays ? [{ key: "present", label: "Days present", type: "number" as const }] : []),
      { key: "cases", label: "Open cases", type: "number" },
      { key: "planned", label: "Visits planned", type: "number" },
      { key: "done", label: "Completed", type: "number" },
      { key: "failed", label: "Unsuccessful", type: "number" },
      { key: "missed", label: "Missed", type: "number" },
      { key: "followed", label: "Follow-ups done", type: "number" },
      { key: "late", label: "Follow-ups overdue", type: "number" },
    ],
    rows: everyone
      .filter((p) => within(only, p.id))
      .map((p) => {
        const v = visitStats.find((x) => x.id === p.id);
        const f = followStats.find((x) => x.id === p.id);
        return {
          person: p.name,
          branch: p.branch,
          present: present.get(p.id) ?? 0,
          cases: openCases.find((x) => x.id === p.id)?.n ?? 0,
          planned: v?.planned ?? 0,
          done: v?.done ?? 0,
          failed: v?.failed ?? 0,
          missed: v?.missed ?? 0,
          followed: f?.done ?? 0,
          late: f?.late ?? 0,
        };
      })
      .slice(0, q.limit),
  };
}

const READ: Record<ReportKey, (q: ReportInput) => Promise<ReportResult>> = {
  people,
  visits,
  pending,
  activity,
  payments,
  attendance,
  tasks,
};
export const readReport = (key: ReportKey, q: ReportInput) => READ[key](q);
