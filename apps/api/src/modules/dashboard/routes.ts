// Dashboard (SPEC 4, app.py L1198-1356). Scoped by lead visibility except the manager blocks.
import { closedStages, stagesOf } from "@crm/shared/records";
import { addDays, monthStartIst, todayIst } from "@crm/shared/time";
import { and, asc, desc, eq, ne, notInArray, sql } from "drizzle-orm";
import { db } from "../../db/client";
import { callLogs, companies, fieldVisits, fieldWorkSessions, leads, users } from "../../db/schema";
import { router } from "../../lib/context";
import { countInt, istDate, outer } from "../../lib/sqlx";
import { leadConfig } from "../customize/service";
import { reconcileFieldSessions } from "../field/sessions";
import { visibleLeads } from "../leads/policy";

const pct = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 10 : 0);

export const dashboardRoutes = router().get("/", async (c) => {
  const user = c.get("user");
  const scope = visibleLeads(user);
  const config = await leadConfig();
  const closed = closedStages(config);
  const won = stagesOf(config, "won");
  const highlights = config.stages.filter((x) => x.highlight);
  const today = todayIst();
  const weekAgo = addDays(today, -7);
  const trendStart = addDays(today, -29);
  const created = istDate(leads.createdAt);

  const [stageRows, totals, trendRows, followupsToday, followupsOverdue] = await Promise.all([
    db.select({ stage: leads.stage, n: countInt() }).from(leads).where(scope).groupBy(leads.stage),
    db
      .select({
        total: countInt(),
        today: sql<number>`count(*) FILTER (WHERE ${created} = ${today})::int`,
        week: sql<number>`count(*) FILTER (WHERE ${created} >= ${weekAgo})::int`,
      })
      .from(leads)
      .where(scope),
    db
      .select({ d: sql<string>`${created}::text`, n: countInt() })
      .from(leads)
      .where(and(scope, sql`${created} >= ${trendStart}`))
      .groupBy(created),
    db
      .select({
        id: leads.id,
        name: leads.name,
        stage: leads.stage,
        phone: leads.phone,
        followUpDate: leads.followUpDate,
        companyName: companies.name,
      })
      .from(leads)
      .leftJoin(companies, eq(companies.id, leads.companyId))
      .where(and(scope, eq(leads.followUpDate, today)))
      .orderBy(asc(leads.name)),
    // v2: Won and Lost leads are not "overdue" (SPEC C9)
    db
      .select({
        id: leads.id,
        name: leads.name,
        stage: leads.stage,
        phone: leads.phone,
        followUpDate: leads.followUpDate,
        companyName: companies.name,
      })
      .from(leads)
      .leftJoin(companies, eq(companies.id, leads.companyId))
      .where(and(scope, sql`${leads.followUpDate} < ${today}`, notInArray(leads.stage, closed)))
      .orderBy(asc(leads.followUpDate)),
  ]);

  const stageCounts = Object.fromEntries(config.stages.map((x) => [x.key, 0])) as Record<string, number>;
  for (const r of stageRows) if (r.stage in stageCounts) stageCounts[r.stage] = r.n;
  const t = totals[0]!;
  const trendMap = new Map(trendRows.map((r) => [r.d, r.n]));
  const trend = Array.from({ length: 30 }, (_, i) => {
    const day = addDays(trendStart, i);
    return { day, count: trendMap.get(day) ?? 0 };
  });

  let manager: null | Record<string, unknown> = null;
  if (user.role === "manager") {
    await reconcileFieldSessions();
    const monthStart = monthStartIst();
    const [team, month, visitStats, sessions, outcomes] = await Promise.all([
      db
        .select({
          id: users.id,
          name: users.name,
          callsToday: sql<number>`(SELECT count(*)::int FROM ${callLogs} WHERE ${callLogs.userId} = ${outer(users.id)} AND ${istDate(callLogs.createdAt)} = ${today})`,
          leadsOwned: sql<number>`(SELECT count(*)::int FROM ${leads} WHERE ${leads.ownerId} = ${outer(users.id)})`,
          stages: sql<Record<string, number>>`coalesce((SELECT json_object_agg(x.stage, x.n) FROM (
            SELECT stage, count(*)::int AS n FROM ${leads} WHERE ${leads.ownerId} = ${outer(users.id)} GROUP BY stage) x), '{}'::json)`,
        })
        .from(users)
        .where(eq(users.role, "telecaller"))
        .orderBy(asc(users.name)),
      db
        .select({ stage: leads.stage, n: countInt() })
        .from(leads)
        .where(sql`${created} >= ${monthStart}`)
        .groupBy(leads.stage),
      db
        .select({
          scheduledToday: sql<number>`count(*) FILTER (WHERE ${fieldVisits.scheduledDate} = ${today})::int`,
          completedToday: sql<number>`count(*) FILTER (WHERE ${istDate(fieldVisits.completedAt)} = ${today})::int`,
          reviewPending: sql<number>`count(*) FILTER (WHERE ${fieldVisits.reviewStatus} = 'pending')::int`,
          followupsDue: sql<number>`count(*) FILTER (WHERE ${fieldVisits.followUpDate} <= ${today} AND ${fieldVisits.reviewStatus} = 'accepted')::int`,
        })
        .from(fieldVisits),
      db
        .select({
          id: fieldWorkSessions.id,
          userId: fieldWorkSessions.userId,
          executiveName: users.name,
          startedAt: fieldWorkSessions.startedAt,
          endedAt: fieldWorkSessions.endedAt,
          endSource: fieldWorkSessions.endSource,
          status: fieldWorkSessions.status,
          visitCount: sql<number>`(SELECT count(*)::int FROM ${fieldVisits} WHERE ${fieldVisits.sessionId} = ${outer(fieldWorkSessions.id)})`,
        })
        .from(fieldWorkSessions)
        .leftJoin(users, eq(users.id, fieldWorkSessions.userId))
        .where(eq(fieldWorkSessions.workDate, today))
        .orderBy(desc(fieldWorkSessions.startedAt)),
      db
        .select({ outcome: fieldVisits.outcome, count: countInt() })
        .from(fieldVisits)
        .where(and(ne(fieldVisits.outcome, ""), sql`${istDate(fieldVisits.completedAt)} >= ${monthStart}`))
        .groupBy(fieldVisits.outcome)
        .orderBy(desc(countInt()), asc(fieldVisits.outcome)),
    ]);
    const monthTotal = month.reduce((n, r) => n + r.n, 0);
    const monthIn = (key: string) => month.find((r) => r.stage === key)?.n ?? 0;
    manager = {
      team: team.map(({ stages, ...t }) => ({ ...t, counts: highlights.map((h) => stages[h.key] ?? 0) })),
      month: {
        total: monthTotal,
        shares: highlights.map((h) => ({ label: h.label, pct: pct(monthIn(h.key), monthTotal) })),
      },
      visits: visitStats[0]!,
      sessions,
      outcomes,
    };
  }

  return c.json({
    role: user.role,
    stageCounts,
    total: t.total,
    open: t.total - closed.reduce((n, k) => n + (stageCounts[k] ?? 0), 0),
    addedToday: t.today,
    addedWeek: t.week,
    conversionRate: pct(
      won.reduce((n, k) => n + (stageCounts[k] ?? 0), 0),
      t.total,
    ),
    highlights: highlights.map((h) => h.label),
    trend,
    followupsToday,
    followupsOverdue,
    manager: manager as null | {
      team: Array<{
        id: number;
        name: string;
        callsToday: number;
        leadsOwned: number;
        /** One per highlighted stage, in the same order. */
        counts: number[];
      }>;
      month: { total: number; shares: Array<{ label: string; pct: number }> };
      visits: { scheduledToday: number; completedToday: number; reviewPending: number; followupsDue: number };
      sessions: Array<{
        id: number;
        userId: number | null;
        executiveName: string | null;
        startedAt: string;
        endedAt: string | null;
        endSource: string | null;
        status: string;
        visitCount: number;
      }>;
      outcomes: Array<{ outcome: string | null; count: number }>;
    },
  });
});
