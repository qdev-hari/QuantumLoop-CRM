// Dashboards: saved layouts and what fills them. `/sales` is the original dashboard (SPEC 4, app.py
// L1198-1356), scoped by lead visibility except the manager blocks.
import { seesOthers } from "@crm/shared/access";
import { findWidget, MAX_WIDGETS, mayUse } from "@crm/shared/dashboard";
import { closedStages, stagesOf } from "@crm/shared/records";
import { addDays, monthStartIst, todayIst } from "@crm/shared/time";
import { and, asc, desc, eq, ne, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import { managerOnly, requireModule } from "../../auth/middleware";
import { db } from "../../db/client";
import {
  callLogs,
  companies,
  dashboardLayouts,
  fieldVisits,
  fieldWorkSessions,
  leads,
  roles,
  users,
} from "../../db/schema";
import { logActivity } from "../../lib/audit";
import { router } from "../../lib/context";
import { forbidden } from "../../lib/errors";
import { broadcast } from "../../lib/realtime";
import { countInt, istDate, outer } from "../../lib/sqlx";
import { idParam, v } from "../../lib/validate";
import { leadConfig } from "../customize/service";
import { reconcileFieldSessions } from "../field/sessions";
import { visibleLeads } from "../leads/policy";
import { day, filterFields, filterOptions, readFilters } from "../reports/filters";
import { dropLayout, layoutFor, layoutOfRole, roleById, roleViewer, saveLayout } from "./layouts";
import { readFigures } from "./numbers";
import { recoveryPanels } from "./recovery";

const pct = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 10 : 0);

const layoutBody = z.object({
  items: z
    .array(z.object({ key: z.string().max(60), w: z.number().int(), h: z.number().int() }))
    .max(MAX_WIDGETS),
});
const numbersQuery = z.object({ ...filterFields, day, keys: z.string().max(3000).default("") });

const salesData = router().get("/", async (c) => {
  const user = c.get("user");
  if (!user.modules.includes("leads") && !user.modules.includes("field_visits"))
    throw forbidden("Your role does not include sales.");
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

export const dashboardRoutes = router()
  .route("/sales", salesData)
  // ---- layouts ----
  .get("/layout", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(await layoutFor(c.get("user")));
  })
  .put("/layout", v("json", layoutBody), async (c) => {
    const me = c.get("user");
    await saveLayout(me, { userId: me.id }, me, c.req.valid("json").items);
    return c.json({ ...(await layoutFor(me)), message: "Your dashboard is saved." });
  })
  .delete("/layout", async (c) => {
    const me = c.get("user");
    await dropLayout({ userId: me.id });
    return c.json({ ...(await layoutFor(me)), message: "Back to the standard dashboard." });
  })
  .get("/roles", managerOnly, async (c) => {
    const rows = await db
      .select({ id: roles.id, name: roles.name, modules: roles.modules, saved: dashboardLayouts.id })
      .from(roles)
      .leftJoin(dashboardLayouts, eq(dashboardLayouts.roleId, roles.id))
      .orderBy(asc(roles.isPreset), asc(roles.name));
    return c.json({
      roles: rows
        .filter((r) => r.modules.includes("dashboard"))
        .map((r) => ({ id: r.id, name: r.name, arranged: r.saved !== null })),
    });
  })
  .get("/roles/:id", managerOnly, v("param", idParam), async (c) => {
    const role = await roleById(c.req.valid("param").id);
    return c.json({ ...(await layoutOfRole(role)), id: role.id, name: role.name, who: roleViewer(role) });
  })
  .put("/roles/:id", managerOnly, v("param", idParam), v("json", layoutBody), async (c) => {
    const me = c.get("user");
    const role = await roleById(c.req.valid("param").id);
    await saveLayout(me, { roleId: role.id }, roleViewer(role), c.req.valid("json").items);
    await logActivity(db, me, "Role Dashboard Changed", "role", role.id, role.name);
    broadcast({ type: "invalidate", keys: ["dashboard"] });
    return c.json({ ...(await layoutOfRole(role)), message: `The ${role.name} dashboard is saved.` });
  })
  .delete("/roles/:id", managerOnly, v("param", idParam), async (c) => {
    const me = c.get("user");
    const role = await roleById(c.req.valid("param").id);
    await dropLayout({ roleId: role.id });
    await logActivity(db, me, "Role Dashboard Changed", "role", role.id, role.name, "Back to standard");
    broadcast({ type: "invalidate", keys: ["dashboard"] });
    return c.json({
      ...(await layoutOfRole(role)),
      message: `The ${role.name} dashboard is standard again.`,
    });
  })
  // ---- what fills them ----
  .get("/numbers", v("query", numbersQuery), async (c) => {
    const me = c.get("user");
    const { keys, day: on, ...q } = c.req.valid("query");
    // Asking by name gives nothing their roles don't already show them.
    const allowed = keys.split(",").filter((k) => {
      const w = findWidget(k);
      return w?.kind === "number" && mayUse(w, me);
    });
    c.header("Cache-Control", "no-store");
    return c.json({
      figures: await readFigures(allowed, { me, day: on ?? todayIst(), f: await readFilters(q) }),
    });
  })
  .get("/recovery", requireModule("cases"), v("query", z.object({ ...filterFields, day })), async (c) => {
    const me = c.get("user");
    const { day: on, ...q } = c.req.valid("query");
    const data = await recoveryPanels(me, on ?? todayIst(), await readFilters(q));
    c.header("Cache-Control", "no-store");
    return c.json({ ...data, team: seesOthers(me.grants, "cases") ? data.team : [] });
  })
  .get("/filters", async (c) => c.json(await filterOptions(c.get("user"))));
