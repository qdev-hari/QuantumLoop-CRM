// The super admin site's API, at admin.<PLATFORM_DOMAIN>/api/platform only (tenancy/middleware.ts).
// It manages companies and shows how many people they have. It cannot read their records; a support visit,
// when a manager there allows one, happens at the company's own address (tenancy/support.ts).
import { MODULE_KEYS, type ModuleKey } from "@crm/shared/access";
import { COMPANY_TEMPLATES, TEMPLATE_KEYS } from "@crm/shared/templates";
import { addDays, istToDate, todayIst } from "@crm/shared/time";
import { and, count, desc, sql as dsql, eq, gte, ilike, isNull, lt, max, or } from "drizzle-orm";
import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import { onError } from "../app";
import { cookieOptions } from "../auth/sessions";
import { db, withOwnConnections } from "../db/client";
import { users } from "../db/schema";
import { AppError, badRequest, conflict, found } from "../lib/errors";
import { adminLimiter, limitBy } from "../lib/rate-limit";
import { closeAllSockets } from "../lib/realtime";
import { smallBodies } from "../lib/small-bodies";
import { storage } from "../lib/storage";
import { idParam, isEmail, optDate, required, str, v } from "../lib/validate";
import { logoKey } from "../modules/customize/routes";
import { runInTenant } from "../tenancy/context";
import { KEEP_DAYS } from "../tenancy/deletion";
import { clientAddress, sameSiteOnly } from "../tenancy/middleware";
import { buildTenant, cleanModules, dbNameFor } from "../tenancy/provision";
import { control, refreshTenants, slugProblem, tenantOrigin, toTenant } from "../tenancy/registry";
import { payments, plans, platformAdmins, platformAudit, platformSessions, tenants } from "../tenancy/schema";
import { issueTicket, openGrant } from "../tenancy/support";
import {
  type Admin,
  audit,
  changePassword,
  confirmNewAuthenticator,
  createAdminSession,
  endAdminSession,
  endOtherSession,
  finishSetup,
  inviteAdmin,
  loadAdmin,
  renameAdmin,
  saveLook,
  sessionsOf,
  signIn,
  startNewAuthenticator,
  startSetup,
} from "./admins";
import { createAnnouncement, endAnnouncement, listAnnouncements, updateAnnouncement } from "./announcements";
import {
  applyPlan,
  type Billing,
  billingOf,
  billingSummary,
  type Plan,
  paymentsOf,
  planList,
  plansById,
  recentPayments,
  settlePayments,
} from "./billing";
import {
  addManager,
  companyFacts,
  exportCompany,
  giveFirstManagerPassword,
  managersOf,
  mayExport,
  moveCompany,
  recordExport,
  resetManagerPassword,
} from "./companies";
import {
  allRequests,
  answerFromSupport,
  openCount,
  requestForSupport,
  setStatus,
  tenantsWithOpen,
} from "./help";

type Env = { Variables: { admin: Admin } };
type Row = typeof tenants.$inferSelect;
const COOKIE = "crm_platform";

const requireAdmin = createMiddleware<Env>(async (c, next) => {
  const admin = await loadAdmin(getCookie(c, COOKIE) ?? "");
  if (!admin) throw new AppError(401, "Sign in to continue.");
  c.set("admin", admin);
  await next();
});

const cookie = (expires?: Date) => ({ ...cookieOptions(expires), sameSite: "Strict" as const });

async function usage(row: Row) {
  if (row.status !== "active" && row.status !== "suspended") return null;
  try {
    // On connections that are given back at once: the list asks this of every company in turn.
    const { people, support } = await runInTenant(toTenant(row), () =>
      withOwnConnections(async () => {
        const [people] = await db
          .select({ active: count(), lastLoginAt: max(users.lastLoginAt) })
          .from(users)
          .where(isNull(users.deactivatedAt));
        return { people, support: await openGrant() };
      }),
    );
    const [size] = await control.execute<{ bytes: string }>(
      dsql`SELECT pg_database_size(${row.dbName}) AS bytes`,
    );
    return {
      activeUsers: people!.active,
      lastLoginAt: people!.lastLoginAt?.toISOString() ?? null,
      bytes: Number(size!.bytes),
      /** A manager there lets support look in until this moment. */
      supportUntil: support?.expiresAt.toISOString() ?? null,
    };
  } catch (err) {
    console.error(`usage of ${row.slug} could not be read`, err);
    return null;
  }
}

const view = (t: Row, plan: Plan | null = null) => ({
  id: t.id,
  name: t.name,
  slug: t.slug,
  domain: t.domain,
  /** Its own square mark, or else its logo. */
  pictureUrl: t.icon || t.logo ? `/api/platform/tenants/${t.id}/picture/${t.icon ?? t.logo}` : null,
  status: t.status as "creating" | "active" | "suspended" | "failed",
  isPrimary: t.isPrimary,
  url: tenantOrigin(t),
  modules: toTenant(t).planModules,
  maxUsers: t.maxUsers,
  emailDomain: t.emailDomain,
  adminName: t.adminName,
  adminEmail: t.adminEmail,
  notes: t.notes,
  suspendReason: t.suspendReason,
  deleteAfter: t.deleteAfter?.toISOString() ?? null,
  lastError: t.lastError,
  createdAt: t.createdAt.toISOString(),
  billing: billingOf(t, plan) as Billing,
});
const planOf = async (t: Row) =>
  t.planId ? ((await control.select().from(plans).where(eq(plans.id, t.planId)))[0] ?? null) : null;
const viewOf = async (t: Row) => view(t, await planOf(t));

async function tenantById(id: number) {
  return found((await control.select().from(tenants).where(eq(tenants.id, id)))[0], "Company not found.");
}

const moduleList = z
  .array(z.enum(MODULE_KEYS as [ModuleKey, ...ModuleKey[]]), { error: "Choose at least one module." })
  .min(1, "Choose at least one module.")
  .transform(cleanModules);
const maxUsers = z.coerce
  .number({ error: "Enter how many people may use it, or leave it empty for no limit." })
  .int()
  .min(1, "Allow at least one user.")
  .max(100_000)
  .nullable();
const emailDomain = str(100).transform((s, ctx) => {
  const domain = s.toLowerCase().replace(/^@/, "");
  if (domain && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain))
    ctx.addIssue({ code: "custom", message: "Enter a domain such as example.com." });
  return domain || null;
});
const details = {
  name: required("Company name", 80),
  modules: moduleList,
  maxUsers,
  emailDomain,
  notes: str(2000),
};

const planBody = {
  name: required("The plan's name", 60),
  modules: moduleList,
  maxUsers,
  price: z.number().int().min(0, "Enter 0 or more.").max(100_000_000),
  period: z.enum(["month", "year"]),
  trialDays: z.number().int().min(0).max(365),
  notes: str(1000),
};

const announcementBody = {
  title: str(150),
  body: str(2000),
  tone: z.enum(["info", "warning"]),
  startsAt: z.string().max(40).nullable(),
  endsAt: z.string().max(40).nullable(),
  tenantIds: z.array(z.number().int().positive()).max(1000).nullable(),
};

const PAGE = 100;
const auditQuery = {
  q: str(100),
  tenantId: z.coerce.number().int().positive().optional(),
  adminId: z.coerce.number().int().positive().optional(),
  from: optDate,
  to: optDate,
  page: z.coerce.number().int().min(1).max(10_000).default(1),
};
function auditWhere(q: {
  q: string;
  tenantId?: number;
  adminId?: number;
  from: string | null;
  to: string | null;
}) {
  const like = q.q && `%${q.q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
  return and(
    like
      ? or(
          ilike(platformAudit.action, like),
          ilike(platformAudit.tenantName, like),
          ilike(platformAudit.adminName, like),
        )
      : undefined,
    q.tenantId ? eq(platformAudit.tenantId, q.tenantId) : undefined,
    q.adminId ? eq(platformAudit.adminId, q.adminId) : undefined,
    q.from ? gte(platformAudit.createdAt, istToDate(q.from, "00:00")) : undefined,
    q.to ? lt(platformAudit.createdAt, istToDate(addDays(q.to, 1), "00:00")) : undefined,
  );
}

const adminLimit = limitBy<Env>(
  adminLimiter,
  (c) => `admin:${c.get("admin").id}`,
  "You are doing that too fast. Wait a moment and try again.",
);

const signedIn = new Hono<Env>()
  .use(requireAdmin)
  .use(adminLimit)
  .get("/tenants", async (c) => {
    const rows = await control.select().from(tenants).orderBy(desc(tenants.isPrimary), tenants.name);
    const byId = await plansById();
    const open = new Map((await tenantsWithOpen(rows.map((t) => t.id))).map((r) => [r.tenantId, r.n]));
    const list = [];
    for (const t of rows)
      list.push({
        ...view(t, t.planId ? (byId.get(t.planId) ?? null) : null),
        usage: await usage(t),
        openHelp: open.get(t.id) ?? 0,
      });
    c.header("Cache-Control", "no-store");
    return c.json({ tenants: list });
  })

  .post(
    "/tenants",
    v(
      "json",
      z.object({
        ...details,
        template: z.enum(TEMPLATE_KEYS).default("blank"),
        slug: str(30).transform((s) => s.toLowerCase()),
        adminName: required("The first manager's name", 80),
        adminEmail: required("The first manager's email", 200).transform((s) => s.toLowerCase()),
        planId: z.number().int().positive().nullish(),
        firstSignIn: z.enum(["google", "password"]).default("google"),
      }),
    ),
    async (c) => {
      const { planId, firstSignIn, ...body } = c.req.valid("json");
      const plan = planId ? (await control.select().from(plans).where(eq(plans.id, planId)))[0] : undefined;
      if (planId && (!plan || plan.archivedAt)) throw badRequest("Choose a plan from the list.");
      const problem = slugProblem(body.slug);
      if (problem) throw badRequest(problem, { slug: problem });
      if (!isEmail(body.adminEmail))
        throw badRequest("Enter a valid email.", { adminEmail: "Enter a valid email." });
      if (firstSignIn === "google" && body.emailDomain && !body.adminEmail.endsWith(`@${body.emailDomain}`)) {
        const message = `The first manager's email must be on ${body.emailDomain}, or they could not sign in.`;
        throw badRequest(message, { adminEmail: message });
      }
      const [row] = await control
        .insert(tenants)
        .values({
          ...body,
          dbName: dbNameFor(body.slug),
          ...(plan
            ? {
                planId: plan.id,
                modules: cleanModules(plan.modules as ModuleKey[]),
                maxUsers: plan.maxUsers,
                trialEndsAt: plan.trialDays > 0 ? addDays(todayIst(), plan.trialDays) : null,
              }
            : {}),
        })
        .onConflictDoNothing()
        .returning();
      if (!row) throw conflict(`The address "${body.slug}" is already used by another company.`);
      await audit(c.get("admin"), "Company created", row, {
        slug: row.slug,
        modules: row.modules,
        setup: COMPANY_TEMPLATES[body.template].label,
        plan: plan?.name ?? null,
        firstSignIn,
      });
      const done = await buildTenant(row.id);
      const temporaryPassword =
        done.status === "active" && firstSignIn === "password" ? await giveFirstManagerPassword(done) : null;
      c.header("Cache-Control", "no-store");
      return c.json({
        tenant: await viewOf(done),
        temporaryPassword,
        message:
          done.status === "active"
            ? `${done.name} is ready.`
            : `${done.name} is listed, but creating it failed. Open it to see why and try again.`,
      });
    },
  )

  .post("/tenants/:id/retry", v("param", idParam), async (c) => {
    const row = await tenantById(c.req.valid("param").id);
    const stuck = row.status === "creating" && Date.now() - row.updatedAt.getTime() > 2 * 60_000;
    if (row.status !== "failed" && !stuck) throw conflict("This company is not waiting to be finished.");
    // Finishing it would leave an active company with a day to be deleted on: the next pause would
    // remove its database at once, without the week it is owed.
    if (row.deleteAfter) throw conflict("This company is waiting to be deleted. Keep it first.");
    await audit(c.get("admin"), "Company creation retried", row);
    const done = await buildTenant(row.id);
    if (done.status !== "active") throw new AppError(500, `It failed again: ${done.lastError}`);
    return c.json({ tenant: view(done), message: `${done.name} is ready.` });
  })

  .patch("/tenants/:id", v("param", idParam), v("json", z.object(details)), async (c) => {
    const row = await tenantById(c.req.valid("param").id);
    const body = c.req.valid("json");
    // The first company keeps every module and no limit; its sign-in domain is a server setting.
    const set = row.isPrimary ? { name: body.name, notes: body.notes } : body;
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(set)) {
      const old = row[key as keyof Row];
      if (JSON.stringify(old) === JSON.stringify(value)) continue;
      before[key] = old;
      after[key] = value;
    }
    const [saved] = await control
      .update(tenants)
      .set({ ...set, updatedAt: new Date() })
      .where(eq(tenants.id, row.id))
      .returning();
    await refreshTenants();
    if (Object.keys(after).length) await audit(c.get("admin"), "Company changed", saved!, { before, after });
    return c.json({ tenant: await viewOf(saved!), message: `${saved!.name} saved.` });
  })

  .post(
    "/tenants/:id/suspend",
    v("param", idParam),
    v("json", z.object({ reason: required("A reason", 300) })),
    async (c) => {
      const row = await tenantById(c.req.valid("param").id);
      const { reason } = c.req.valid("json");
      if (row.isPrimary) throw badRequest("The company that runs this server cannot be paused.");
      if (row.status !== "active") throw conflict("Only an active company can be paused.");
      const [saved] = await control
        .update(tenants)
        .set({ status: "suspended", suspendedAt: new Date(), suspendReason: reason, updatedAt: new Date() })
        .where(eq(tenants.id, row.id))
        .returning();
      await refreshTenants();
      runInTenant(toTenant(saved!), closeAllSockets);
      await audit(c.get("admin"), "Company paused", row, { reason });
      return c.json({
        tenant: view(saved!),
        message: `${row.name} is paused. Nobody there can use the CRM.`,
      });
    },
  )

  .post("/tenants/:id/resume", v("param", idParam), async (c) => {
    const row = await tenantById(c.req.valid("param").id);
    if (row.status !== "suspended") throw conflict("This company is not paused.");
    if (row.deleteAfter) throw conflict("This company is waiting to be deleted. Keep it first.");
    const [saved] = await control
      .update(tenants)
      .set({ status: "active", suspendedAt: null, suspendReason: null, updatedAt: new Date() })
      .where(eq(tenants.id, row.id))
      .returning();
    await refreshTenants();
    await audit(c.get("admin"), "Company resumed", row);
    return c.json({ tenant: view(saved!), message: `${row.name} is active again.` });
  })

  // Deleting takes a paused company, its name typed out, and a week in which it can still be kept.
  .post(
    "/tenants/:id/delete",
    v("param", idParam),
    v("json", z.object({ name: str(80), reason: required("A reason", 300) })),
    async (c) => {
      const row = await tenantById(c.req.valid("param").id);
      const { name, reason } = c.req.valid("json");
      if (row.isPrimary) throw badRequest("The company that runs this server cannot be deleted.");
      if (row.status !== "suspended" && row.status !== "failed")
        throw conflict("Pause the company first, so nobody there is working when it goes.");
      if (row.deleteAfter) throw conflict("This company is already waiting to be deleted.");
      if (name !== row.name) {
        const message = `Type the company's name exactly: ${row.name}`;
        throw badRequest(message, { name: message });
      }
      const [saved] = await control
        .update(tenants)
        .set({
          deleteAfter: new Date(Date.now() + KEEP_DAYS * 86_400_000),
          deleteReason: reason,
          updatedAt: new Date(),
        })
        .where(eq(tenants.id, row.id))
        .returning();
      await audit(c.get("admin"), "Company marked for deletion", row, { reason });
      return c.json({
        tenant: view(saved!),
        message: `${row.name} will be deleted in ${KEEP_DAYS} days. You can keep it until then.`,
      });
    },
  )
  .post("/tenants/:id/keep", v("param", idParam), async (c) => {
    const row = await tenantById(c.req.valid("param").id);
    if (!row.deleteAfter) throw conflict("This company is not waiting to be deleted.");
    const [saved] = await control
      .update(tenants)
      .set({ deleteAfter: null, deleteReason: null, lastError: null, updatedAt: new Date() })
      .where(eq(tenants.id, row.id))
      .returning();
    await audit(c.get("admin"), "Company kept", row);
    return c.json({ tenant: view(saved!), message: `${row.name} is kept. It is still paused.` });
  })

  // Only while a manager there allows it, and view only (tenancy/support.ts).
  .post(
    "/tenants/:id/support",
    v("param", idParam),
    v("json", z.object({ reason: required("A reason", 300) })),
    async (c) => {
      const row = await tenantById(c.req.valid("param").id);
      const { reason } = c.req.valid("json");
      if (row.status !== "active") throw conflict("This company is not active.");
      const token = await runInTenant(toTenant(row), () => issueTicket(c.get("admin").name, reason));
      await audit(c.get("admin"), "Support visit", row, { reason });
      return c.json({ url: `${tenantOrigin(row)}/api/auth/support?ticket=${token}` });
    },
  )

  // Through this site, so a paused company's shows too. The name changes with every upload.
  .get(
    "/tenants/:id/picture/:file",
    v("param", z.object({ id: z.coerce.number().int().positive(), file: str(100) })),
    async (c) => {
      const { id, file } = c.req.valid("param");
      const row = await tenantById(id);
      const name = found(
        [row.icon, row.logo].find((f) => f && f === file),
        "Picture not found.",
      );
      return runInTenant(toTenant(row), () => {
        if (!storage.exists(logoKey(name))) throw new AppError(404, "Picture not found.");
        return new Response(storage.file(logoKey(name)), {
          headers: {
            "Content-Type": "image/png",
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, max-age=31536000, immutable",
          },
        });
      });
    },
  )

  // ---- one company ----
  .get("/tenants/:id", v("param", idParam), async (c) => {
    const row = await tenantById(c.req.valid("param").id);
    const history = await control
      .select()
      .from(platformAudit)
      .where(eq(platformAudit.tenantId, row.id))
      .orderBy(desc(platformAudit.id))
      .limit(100);
    c.header("Cache-Control", "no-store");
    return c.json({
      tenant: { ...(await viewOf(row)), usage: await usage(row) },
      facts: await companyFacts(row),
      managers: await managersOf(row),
      payments: await paymentsOf(row.id),
      help: await allRequests({ tenantId: row.id }),
      history: history.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
      canExport: mayExport(row),
    });
  })

  .put(
    "/tenants/:id/billing",
    v("param", idParam),
    v(
      "json",
      z.object({
        planId: z.number().int().positive().nullable(),
        price: z.number().int().min(0).max(100_000_000).nullable(),
        trialEndsAt: optDate,
        billingEmail: str(200),
        autoPause: z.boolean(),
        /** Also take the plan's modules and user limit. */
        applyPlan: z.boolean().default(false),
      }),
    ),
    async (c) => {
      const row = await tenantById(c.req.valid("param").id);
      if (row.isPrimary) throw badRequest("The company that runs this server has no plan.");
      const body = c.req.valid("json");
      const plan = body.planId
        ? (await control.select().from(plans).where(eq(plans.id, body.planId)))[0]
        : null;
      if (body.planId && !plan) throw badRequest("Choose a plan from the list.");
      if (body.billingEmail && !isEmail(body.billingEmail))
        throw badRequest("Enter a valid email.", { billingEmail: "Enter a valid email." });
      const set = {
        planId: body.planId,
        price: body.price,
        trialEndsAt: body.trialEndsAt,
        billingEmail: body.billingEmail || null,
        autoPause: body.autoPause,
        billingNotice: null,
        ...(plan && body.applyPlan
          ? { modules: cleanModules(plan.modules as ModuleKey[]), maxUsers: plan.maxUsers }
          : {}),
        updatedAt: new Date(),
      };
      const [saved] = await control.update(tenants).set(set).where(eq(tenants.id, row.id)).returning();
      await refreshTenants();
      await audit(c.get("admin"), "Billing changed", row, {
        plan: plan?.name ?? null,
        price: body.price,
        trialEndsAt: body.trialEndsAt,
        autoPause: body.autoPause,
        appliedPlan: !!(plan && body.applyPlan),
      });
      return c.json({ tenant: view(saved!, plan ?? null), message: "Billing saved." });
    },
  )

  .post(
    "/tenants/:id/payments",
    v("param", idParam),
    v(
      "json",
      z.object({
        amount: z.number().int().min(1, "Enter the amount.").max(100_000_000),
        paidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the day."),
        coversUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the day."),
        method: str(50),
        reference: str(100),
        note: str(500),
      }),
    ),
    async (c) => {
      const row = await tenantById(c.req.valid("param").id);
      if (row.isPrimary) throw badRequest("The company that runs this server has no plan.");
      const body = c.req.valid("json");
      if (body.paidOn > todayIst())
        throw badRequest("A payment can't be in the future.", { paidOn: "Not in the future." });
      if (body.coversUntil < body.paidOn)
        throw badRequest("It must cover time after it was paid.", {
          coversUntil: "After the day it was paid.",
        });
      await control.insert(payments).values({ ...body, tenantId: row.id, recordedBy: c.get("admin").name });
      const { tenant, resumed } = await settlePayments(row.id);
      await audit(c.get("admin"), "Payment recorded", row, {
        amount: body.amount,
        coversUntil: body.coversUntil,
        resumed,
      });
      return c.json({
        tenant: await viewOf(tenant),
        message: resumed ? `Payment saved. ${row.name} is active again.` : "Payment saved.",
      });
    },
  )
  .delete("/payments/:id", v("param", idParam), async (c) => {
    const [gone] = await control
      .delete(payments)
      .where(eq(payments.id, c.req.valid("param").id))
      .returning();
    const payment = found(gone, "That payment was not found.");
    const { tenant } = await settlePayments(payment.tenantId);
    await audit(c.get("admin"), "Payment removed", tenant, {
      amount: payment.amount,
      paidOn: payment.paidOn,
    });
    return c.json({ ok: true, message: "Payment removed." });
  })
  .get("/payments", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ payments: await recentPayments(200) });
  })

  .post(
    "/tenants/:id/managers",
    v("param", idParam),
    v(
      "json",
      z.object({
        name: required("Their name", 80),
        email: required("Their email", 200),
        password: z.boolean(),
      }),
    ),
    async (c) => {
      const row = await tenantById(c.req.valid("param").id);
      const body = c.req.valid("json");
      const made = await addManager(row, body, c.get("admin").name);
      await audit(c.get("admin"), "Manager added", row, { email: body.email, password: body.password });
      c.header("Cache-Control", "no-store");
      return c.json({ ...made, message: `${body.name} is a manager there now.` });
    },
  )
  .post(
    "/tenants/:id/managers/:userId/password",
    v(
      "param",
      z.object({ id: z.coerce.number().int().positive(), userId: z.coerce.number().int().positive() }),
    ),
    v("json", z.object({ reason: required("A reason", 300) })),
    async (c) => {
      const { id, userId } = c.req.valid("param");
      const row = await tenantById(id);
      const done = await resetManagerPassword(row, userId, c.get("admin").name);
      await audit(c.get("admin"), "Manager password reset", row, {
        for: done.name,
        reason: c.req.valid("json").reason,
      });
      c.header("Cache-Control", "no-store");
      return c.json(done);
    },
  )

  .put(
    "/tenants/:id/address",
    v("param", idParam),
    v("json", z.object({ slug: str(30), domain: str(253) })),
    async (c) => {
      const row = await tenantById(c.req.valid("param").id);
      const { row: saved, changed } = await moveCompany(row, c.req.valid("json"));
      if (changed)
        await audit(c.get("admin"), "Address changed", row, {
          before: { slug: row.slug, domain: row.domain },
          after: { slug: saved.slug, domain: saved.domain },
        });
      return c.json({
        tenant: await viewOf(saved),
        message: changed
          ? `${row.name} is now at ${tenantOrigin(saved)}. Everyone there signs in again.`
          : "Nothing changed.",
      });
    },
  )

  .get("/tenants/:id/export", v("param", idParam), async (c) => {
    const row = await tenantById(c.req.valid("param").id);
    if (!mayExport(row))
      throw conflict(
        "A copy can be taken when the company is paused. Its managers can download one themselves under Customise.",
      );
    const copy = await runInTenant(toTenant(row), () => exportCompany());
    // Written down on both sides before any of it is sent.
    await recordExport(row, { id: null, name: `Platform support (${c.get("admin").name})` });
    await audit(c.get("admin"), "Company data downloaded", row, { tables: copy.tables, files: copy.files });
    return new Response(copy.stream, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${row.slug}-${todayIst()}.zip"`,
        "Cache-Control": "no-store",
      },
    });
  })

  // ---- plans ----
  .get("/plans", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ plans: await planList() });
  })
  .post("/plans", v("json", z.object(planBody)), async (c) => {
    const body = c.req.valid("json");
    const [row] = await control.insert(plans).values(body).onConflictDoNothing().returning();
    if (!row)
      throw conflict("A plan with that name already exists.", { name: "Another plan has this name." });
    await audit(c.get("admin"), "Plan created", null, {
      plan: row.name,
      price: row.price,
      period: row.period,
    });
    return c.json({ ok: true, message: `${row.name} saved.` });
  })
  .put(
    "/plans/:id",
    v("param", idParam),
    v("json", z.object({ ...planBody, apply: z.boolean().default(false) })),
    async (c) => {
      const { apply, ...body } = c.req.valid("json");
      let row: Plan | undefined;
      try {
        [row] = await control
          .update(plans)
          .set(body)
          .where(eq(plans.id, c.req.valid("param").id))
          .returning();
      } catch {
        throw conflict("A plan with that name already exists.", { name: "Another plan has this name." });
      }
      const plan = found(row, "That plan was not found.");
      const moved = apply ? await applyPlan(plan) : 0;
      await audit(c.get("admin"), "Plan changed", null, { plan: plan.name, appliedTo: moved });
      return c.json({
        ok: true,
        message: apply
          ? `${plan.name} saved, and ${moved} ${moved === 1 ? "company" : "companies"} updated.`
          : `${plan.name} saved.`,
      });
    },
  )
  .post(
    "/plans/:id/archive",
    v("param", idParam),
    v("json", z.object({ archived: z.boolean() })),
    async (c) => {
      const { archived } = c.req.valid("json");
      const [row] = await control
        .update(plans)
        .set({ archivedAt: archived ? new Date() : null })
        .where(eq(plans.id, c.req.valid("param").id))
        .returning();
      const plan = found(row, "That plan was not found.");
      await audit(c.get("admin"), archived ? "Plan retired" : "Plan brought back", null, { plan: plan.name });
      return c.json({
        ok: true,
        message: archived
          ? `${plan.name} is no longer offered. Companies on it keep it.`
          : `${plan.name} is offered again.`,
      });
    },
  )

  // ---- the overview ----
  .get("/overview", async (c) => {
    const rows = await control.select().from(tenants);
    const byStatus = { active: 0, suspended: 0, creating: 0, failed: 0 } as Record<string, number>;
    for (const t of rows) byStatus[t.status] = (byStatus[t.status] ?? 0) + 1;
    let users = 0;
    let bytes = 0;
    for (const t of rows) {
      const u = await usage(t);
      if (u) {
        users += u.activeUsers;
        bytes += u.bytes;
      }
    }
    const since = new Date(Date.now() - 30 * 86_400_000);
    const recent = await control.select().from(platformAudit).orderBy(desc(platformAudit.id)).limit(10);
    c.header("Cache-Control", "no-store");
    return c.json({
      companies: rows.length,
      byStatus,
      newThisMonth: rows.filter((t) => t.createdAt >= since).length,
      users,
      bytes,
      waitingDeletion: rows.filter((t) => t.deleteAfter).length,
      failed: rows
        .filter((t) => t.status === "failed")
        .map((t) => ({ id: t.id, name: t.name, error: t.lastError })),
      openHelp: await openCount(),
      billing: await billingSummary(),
      recent: recent.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
    });
  })

  // ---- announcements ----
  .get("/announcements", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ announcements: await listAnnouncements() });
  })
  .post("/announcements", v("json", z.object(announcementBody)), async (c) => {
    const made = await createAnnouncement(c.req.valid("json"), c.get("admin").name);
    await audit(c.get("admin"), "Announcement made", null, { title: made.title });
    return c.json({ ok: true, message: "Announcement saved." });
  })
  .put("/announcements/:id", v("param", idParam), v("json", z.object(announcementBody)), async (c) => {
    const saved = await updateAnnouncement(c.req.valid("param").id, c.req.valid("json"));
    await audit(c.get("admin"), "Announcement changed", null, { title: saved.title });
    return c.json({ ok: true, message: "Announcement saved." });
  })
  .post("/announcements/:id/end", v("param", idParam), async (c) => {
    const ended = await endAnnouncement(c.req.valid("param").id);
    await audit(c.get("admin"), "Announcement taken down", null, { title: ended.title });
    return c.json({ ok: true, message: "Taken down." });
  })

  // ---- help requests ----
  .get(
    "/help",
    v(
      "query",
      z.object({
        status: z.enum(["open", "answered", "closed"]).optional(),
        tenantId: z.coerce.number().int().positive().optional(),
      }),
    ),
    async (c) => {
      c.header("Cache-Control", "no-store");
      return c.json({ requests: await allRequests(c.req.valid("query")), open: await openCount() });
    },
  )
  .get("/help/:id", v("param", idParam), async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(await requestForSupport(c.req.valid("param").id));
  })
  .post("/help/:id/reply", v("param", idParam), v("json", z.object({ body: str(5000) })), async (c) => {
    const row = await answerFromSupport(c.get("admin"), c.req.valid("param").id, c.req.valid("json").body);
    await audit(
      c.get("admin"),
      "Help request answered",
      { id: row.tenantId, name: (await tenantById(row.tenantId)).name },
      { subject: row.subject },
    );
    return c.json({ ok: true, message: "Reply sent." });
  })
  .post(
    "/help/:id/status",
    v("param", idParam),
    v("json", z.object({ status: z.enum(["open", "closed"]) })),
    async (c) => {
      const { status } = c.req.valid("json");
      const row = await setStatus(c.req.valid("param").id, status);
      await audit(
        c.get("admin"),
        status === "closed" ? "Help request closed" : "Help request reopened",
        { id: row.tenantId, name: (await tenantById(row.tenantId)).name },
        { subject: row.subject },
      );
      return c.json({ ok: true, message: status === "closed" ? "Closed." : "Opened again." });
    },
  )

  // ---- what super admins did ----
  .get("/audit", v("query", z.object(auditQuery)), async (c) => {
    const q = c.req.valid("query");
    const where = auditWhere(q);
    const [total] = await control.select({ n: count() }).from(platformAudit).where(where);
    const rows = await control
      .select()
      .from(platformAudit)
      .where(where)
      .orderBy(desc(platformAudit.id))
      .limit(PAGE)
      .offset((q.page - 1) * PAGE);
    c.header("Cache-Control", "no-store");
    return c.json({
      entries: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
      total: total!.n,
      pageSize: PAGE,
    });
  })
  .get("/audit/file", v("query", z.object(auditQuery)), async (c) => {
    const rows = await control
      .select()
      .from(platformAudit)
      .where(auditWhere(c.req.valid("query")))
      .orderBy(desc(platformAudit.id))
      .limit(20_000);
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet("Activity");
    sheet.columns = [
      { header: "When (IST)", key: "at", width: 20 },
      { header: "Super admin", key: "who", width: 22 },
      { header: "Action", key: "action", width: 30 },
      { header: "Company", key: "company", width: 26 },
      { header: "Details", key: "details", width: 60 },
    ];
    sheet.getRow(1).font = { bold: true };
    const safe = (s: string) => (/^[=+\-@\t\r]/.test(s) ? `'${s}` : s);
    for (const r of rows)
      sheet.addRow({
        at: r.createdAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }),
        who: safe(r.adminName),
        action: r.action,
        company: safe(r.tenantName ?? ""),
        details: safe(Object.keys(r.details).length ? JSON.stringify(r.details) : ""),
      });
    await audit(c.get("admin"), "Activity downloaded", null, { rows: rows.length });
    return new Response(new Uint8Array(await wb.xlsx.writeBuffer()), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="super-admin-activity-${todayIst()}.xlsx"`,
        "Cache-Control": "no-store",
      },
    });
  })

  // ---- my own account ----
  .get("/account", async (c) => {
    const me = c.get("admin");
    c.header("Cache-Control", "no-store");
    return c.json({ admin: me, sessions: await sessionsOf(me.id, getCookie(c, COOKIE) ?? "") });
  })
  .put(
    "/account/appearance",
    v("json", z.object({ look: z.record(z.string().max(20), z.unknown()).nullable() })),
    async (c) => c.json({ appearance: await saveLook(c.get("admin").id, c.req.valid("json").look) }),
  )
  .put("/account/name", v("json", z.object({ name: str(80) })), async (c) => {
    const name = await renameAdmin(c.get("admin").id, c.req.valid("json").name);
    return c.json({ name, message: "Name saved." });
  })
  .put(
    "/account/password",
    v("json", z.object({ current: z.string().max(500), next: z.string().max(500), code: str(6) })),
    async (c) => {
      const { current, next, code } = c.req.valid("json");
      await changePassword(c.get("admin").id, current, next, code, getCookie(c, COOKIE) ?? "");
      await audit(c.get("admin"), "Changed own password");
      return c.json({ ok: true, message: "Password changed. Your other sessions are signed out." });
    },
  )
  .post(
    "/account/authenticator",
    v("json", z.object({ password: z.string().max(500), code: str(6) })),
    async (c) => {
      const { password, code } = c.req.valid("json");
      return c.json(await startNewAuthenticator(c.get("admin").id, password, code));
    },
  )
  .post(
    "/account/authenticator/confirm",
    v("json", z.object({ proof: z.string().max(1000), code: str(6) })),
    async (c) => {
      const { proof, code } = c.req.valid("json");
      await confirmNewAuthenticator(c.get("admin").id, proof, code);
      await audit(c.get("admin"), "Moved authenticator app");
      return c.json({
        ok: true,
        message: "Your new authenticator app is set up. The old one no longer works.",
      });
    },
  )
  .delete("/account/sessions/:handle", v("param", z.object({ handle: str(16) })), async (c) => {
    await endOtherSession(c.get("admin").id, c.req.valid("param").handle, getCookie(c, COOKIE) ?? "");
    return c.json({ ok: true, message: "Signed out there." });
  })

  .get("/admins", async (c) => {
    const rows = await control.select().from(platformAdmins).orderBy(platformAdmins.name);
    c.header("Cache-Control", "no-store");
    return c.json({
      admins: rows.map((a) => ({
        id: a.id,
        name: a.name,
        email: a.email,
        ready: a.totpConfirmedAt !== null,
        disabled: a.disabledAt !== null,
        lastLoginAt: a.lastLoginAt?.toISOString() ?? null,
      })),
    });
  })
  .post("/admins", v("json", z.object({ name: str(80), email: str(200) })), async (c) => {
    const { name, email } = c.req.valid("json");
    const invited = await inviteAdmin(email, name);
    await audit(c.get("admin"), "Super admin setup link created", null, { for: invited.email });
    return c.json({ link: invited.link, message: `Send this link to ${invited.name}.` });
  })
  .post(
    "/admins/:id/access",
    v("param", idParam),
    v("json", z.object({ enabled: z.boolean() })),
    async (c) => {
      const { id } = c.req.valid("param");
      const { enabled } = c.req.valid("json");
      if (id === c.get("admin").id) throw badRequest("You can't remove your own access.");
      const [row] = await control
        .update(platformAdmins)
        .set({ disabledAt: enabled ? null : new Date(), setupTokenHash: null, setupExpiresAt: null })
        .where(eq(platformAdmins.id, id))
        .returning();
      const admin = found(row, "Super admin not found.");
      if (!enabled) await control.delete(platformSessions).where(eq(platformSessions.adminId, id));
      await audit(
        c.get("admin"),
        enabled ? "Super admin access restored" : "Super admin access removed",
        null,
        {
          for: admin.email,
        },
      );
      return c.json({
        ok: true,
        message: enabled ? `${admin.name} has access again.` : `${admin.name} can no longer sign in.`,
      });
    },
  );

export const platformApi = new Hono<Env>()
  .use(sameSiteOnly)
  .use(smallBodies)
  .get("/me", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ admin: await loadAdmin(getCookie(c, COOKIE) ?? "") });
  })
  .post(
    "/login",
    v("json", z.object({ email: str(200), password: z.string().max(500), code: str(6) })),
    async (c) => {
      const { email, password, code } = c.req.valid("json");
      const admin = await signIn(email, password, code, clientAddress(c).slice(0, 100));
      const session = await createAdminSession(admin.id, c.req.header("user-agent"));
      await audit(admin, "Signed in");
      setCookie(c, COOKIE, session.token, cookie(session.expiresAt));
      return c.json({ admin });
    },
  )
  .post("/setup/start", v("json", z.object({ token: str(100) })), async (c) =>
    c.json(await startSetup(c.req.valid("json").token)),
  )
  .post(
    "/setup/finish",
    v("json", z.object({ token: str(100), secret: str(40), password: z.string().max(500), code: str(6) })),
    async (c) => {
      const { token, secret, password, code } = c.req.valid("json");
      const admin = await finishSetup(token, secret, password, code);
      const session = await createAdminSession(admin.id, c.req.header("user-agent"));
      await audit(admin, "Set up password and authenticator app");
      setCookie(c, COOKIE, session.token, cookie(session.expiresAt));
      return c.json({ admin });
    },
  )
  .post("/logout", async (c) => {
    await endAdminSession(getCookie(c, COOKIE) ?? "");
    deleteCookie(c, COOKIE, { path: "/" });
    return c.json({ ok: true });
  })
  .route("/", signedIn);

platformApi.onError(onError);

export type PlatformType = typeof platformApi;
