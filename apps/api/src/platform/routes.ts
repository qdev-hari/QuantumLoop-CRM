// The super admin site's API, at admin.<PLATFORM_DOMAIN>/api/platform only (tenancy/middleware.ts).
// It manages companies and shows how many people they have. It cannot read their records; a support visit,
// when a manager there allows one, happens at the company's own address (tenancy/support.ts).
import { MODULE_KEYS, type ModuleKey } from "@crm/shared/access";
import { COMPANY_TEMPLATES, TEMPLATE_KEYS } from "@crm/shared/templates";
import { count, desc, sql as dsql, eq, isNull, max } from "drizzle-orm";
import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import { onError } from "../app";
import { cookieOptions } from "../auth/sessions";
import { db } from "../db/client";
import { users } from "../db/schema";
import { AppError, badRequest, conflict, found } from "../lib/errors";
import { closeAllSockets } from "../lib/realtime";
import { idParam, isEmail, required, str, v } from "../lib/validate";
import { runInTenant } from "../tenancy/context";
import { KEEP_DAYS } from "../tenancy/deletion";
import { clientAddress, sameSiteOnly } from "../tenancy/middleware";
import { buildTenant, cleanModules, dbNameFor } from "../tenancy/provision";
import { control, refreshTenants, slugProblem, tenantOrigin, toTenant } from "../tenancy/registry";
import { platformAdmins, platformAudit, platformSessions, tenants } from "../tenancy/schema";
import { issueTicket, openGrant } from "../tenancy/support";
import {
  type Admin,
  audit,
  createAdminSession,
  endAdminSession,
  finishSetup,
  inviteAdmin,
  loadAdmin,
  signIn,
  startSetup,
} from "./admins";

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
    const [people] = await runInTenant(toTenant(row), () =>
      db
        .select({ active: count(), lastLoginAt: max(users.lastLoginAt) })
        .from(users)
        .where(isNull(users.deactivatedAt)),
    );
    const support = await runInTenant(toTenant(row), () => openGrant());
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

const view = (t: Row) => ({
  id: t.id,
  name: t.name,
  slug: t.slug,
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
});

async function tenantById(id: number) {
  return found((await control.select().from(tenants).where(eq(tenants.id, id)))[0], "Company not found.");
}

const moduleList = z
  .array(z.enum(MODULE_KEYS as [ModuleKey, ...ModuleKey[]]))
  .min(1, "Choose at least one module.")
  .transform(cleanModules);
const maxUsers = z.coerce.number().int().min(1, "Allow at least one user.").max(100_000).nullable();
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

const signedIn = new Hono<Env>()
  .use(requireAdmin)
  .get("/tenants", async (c) => {
    const rows = await control.select().from(tenants).orderBy(desc(tenants.isPrimary), tenants.name);
    const list = [];
    for (const t of rows) list.push({ ...view(t), usage: await usage(t) });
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
      }),
    ),
    async (c) => {
      const body = c.req.valid("json");
      const problem = slugProblem(body.slug);
      if (problem) throw badRequest(problem, { slug: problem });
      if (!isEmail(body.adminEmail))
        throw badRequest("Enter a valid email.", { adminEmail: "Enter a valid email." });
      if (body.emailDomain && !body.adminEmail.endsWith(`@${body.emailDomain}`)) {
        const message = `The first manager's email must be on ${body.emailDomain}, or they could not sign in.`;
        throw badRequest(message, { adminEmail: message });
      }
      const [row] = await control
        .insert(tenants)
        .values({ ...body, dbName: dbNameFor(body.slug) })
        .onConflictDoNothing()
        .returning();
      if (!row) throw conflict(`The address "${body.slug}" is already used by another company.`);
      await audit(c.get("admin"), "Company created", row, {
        slug: row.slug,
        modules: row.modules,
        setup: COMPANY_TEMPLATES[body.template].label,
      });
      const done = await buildTenant(row.id);
      return c.json({
        tenant: view(done),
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
    return c.json({ tenant: view(saved!), message: `${saved!.name} saved.` });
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

  .get("/audit", async (c) => {
    const rows = await control.select().from(platformAudit).orderBy(desc(platformAudit.id)).limit(200);
    c.header("Cache-Control", "no-store");
    return c.json({ entries: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })) });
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
