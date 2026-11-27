// Dashboard (SPEC 4, app.py L1198-1356). Scoped by lead visibility except the manager blocks.
import { STAGES } from "@crm/shared/enums";
import { addDays, monthStartIst, todayIst } from "@crm/shared/time";
import { and, asc, desc, eq, ne, notInArray, sql } from "drizzle-orm";
import { db } from "../../db/client";
import { callLogs, companies, fieldVisits, fieldWorkSessions, leads, users } from "../../db/schema";
import { router } from "../../lib/context";
import { countInt, istDate } from "../../lib/sqlx";
import { reconcileFieldSessions } from "../field/sessions";
import { visibleLeads } from "../leads/policy";

const pct = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 10 : 0);

export const dashboardRoutes = router().get("/", async (c) => {
  const user = c.get("user");
  const scope = visibleLeads(user);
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
      .where(and(scope, sql`${leads.followUpDate} < ${today}`, notInArray(leads.stage, ["Won", "Lost"])))
      .orderBy(asc(leads.followUpDate)),
  ]);

  const stageCounts = Object.fromEntries(STAGES.map((s) => [s, 0])) as Record<string, number>;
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
          callsToday: sql<number>`(SELECT count(*)::int FROM ${callLogs} WHERE ${callLogs.userId} = ${users.id} AND ${istDate(callLogs.createdAt)} = ${today})`,
          leadsOwned: sql<number>`(SELECT count(*)::int FROM ${leads} WHERE ${leads.ownerId} = ${users.id})`,
          interested: sql<number>`(SELECT count(*)::int FROM ${leads} WHERE ${leads.ownerId} = ${users.id} AND ${leads.stage} = 'Interested')`,
          qualified: sql<number>`(SELECT count(*)::int FROM ${leads} WHERE ${leads.ownerId} = ${users.id} AND ${leads.stage} = 'Qualified')`,
          won: sql<number>`(SELECT count(*)::int FROM ${leads} WHERE ${leads.ownerId} = ${users.id} AND ${leads.stage} = 'Won')`,
        })
        .from(users)
        .where(eq(users.role, "telecaller"))
        .orderBy(asc(users.name)),
      db
        .select({
          total: countInt(),
          interested: sql<number>`count(*) FILTER (WHERE ${leads.stage} = 'Interested')::int`,
          qualified: sql<number>`count(*) FILTER (WHERE ${leads.stage} = 'Qualified')::int`,
          won: sql<number>`count(*) FILTER (WHERE ${leads.stage} = 'Won')::int`,
        })
        .from(leads)
        .where(sql`${created} >= ${monthStart}`),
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
          visitCount: sql<number>`(SELECT count(*)::int FROM ${fieldVisits} WHERE ${fieldVisits.sessionId} = ${fieldWorkSessions.id})`,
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
    const m = month[0]!;
    manager = {
      team,
      month: {
        total: m.total,
        interestedPct: pct(m.interested, m.total),
        qualifiedPct: pct(m.qualified, m.total),
        wonPct: pct(m.won, m.total),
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
    open: t.total - (stageCounts.Won ?? 0) - (stageCounts.Lost ?? 0),
    addedToday: t.today,
    addedWeek: t.week,
    conversionRate: pct(stageCounts.Won ?? 0, t.total),
    trend,
    followupsToday,
    followupsOverdue,
    manager: manager as null | {
      team: Array<{
        id: number;
        name: string;
        callsToday: number;
        leadsOwned: number;
        interested: number;
        qualified: number;
        won: number;
      }>;
      month: { total: number; interestedPct: number; qualifiedPct: number; wonPct: number };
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
