// The recovery panels of the dashboard: the day's visits, follow-ups, stages, people and trend.
import { closedStages } from "@crm/shared/records";
import { addDays } from "@crm/shared/time";
import { and, asc, desc, eq, notInArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../../db/client";
import { borrowers, caseFollowups, cases, caseVisits, lenders, users } from "../../db/schema";
import type { CurrentUser } from "../../lib/context";
import { countInt, istDate } from "../../lib/sqlx";
import { visibleCases, workOf } from "../cases/policy";
import { caseConfig } from "../customize/service";
import { caseMatches, type Filters } from "../reports/filters";
import { topPriority } from "./numbers";

const person = alias(users, "person");
const LIST = 12;

export async function recoveryPanels(me: CurrentUser, day: string, f: Filters) {
  const config = await caseConfig();
  const closed = closedStages(config);
  const open = closed.length ? notInArray(cases.stage, closed) : undefined;
  const top = topPriority(config);
  const trendStart = addDays(day, -13);
  const visitScope = and(workOf(me, caseVisits.assigneeId), caseMatches(f, caseVisits.assigneeId));
  const followScope = and(workOf(me, caseFollowups.ownerId), caseMatches(f, caseFollowups.ownerId));
  const ended = istDate(caseVisits.endedAt);
  const onDay = sql`(${caseVisits.status} = 'started' OR (${caseVisits.day} = ${day} AND ${caseVisits.status} <> 'cancelled'))`;
  const due = sql`${caseFollowups.status} = 'open' AND ${caseFollowups.day} <= ${day}`;

  const [visits, followUps, stages, team, lateByOwner, trend, priority] = await Promise.all([
    db
      .select({
        id: caseVisits.id,
        status: caseVisits.status,
        timeFrom: caseVisits.timeFrom,
        borrowerName: borrowers.name,
        area: borrowers.area,
        personName: person.name,
      })
      .from(caseVisits)
      .innerJoin(cases, eq(cases.id, caseVisits.caseId))
      .innerJoin(borrowers, eq(borrowers.id, cases.borrowerId))
      .leftJoin(person, eq(person.id, caseVisits.assigneeId))
      .where(and(visitScope, onDay))
      // What is still to do comes first.
      .orderBy(
        sql`CASE ${caseVisits.status} WHEN 'started' THEN 0 WHEN 'scheduled' THEN 1 ELSE 2 END`,
        sql`${caseVisits.timeFrom} NULLS LAST`,
        asc(caseVisits.id),
      )
      .limit(LIST),
    db
      .select({
        id: caseFollowups.id,
        caseId: caseFollowups.caseId,
        day: caseFollowups.day,
        reason: caseFollowups.reason,
        borrowerName: borrowers.name,
        personName: person.name,
      })
      .from(caseFollowups)
      .innerJoin(cases, eq(cases.id, caseFollowups.caseId))
      .innerJoin(borrowers, eq(borrowers.id, cases.borrowerId))
      .leftJoin(person, eq(person.id, caseFollowups.ownerId))
      .where(and(followScope, due))
      .orderBy(asc(caseFollowups.day), asc(caseFollowups.id))
      .limit(LIST),
    db
      .select({ stage: cases.stage, n: countInt() })
      .from(cases)
      .where(and(visibleCases(me), caseMatches(f, cases.assigneeId)))
      .groupBy(cases.stage),
    db
      .select({
        id: caseVisits.assigneeId,
        name: person.name,
        planned: sql<number>`count(*) FILTER (WHERE ${onDay})::int`,
        done: sql<number>`count(*) FILTER (WHERE ${caseVisits.status} = 'completed' AND ${ended} = ${day})::int`,
        failed: sql<number>`count(*) FILTER (WHERE ${caseVisits.status} = 'unsuccessful' AND ${ended} = ${day})::int`,
        missed: sql<number>`count(*) FILTER (WHERE ${caseVisits.status} = 'scheduled' AND ${caseVisits.day} < ${day})::int`,
      })
      .from(caseVisits)
      .innerJoin(cases, eq(cases.id, caseVisits.caseId))
      .innerJoin(person, eq(person.id, caseVisits.assigneeId))
      .where(visitScope)
      .groupBy(caseVisits.assigneeId, person.name),
    db
      .select({ id: caseFollowups.ownerId, name: person.name, n: countInt() })
      .from(caseFollowups)
      .innerJoin(cases, eq(cases.id, caseFollowups.caseId))
      .innerJoin(person, eq(person.id, caseFollowups.ownerId))
      .where(and(followScope, sql`${caseFollowups.status} = 'open' AND ${caseFollowups.day} < ${day}`))
      .groupBy(caseFollowups.ownerId, person.name),
    db
      .select({ day: sql<string>`${ended}::text`, status: caseVisits.status, n: countInt() })
      .from(caseVisits)
      .innerJoin(cases, eq(cases.id, caseVisits.caseId))
      .where(
        and(
          visitScope,
          sql`${caseVisits.status} IN ('completed', 'unsuccessful') AND ${ended} BETWEEN ${trendStart} AND ${day}`,
        ),
      )
      .groupBy(ended, caseVisits.status),
    db
      .select({
        id: cases.id,
        stage: cases.stage,
        borrowerName: borrowers.name,
        lenderName: lenders.name,
        personName: person.name,
      })
      .from(cases)
      .innerJoin(borrowers, eq(borrowers.id, cases.borrowerId))
      .innerJoin(lenders, eq(lenders.id, cases.lenderId))
      .leftJoin(person, eq(person.id, cases.assigneeId))
      .where(
        and(visibleCases(me), caseMatches(f, cases.assigneeId), open, eq(cases.priority, top?.key ?? "")),
      )
      .orderBy(desc(cases.updatedAt))
      .limit(LIST),
  ]);

  const rows = new Map<
    number,
    { id: number; name: string; planned: number; done: number; failed: number; missed: number; late: number }
  >();
  for (const t of team) rows.set(t.id!, { ...t, id: t.id!, late: 0 });
  for (const l of lateByOwner) {
    const row = rows.get(l.id!) ?? {
      id: l.id!,
      name: l.name,
      planned: 0,
      done: 0,
      failed: 0,
      missed: 0,
      late: 0,
    };
    rows.set(l.id!, { ...row, late: l.n });
  }
  const count = (d: string, status: string) => trend.find((t) => t.day === d && t.status === status)?.n ?? 0;
  return {
    visits,
    followUps,
    stages: config.stages.map((s) => ({
      key: s.key,
      label: s.label,
      tone: s.tone,
      n: stages.find((x) => x.stage === s.key)?.n ?? 0,
    })),
    // People with nothing planned, done or late only make the table longer.
    team: [...rows.values()]
      .filter((r) => r.planned + r.done + r.failed + r.missed + r.late > 0)
      .sort((a, b) => a.name.localeCompare(b.name)),
    trend: Array.from({ length: 14 }, (_, i) => {
      const d = addDays(trendStart, i);
      return { day: d, done: count(d, "completed"), failed: count(d, "unsuccessful") };
    }),
    priority,
    priorityLabel: top?.label ?? "High",
  };
}
