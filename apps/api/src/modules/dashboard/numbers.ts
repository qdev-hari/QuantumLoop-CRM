// The single numbers on a dashboard. Each group is read once however many of its numbers are shown, and
// only when at least one is. Everything is limited to what the person's roles let them see.

import { closedStages, stagesOf } from "@crm/shared/records";
import { addDays, istToDate, monthStartIst, todayIst } from "@crm/shared/time";
import { and, eq, isNull, notInArray, type SQL, sql } from "drizzle-orm";
import { db } from "../../db/client";
import {
  callLogs,
  caseFollowups,
  casePayments,
  cases,
  caseVisits,
  invoices,
  leads,
  projects,
  renewalServices,
  workTaskAssignees,
  workTasks,
} from "../../db/schema";
import type { CurrentUser } from "../../lib/context";
import { allowedFor, both, type Ids, seenIn } from "../../lib/scope";
import { countInt, istDate } from "../../lib/sqlx";
import { pendingCount } from "../attendance/requests";
import { teamToday } from "../attendance/service";
import { casesIn, notAssigned, visibleCases, workOf } from "../cases/policy";
import { caseConfig, leadConfig } from "../customize/service";
import { visibleLeads } from "../leads/policy";
import { visibleProjects } from "../projects/policy";
import { caseMatches, type Filters } from "../reports/filters";
import { openTasks } from "../tasks/rules";

export type Figure = {
  value: number;
  format?: "money" | "percent";
  /** "bad": worth acting on when it is not zero. */
  tone?: "bad" | "good";
  hint?: string;
  /** More to add to the card's link, worked out with the number. */
  search?: Record<string, string>;
};
type Figures = Record<string, Figure>;
type Context = { me: CurrentUser; day: string; f: Filters };

const when = (cond: SQL) => sql<number>`count(*) FILTER (WHERE ${cond})::int`;

async function caseFigures({ me, f }: Context): Promise<Figures> {
  const config = await caseConfig();
  const closed = closedStages(config);
  const top = topPriority(config);
  const [r] = await db
    .select({
      open: countInt(),
      unassigned: when(notAssigned()),
      priority: when(sql`${cases.priority} = ${top?.key ?? ""}`),
      amount: sql<number>`coalesce(sum(${cases.amountDue}), 0)::float8`,
    })
    .from(cases)
    .where(
      and(
        visibleCases(me),
        caseMatches(f, cases.assigneeId),
        closed.length ? notInArray(cases.stage, closed) : undefined,
      ),
    );
  return {
    cases_open: { value: r!.open },
    cases_unassigned: { value: r!.unassigned, tone: "bad" },
    cases_priority: {
      value: r!.priority,
      hint: top ? `${top.label} priority, still open` : undefined,
      search: top ? { priority: top.key } : undefined,
    },
    cases_amount: { value: r!.amount, format: "money" },
  };
}
/** The first choice of the priority field, whatever the company calls it. */
export const topPriority = (config: Awaited<ReturnType<typeof caseConfig>>) =>
  config.fields.find((x) => x.key === "priority" && !x.hidden)?.options.find((o) => !o.off);

async function visitFigures({ me, day, f }: Context): Promise<Figures> {
  const on = sql`${caseVisits.day} = ${day}`;
  const ended = sql`${istDate(caseVisits.endedAt)} = ${day}`;
  const [r] = await db
    .select({
      today: when(sql`${caseVisits.status} = 'started' OR (${on} AND ${caseVisits.status} <> 'cancelled')`),
      done: when(sql`${caseVisits.status} = 'completed' AND ${ended}`),
      failed: when(sql`${caseVisits.status} = 'unsuccessful' AND ${ended}`),
      missed: when(sql`${caseVisits.status} = 'scheduled' AND ${caseVisits.day} < ${day}`),
    })
    .from(caseVisits)
    .innerJoin(cases, eq(cases.id, caseVisits.caseId))
    .where(and(workOf(me, caseVisits.assigneeId), caseMatches(f, caseVisits.assigneeId)));
  return {
    visits_today: { value: r!.today },
    visits_done: { value: r!.done, tone: "good" },
    visits_failed: { value: r!.failed },
    visits_missed: { value: r!.missed, tone: "bad" },
  };
}

async function followUpFigures({ me, day, f }: Context): Promise<Figures> {
  const [r] = await db
    .select({
      due: when(sql`${caseFollowups.day} = ${day}`),
      late: when(sql`${caseFollowups.day} < ${day}`),
    })
    .from(caseFollowups)
    .innerJoin(cases, eq(cases.id, caseFollowups.caseId))
    .where(
      and(
        eq(caseFollowups.status, "open"),
        workOf(me, caseFollowups.ownerId),
        caseMatches(f, caseFollowups.ownerId),
      ),
    );
  return {
    case_followups_due: { value: r!.due },
    case_followups_late: { value: r!.late, tone: "bad" },
  };
}

async function paymentFigures({ me, day, f }: Context): Promise<Figures> {
  const month = `${day.slice(0, 7)}-01`;
  const [r] = await db
    .select({
      promises: when(
        sql`${casePayments.kind} = 'promise' AND ${casePayments.status} = 'open' AND ${casePayments.day} <= ${day}`,
      ),
      // Only those this person may verify.
      verify: when(
        sql`${casePayments.status} = 'unverified' AND ${casesIn(me, me.grants.can["cases.close"])}`,
      ),
      verified: sql<number>`coalesce(sum(${casePayments.amount}) FILTER (WHERE ${casePayments.status} = 'verified' AND ${casePayments.day} BETWEEN ${month} AND ${day}), 0)::float8`,
    })
    .from(casePayments)
    .innerJoin(cases, eq(cases.id, casePayments.caseId))
    .where(and(visibleCases(me), caseMatches(f, cases.assigneeId)));
  return {
    promises_due: { value: r!.promises },
    payments_to_verify: { value: r!.verify, tone: "bad" },
    payments_month: { value: r!.verified, format: "money", tone: "good" },
  };
}

async function leadFigures({ me }: Context): Promise<Figures> {
  const config = await leadConfig();
  const closed = closedStages(config);
  const won = stagesOf(config, "won");
  const today = todayIst();
  const created = istDate(leads.createdAt);
  const isIn = (keys: string[]) =>
    keys.length
      ? sql`${leads.stage} IN (${sql.join(
          keys.map((k) => sql`${k}`),
          sql`, `,
        )})`
      : sql`false`;
  const [r] = await db
    .select({
      total: countInt(),
      open: when(sql`NOT ${isIn(closed)}`),
      won: when(isIn(won)),
      today: when(sql`${created} = ${today}`),
      week: when(sql`${created} >= ${addDays(today, -7)}`),
      due: when(sql`${leads.followUpDate} = ${today}`),
      late: when(sql`${leads.followUpDate} < ${today} AND NOT ${isIn(closed)}`),
    })
    .from(leads)
    .where(visibleLeads(me));
  const { many } = config.names;
  return {
    leads_open: { value: r!.open, hint: `${r!.total.toLocaleString("en-IN")} in total` },
    leads_today: { value: r!.today },
    leads_week: { value: r!.week },
    leads_conversion: {
      value: r!.total ? Math.round((r!.won / r!.total) * 1000) / 10 : 0,
      format: "percent",
      hint: `Won ÷ all ${many.toLowerCase()}`,
    },
    leads_followups_today: { value: r!.due },
    leads_followups_late: { value: r!.late, tone: "bad" },
  };
}

async function callFigures({ me }: Context): Promise<Figures> {
  const [r] = await db
    .select({ n: countInt() })
    .from(callLogs)
    .innerJoin(leads, eq(leads.id, callLogs.leadId))
    .where(and(sql`${istDate(callLogs.createdAt)} = ${todayIst()}`, visibleLeads(me)));
  return { calls_today: { value: r!.n } };
}

async function attendanceFigures({ me, day, f }: Context): Promise<Figures> {
  // The end of a past day, so that someone who never came counts as absent rather than not in yet.
  const at = day === todayIst() ? new Date() : istToDate(day, "23:59:00");
  const { people } = await teamToday(at, both(await seenIn(me, "attendance"), f.people));
  const n = (test: (p: (typeof people)[number]) => unknown) => people.filter(test).length;
  return {
    att_on_duty: { value: n((p) => p.record && !p.record.punchOutAt), tone: "good" },
    att_checked_in: { value: n((p) => p.record), hint: `of ${people.length}` },
    att_checked_out: { value: n((p) => p.record?.punchOutAt) },
    att_not_in: { value: n((p) => p.status === "not_in" || p.status === "absent") },
    att_leave: { value: n((p) => p.status === "on_leave") },
    att_wfh: { value: n((p) => p.record?.mode === "wfh") },
  };
}

async function taskFigures({ me, day, f }: Context): Promise<Figures> {
  const scope = both(await seenIn(me, "tasks"), f.people);
  const open = openTasks;
  const [r] = await db
    .select({
      due: when(sql`${open} AND ${workTasks.dueDate} = ${day}`),
      late: when(sql`${open} AND ${workTasks.dueDate} < ${day}`),
      open: when(open),
      done: when(
        sql`${workTasks.closedAs} = 'won' AND ${istDate(workTasks.completedAt)} BETWEEN ${addDays(day, -6)} AND ${day}`,
      ),
    })
    .from(workTasks)
    .where(assignedWithin(scope));
  return {
    tasks_due: { value: r!.due },
    tasks_overdue: { value: r!.late, tone: "bad" },
    tasks_open: { value: r!.open },
    tasks_done: { value: r!.done, tone: "good" },
  };
}
/** Tasks given to any of these people. Null: to anyone, and to no one. */
export const assignedWithin = (ids: Ids): SQL | undefined =>
  ids === null
    ? undefined
    : sql`EXISTS (SELECT 1 FROM ${workTaskAssignees} WHERE ${workTaskAssignees.taskId} = ${workTasks.id} AND ${workTaskAssignees.userId} IN (${sql.join(
        [...ids, 0].map((n) => sql`${n}`),
        sql`, `,
      )}))`;

async function projectFigures({ me }: Context): Promise<Figures> {
  const [r] = await db
    .select({ active: countInt(), late: when(sql`${projects.targetDate} < ${todayIst()}`) })
    .from(projects)
    .where(and(visibleProjects(me), isNull(projects.closedAs)));
  return { projects_active: { value: r!.active }, projects_late: { value: r!.late, tone: "bad" } };
}

async function invoiceFigures(): Promise<Figures> {
  const [r] = await db
    .select({
      month: sql<number>`coalesce(sum(${invoices.totalAmount}) FILTER (WHERE ${istDate(invoices.createdAt)} >= ${monthStartIst()}), 0)::float8`,
      unpaid: sql<number>`coalesce(sum(greatest(${invoices.totalAmount} - ${invoices.receivedAmount}, 0)), 0)::float8`,
    })
    .from(invoices);
  return {
    invoices_month: { value: r!.month, format: "money" },
    invoices_unpaid: { value: r!.unpaid, format: "money" },
  };
}

async function renewalFigures({ me }: Context): Promise<Figures> {
  const today = todayIst();
  const [r] = await db
    .select({ due: countInt(), late: when(sql`${renewalServices.nextDue} < ${today}`) })
    .from(renewalServices)
    .where(
      and(
        eq(renewalServices.status, "active"),
        sql`${renewalServices.nextDue} <= ${addDays(today, 14)}`,
        me.role === "manager" ? undefined : eq(renewalServices.ownerId, me.id),
      ),
    );
  return { renewals_due: { value: r!.due, hint: r!.late ? `${r!.late} overdue` : undefined, tone: "bad" } };
}

const waitingFigures = async ({ me }: Context): Promise<Figures> => ({
  att_waiting: { value: await pendingCount(await allowedFor(me, "attendance.approve")), tone: "bad" },
});

const GROUPS: Array<[keys: string[], read: (c: Context) => Promise<Figures>]> = [
  [["cases_open", "cases_unassigned", "cases_priority", "cases_amount"], caseFigures],
  [["visits_today", "visits_done", "visits_failed", "visits_missed"], visitFigures],
  [["case_followups_due", "case_followups_late"], followUpFigures],
  [["promises_due", "payments_to_verify", "payments_month"], paymentFigures],
  [
    [
      "leads_open",
      "leads_today",
      "leads_week",
      "leads_conversion",
      "leads_followups_today",
      "leads_followups_late",
    ],
    leadFigures,
  ],
  [["calls_today"], callFigures],
  [
    ["att_on_duty", "att_checked_in", "att_checked_out", "att_not_in", "att_leave", "att_wfh"],
    attendanceFigures,
  ],
  [["att_waiting"], waitingFigures],
  [["tasks_due", "tasks_overdue", "tasks_open", "tasks_done"], taskFigures],
  [["projects_active", "projects_late"], projectFigures],
  [["invoices_month", "invoices_unpaid"], invoiceFigures],
  [["renewals_due"], renewalFigures],
];
/** Every number the catalogue offers has a source here (checked in a test). */
export const NUMBER_KEYS = GROUPS.flatMap(([keys]) => keys);

/** `keys` must already be ones this person may see. */
export async function readFigures(keys: string[], c: Context): Promise<Figures> {
  const wanted = new Set(keys);
  const found = await Promise.all(
    GROUPS.filter(([group]) => group.some((k) => wanted.has(k))).map(([, read]) => read(c)),
  );
  return Object.fromEntries(
    Object.entries(Object.assign({}, ...found) as Figures).filter(([k]) => wanted.has(k)),
  );
}
