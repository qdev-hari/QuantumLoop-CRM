// The super admin site end to end: plans and billing, managers, addresses, copies of data, help requests,
// announcements, the activity record and a super admin's own account. Two real companies, built through it.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { THEMES } from "@crm/shared/appearance";
import { addDays, todayIst } from "@crm/shared/time";
import { sql as dsql, eq } from "drizzle-orm";
import JSZip from "jszip";
import postgres from "postgres";
import { createSession, SESSION_COOKIE } from "../auth/sessions";
import { databaseUrl, db } from "../db/client";
import { notifications, users } from "../db/schema";
import { env } from "../env";
import { storage } from "../lib/storage";
import { logoKey } from "../modules/customize/routes";
import { buildServer } from "../server";
import { runInTenant, setTestTenant, type Tenant } from "../tenancy/context";
import { dbNameFor } from "../tenancy/provision";
import { allTenants, control, tenantOrigin as origin, refreshTenants } from "../tenancy/registry";
import {
  announcements,
  helpRequests,
  payments,
  plans,
  platformAdmins,
  platformAudit,
  platformLoginAttempts,
  tenants,
} from "../tenancy/schema";
import { inviteAdmin } from "./admins";
import { AUTO_PAUSE_REASON, billingTick, GRACE_DAYS } from "./billing";
import { codeAt, stepAt } from "./totp";

const server = buildServer();
const ADMIN = "http://admin.localhost:5173";
const PASSWORD = "a-long-test-password";
const companies: Record<string, Tenant> = {};
let primary: Tenant;
let adminCookie = "";
let secret = "";
const FIXED = "111111";

type Opts = { cookie?: string; body?: unknown; method?: string };
async function ask(base: string, path: string, o: Opts = {}) {
  const url = new URL(base);
  const headers: Record<string, string> = { host: url.host, origin: url.origin };
  if (o.cookie) headers.cookie = o.cookie;
  if (o.body !== undefined) headers["content-type"] = "application/json";
  return server.request(`${url.protocol}//${url.host}${path}`, {
    method: o.method ?? (o.body === undefined ? "GET" : "POST"),
    headers,
    body: o.body === undefined ? undefined : JSON.stringify(o.body),
  });
}
const platform = (path: string, body?: unknown, method?: string) =>
  ask(ADMIN, `/api/platform${path}`, { cookie: adminCookie, body, method });
const json = async (path: string, body?: unknown, method?: string) => {
  const res = await platform(path, body, method);
  const data = await res.json();
  if (res.status !== 200) throw new Error(`${path}: ${res.status} ${JSON.stringify(data)}`);
  return data;
};
const status = async (r: Promise<Response>) => {
  const res = await r;
  if (process.env.SHOW && res.status >= 400) console.log("SHOW", res.status, await res.clone().text());
  return res.status;
};
const cookieOf = (res: Response) => (res.headers.get("set-cookie") ?? "").split(";")[0]!;
/** Codes from the app work once each and only for half a minute, so most tests use the fixed one. */
const nextCode = () => FIXED;

async function dropCompanies() {
  const rows = await control.select().from(tenants).where(eq(tenants.isPrimary, false));
  const admin = postgres(databaseUrl("postgres"), { max: 1, onnotice: () => {} });
  for (const t of rows) {
    if (!t.dbName.startsWith(dbNameFor(""))) throw new Error(`Refusing to drop ${t.dbName}`);
    await admin.unsafe(`DROP DATABASE IF EXISTS "${t.dbName}" WITH (FORCE)`);
  }
  await admin.end();
  await control.delete(tenants).where(eq(tenants.isPrimary, false));
  for (const table of [platformAudit, platformAdmins, platformLoginAttempts, plans, announcements])
    await control.delete(table);
  await refreshTenants();
}

const newCompany = (slug: string, extra: Record<string, unknown> = {}) => ({
  name: slug[0]!.toUpperCase() + slug.slice(1),
  slug,
  modules: ["dashboard", "leads", "companies", "tasks", "projects", "chat"],
  maxUsers: null,
  emailDomain: "",
  notes: "",
  adminName: `${slug} boss`,
  adminEmail: `boss@${slug}.test`,
  ...extra,
});

async function signInAs(tenant: Tenant, userId = 1) {
  const { token } = await runInTenant(tenant, () => createSession(db, userId));
  return `${SESSION_COOKIE}=${token}`;
}
const fresh = async (slug: string) => (await allTenants()).find((t) => t.slug === slug)!;

beforeAll(async () => {
  await dropCompanies();
  primary = (await allTenants()).find((t) => t.isPrimary)!;
  setTestTenant(null);
  const { link } = await inviteAdmin("root@platform.test", "Root");
  const token = link.split("#setup=")[1]!;
  const start = await (await platform("/setup/start", { token })).json();
  secret = start.secret;
  const done = await platform("/setup/finish", {
    token,
    secret,
    password: PASSWORD,
    code: codeAt(secret, stepAt(new Date())),
  });
  env.DEV_ADMIN_CODE = FIXED;
  expect(done.status).toBe(200);
  adminCookie = cookieOf(done);
}, 60_000);

afterAll(async () => {
  env.DEV_ADMIN_CODE = "";
  await dropCompanies();
  setTestTenant(primary);
}, 60_000);

describe("plans and billing", () => {
  test("a plan sets a new company's modules, limit and trial; payments move its paid time", async () => {
    expect(
      await status(
        platform("/plans", {
          name: "Small",
          modules: ["dashboard", "tasks"],
          maxUsers: 5,
          price: 1500,
          period: "month",
          trialDays: 14,
          notes: "",
        }),
      ),
    ).toBe(200);
    expect(
      await status(
        platform("/plans", {
          name: "small",
          modules: ["tasks"],
          maxUsers: null,
          price: 1,
          period: "month",
          trialDays: 0,
          notes: "",
        }),
      ),
    ).toBe(409);
    const [plan] = (await json("/plans")).plans;
    expect(plan).toMatchObject({ name: "Small", companies: 0 });

    const made = await json("/tenants", newCompany("acme", { planId: plan.id }));
    expect(made.tenant).toMatchObject({ status: "active", maxUsers: 5 });
    expect(made.tenant.modules).toEqual(expect.arrayContaining(["dashboard", "tasks"]));
    expect(made.tenant.modules).not.toContain("leads");
    expect(made.tenant.billing).toMatchObject({
      planName: "Small",
      price: 1500,
      state: "trial",
      trialEndsAt: addDays(todayIst(), 14),
      onTrial: true,
    });
    companies.acme = await fresh("acme");

    const id = made.tenant.id;
    const pay = (body: Record<string, unknown>) =>
      platform(`/tenants/${id}/payments`, {
        amount: 1500,
        paidOn: todayIst(),
        coversUntil: addDays(todayIst(), 40),
        method: "UPI",
        reference: "",
        note: "",
        ...body,
      });
    expect(await status(pay({ paidOn: addDays(todayIst(), 1) }))).toBe(400); // in the future
    expect(await status(pay({ coversUntil: addDays(todayIst(), -1) }))).toBe(400);
    expect((await (await pay({})).json()).tenant.billing).toMatchObject({
      state: "paid",
      paidUntil: addDays(todayIst(), 40),
      onTrial: false,
    });
    const detail = await json(`/tenants/${id}`);
    expect(detail.payments).toHaveLength(1);
    await json(`/payments/${detail.payments[0].id}`, undefined, "DELETE");
    expect((await json(`/tenants/${id}`)).tenant.billing).toMatchObject({ state: "trial", paidUntil: null });
  }, 60_000);

  test("managers are reminded once, and a company that asked for it is paused after the grace days", async () => {
    const id = companies.acme!.id;
    const due = addDays(todayIst(), 3);
    await json(
      `/tenants/${id}/billing`,
      {
        planId: null,
        price: 999,
        trialEndsAt: due,
        billingEmail: "",
        autoPause: true,
      },
      "PUT",
    );
    await billingTick();
    await billingTick(); // not twice
    const told = () =>
      runInTenant(companies.acme!, () =>
        db.select().from(notifications).where(eq(notifications.kind, "billing")),
      );
    expect((await told()).map((n) => n.title)).toEqual([expect.stringContaining("Your free trial ends on")]);

    // Ended, but still inside the grace days: one more reminder, no pause.
    await control
      .update(tenants)
      .set({ trialEndsAt: addDays(todayIst(), -2) })
      .where(eq(tenants.id, id));
    await billingTick();
    expect(await told()).toHaveLength(2);
    expect((await fresh("acme")).status).toBe("active");

    await control
      .update(tenants)
      .set({ trialEndsAt: addDays(todayIst(), -GRACE_DAYS - 1) })
      .where(eq(tenants.id, id));
    expect((await billingTick()).paused).toBe(1);
    const [paused] = await control.select().from(tenants).where(eq(tenants.id, id));
    expect(paused).toMatchObject({ status: "suspended", suspendReason: AUTO_PAUSE_REASON });

    // Paying lifts a pause the system made.
    const paid = await json(`/tenants/${id}/payments`, {
      amount: 999,
      paidOn: todayIst(),
      coversUntil: addDays(todayIst(), 30),
      method: "",
      reference: "",
      note: "",
    });
    expect(paid.message).toContain("active again");
    expect((await fresh("acme")).status).toBe("active");
    const overview = await json("/overview");
    expect(overview.billing.monthlyIncome).toBe(999);
    expect(overview.billing.receivedThisMonth).toBeGreaterThanOrEqual(999);
    await control.delete(payments);
  }, 60_000);
});

describe("managers and addresses", () => {
  test("a first manager without Google signs in with a temporary password", async () => {
    const made = await json("/tenants", newCompany("zenith", { firstSignIn: "password" }));
    expect(made.temporaryPassword).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
    companies.zenith = await fresh("zenith");
    const login = (password: string) =>
      ask(origin(companies.zenith!), "/api/auth/password-login", {
        body: { login: "boss@zenith.test", password },
      });
    expect(await status(login("wrong-password"))).toBe(400);
    const ok = await login(made.temporaryPassword);
    expect(ok.status).toBe(200);
    const me = await (await ask(origin(companies.zenith!), "/api/auth/me", { cookie: cookieOf(ok) })).json();
    expect(me.user).toMatchObject({ name: "zenith boss", mustChangePassword: true });
    await runInTenant(companies.zenith!, () => db.update(users).set({ mustChangePassword: false }));
  }, 60_000);

  test("a locked-out manager gets a new password, and another manager can be added", async () => {
    const t = companies.acme!;
    const before = await signInAs(t);
    const { managers } = await json(`/tenants/${t.id}`);
    expect(managers).toEqual([expect.objectContaining({ name: "acme boss", hasPassword: false })]);
    expect(
      await status(platform(`/tenants/${t.id}/managers/${managers[0].id}/password`, { reason: "" })),
    ).toBe(400);
    const reset = await json(`/tenants/${t.id}/managers/${managers[0].id}/password`, {
      reason: "Lost access",
    });
    expect(reset.signInWith).toEqual(["boss@acme.test"]);
    // Whoever was signed in as them is out, and the company sees who did it.
    expect(await status(ask(origin(t), "/api/dashboard/layout", { cookie: before }))).toBe(401);
    const log = await runInTenant(t, () =>
      db.execute<{ user_name: string; action: string }>(
        dsql`SELECT user_name, action FROM activity_logs ORDER BY id DESC LIMIT 1`,
      ),
    );
    expect(log[0]).toMatchObject({ user_name: "Platform support", action: "Password Reset" });

    const added = await json(`/tenants/${t.id}/managers`, {
      name: "New Boss",
      email: "new@acme.test",
      password: true,
    });
    expect(added.temporaryPassword).toBeTruthy();
    expect(
      await status(
        platform(`/tenants/${t.id}/managers`, { name: "Again", email: "NEW@acme.test", password: false }),
      ),
    ).toBe(409);
    const people = await runInTenant(t, () => db.select({ role: users.role }).from(users));
    expect(people.filter((p) => p.role === "manager")).toHaveLength(2);
    // The rest of these tests sign in as the first manager, who has chosen a password by now.
    await runInTenant(t, () => db.update(users).set({ mustChangePassword: false }));
  }, 60_000);

  test("a company's own icon shows here, also while it is paused, and only to super admins", async () => {
    const t = companies.acme!;
    const view = async () => (await json(`/tenants/${t.id}`)).tenant.pictureUrl as string | null;
    expect(await view()).toBeNull();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
    await runInTenant(t, () => storage.put(logoKey("mark.png"), png));
    await control.update(tenants).set({ icon: "mark.png" }).where(eq(tenants.id, t.id));
    const url = (await view())!;
    await json(`/tenants/${t.id}/suspend`, { reason: "Test" });
    const shown = await ask(ADMIN, url, { cookie: adminCookie });
    expect([shown.status, shown.headers.get("content-type")]).toEqual([200, "image/png"]);
    expect(await status(ask(ADMIN, url))).toBe(401);
    expect(await status(ask(ADMIN, url.replace("mark", "other"), { cookie: adminCookie }))).toBe(404);
    await json(`/tenants/${t.id}/resume`, {});
  });

  test("a new address works at once and the old one stops", async () => {
    const t = companies.zenith!;
    expect(await status(platform(`/tenants/${t.id}/address`, { slug: "acme", domain: "" }, "PUT"))).toBe(409);
    expect(await status(platform(`/tenants/${t.id}/address`, { slug: "admin", domain: "" }, "PUT"))).toBe(
      400,
    );
    expect(
      await status(platform(`/tenants/${t.id}/address`, { slug: "zen", domain: "not a domain" }, "PUT")),
    ).toBe(400);
    // An address under the platform's own domain would be answered in place of whoever lives there:
    // another company (acme), or the super admin site.
    for (const domain of ["acme.localhost", "admin.localhost", "localhost", "x.y.localhost"])
      expect(await status(platform(`/tenants/${t.id}/address`, { slug: "zenith", domain }, "PUT"))).toBe(400);
    expect((await (await ask(origin(companies.acme!), "/api/auth/me")).json()).company.name).toBe("Acme");
    // A company's own domain may well start with "admin.": it is still that company's CRM, and the
    // super admin site is not there.
    await json(`/tenants/${t.id}/address`, { slug: "zenith", domain: "admin.zenith.test" }, "PUT");
    const theirs = "http://admin.zenith.test:5173";
    expect((await (await ask(theirs, "/api/auth/me")).json()).company.name).toBe("Zenith");
    expect(await status(ask(theirs, "/api/platform/me"))).toBe(404);
    expect(await status(ask(ADMIN, "/api/platform/me"))).toBe(200);
    await json(`/tenants/${t.id}/address`, { slug: "zenith", domain: "" }, "PUT");

    await json(`/tenants/${t.id}/address`, { slug: "zen", domain: "" }, "PUT");
    expect(await status(ask("http://zenith.localhost:5173", "/api/auth/me"))).toBe(404);
    expect((await (await ask("http://zen.localhost:5173", "/api/auth/me")).json()).company.name).toBe(
      "Zenith",
    );
    await json(`/tenants/${t.id}/address`, { slug: "zenith", domain: "" }, "PUT");
    companies.zenith = await fresh("zenith");
  });
});

describe("a copy of all the data", () => {
  test("support takes one only when the company is paused; managers take their own", async () => {
    const t = companies.acme!;
    expect(await status(platform(`/tenants/${t.id}/export`))).toBe(409);
    const boss = await signInAs(t);
    // Something of every kind a cell can hold, a long text, and a file.
    const long = "x".repeat(40_000);
    await runInTenant(t, async () => {
      await db
        .update(users)
        .set({ territory: `=1+1 <b>&"quoted"\u0001`, bloodGroup: long })
        .where(eq(users.id, 1));
      await storage.put("task_files/plan.txt", new TextEncoder().encode("the plan"));
      await storage.put("field_visit_photos/a.jpg", new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]));
    });
    const own = await ask(origin(t), "/api/company-export", { cookie: boss });
    expect(own.status).toBe(200);
    const zip = await JSZip.loadAsync(await own.arrayBuffer());
    expect(Object.keys(zip.files)).toEqual(
      expect.arrayContaining(["data.xlsx", "README.txt", "files/task_files/plan.txt"]),
    );
    expect(await zip.file("files/task_files/plan.txt")!.async("string")).toBe("the plan");
    expect([...(await zip.file("files/field_visit_photos/a.jpg")!.async("uint8array"))]).toEqual([
      0xff, 0xd8, 0xff, 1, 2, 3,
    ]);
    const sheet = await zip.file("data.xlsx")!.async("string");
    expect(sheet).not.toContain("argon2"); // no password hashes

    // The workbook opens, and holds what the tables hold.
    const ExcelJS = (await import("exceljs")).default;
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await zip.file("data.xlsx")!.async("arraybuffer"));
    const names = book.worksheets.map((w) => w.name);
    expect(names).toEqual(expect.arrayContaining(["users", "roles", "activity_logs"]));
    expect(names).not.toContain("sessions");
    const people = book.getWorksheet("users")!;
    const heading = (people.getRow(1).values as unknown[]).slice(1) as string[];
    expect(heading).toEqual(expect.arrayContaining(["id", "name", "email", "territory"]));
    expect(heading.some((h) => /password|token|secret|hash/i.test(h))).toBe(false);
    const cell = (row: number, column: string) =>
      people.getRow(row).getCell(heading.indexOf(column) + 1).value;
    const first = [2, 3, 4].find((r) => cell(r, "id") === 1)!;
    expect(cell(first, "email")).toBe("boss@acme.test");
    // Text that looks like a formula is kept as text; what XML cannot carry is dropped.
    expect(cell(first, "territory")).toBe(`'=1+1 <b>&"quoted"`);
    expect(String(cell(first, "blood_group"))).toHaveLength(32_767);
    const kinds = book.getWorksheet("roles")!;
    const columns = (kinds.getRow(1).values as unknown[]).slice(1) as string[];
    expect(kinds.getRow(2).getCell(columns.indexOf("is_preset") + 1).value).toBe(true);
    expect(typeof kinds.getRow(2).getCell(columns.indexOf("id") + 1).value).toBe("number");
    await runInTenant(t, () =>
      db.update(users).set({ territory: null, bloodGroup: null }).where(eq(users.id, 1)),
    );

    // Letting support look in is not letting it take a copy: managers are told it can download nothing.
    expect(await status(ask(origin(t), "/api/customize/support", { cookie: boss, body: { hours: 1 } }))).toBe(
      200,
    );
    expect((await json(`/tenants/${t.id}`)).canExport).toBe(false);
    expect(await status(platform(`/tenants/${t.id}/export`))).toBe(409);
    expect(await status(ask(origin(t), "/api/customize/support", { cookie: boss, method: "DELETE" }))).toBe(
      200,
    );

    await json(`/tenants/${t.id}/suspend`, { reason: "Leaving" });
    expect((await json(`/tenants/${t.id}`)).canExport).toBe(true);
    const taken = await platform(`/tenants/${t.id}/export`);
    expect(taken.status).toBe(200);
    expect(taken.headers.get("content-disposition")).toContain("acme-");
    const theirs = await JSZip.loadAsync(await taken.arrayBuffer());
    expect(Object.keys(theirs.files)).toEqual(
      expect.arrayContaining(["data.xlsx", "files/task_files/plan.txt"]),
    );
    await json(`/tenants/${t.id}/resume`, {});
    const log = (await json(`/tenants/${t.id}`)).history.map((h: { action: string }) => h.action);
    expect(log).toContain("Company data downloaded");
  }, 60_000);

  test("a download that is given up stops reading, and the next one still works", async () => {
    const t = companies.acme!;
    const boss = await signInAs(t);
    const started = await ask(origin(t), "/api/company-export", { cookie: boss });
    const reader = started.body!.getReader();
    expect((await reader.read()).done).toBe(false);
    await reader.cancel();
    const again = await ask(origin(t), "/api/company-export", { cookie: boss });
    const zip = await JSZip.loadAsync(await again.arrayBuffer());
    expect(Object.keys(zip.files)).toContain("data.xlsx");
    // Nothing is left holding a connection in the middle of a table.
    await new Promise((r) => setTimeout(r, 200));
    const admin = postgres(databaseUrl("postgres"), { max: 1, onnotice: () => {} });
    const busy = await admin`SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname = ${t.dbName} AND state <> 'idle'`;
    await admin.end();
    expect(busy[0]!.n).toBe(0);
  }, 60_000);

  test("people who are not managers can't take one or ask for help", async () => {
    const t = companies.acme!;
    const id = await runInTenant(t, async () => {
      const [u] = await db
        .insert(users)
        .values({ username: "tele@acme.test", name: "Tele", role: "telecaller", email: "tele@acme.test" })
        .returning({ id: users.id });
      return u!.id;
    });
    const cookie = await signInAs(t, id);
    expect(await status(ask(origin(t), "/api/company-export", { cookie }))).toBe(403);
    expect(await status(ask(origin(t), "/api/help", { cookie }))).toBe(403);
  });
});

describe("help requests", () => {
  test("a manager asks, support answers, and each company sees only its own", async () => {
    const acme = await signInAs(companies.acme!);
    const zenith = await signInAs(companies.zenith!);
    const base = origin(companies.acme!);
    expect(await status(ask(base, "/api/help", { cookie: acme, body: { subject: "", body: "x" } }))).toBe(
      400,
    );
    const made = await (
      await ask(base, "/api/help", {
        cookie: acme,
        body: { subject: "Import fails", body: "Row 3 is refused." },
      })
    ).json();
    const id = made.request.id;
    expect(await status(ask(origin(companies.zenith!), `/api/help/${id}`, { cookie: zenith }))).toBe(404);
    expect((await json("/help?status=open")).requests).toEqual([
      expect.objectContaining({ id, tenantName: "Acme" }),
    ]);

    await json(`/help/${id}/reply`, { body: "Fixed now, try again." });
    const thread = await (await ask(base, `/api/help/${id}`, { cookie: acme })).json();
    expect(thread.request.status).toBe("answered");
    expect(thread.messages.map((m: { fromSupport: boolean }) => m.fromSupport)).toEqual([false, true]);
    const told = await runInTenant(companies.acme!, () =>
      db.select().from(notifications).where(eq(notifications.kind, "help_reply")),
    );
    expect(told[0]!.title).toBe("Support answered: Import fails");

    await ask(base, `/api/help/${id}/reply`, { cookie: acme, body: { body: "Works, thanks." } });
    expect((await json(`/help/${id}`)).request.status).toBe("open");
    await ask(base, `/api/help/${id}/close`, { cookie: acme, body: {} });
    expect((await json("/overview")).openHelp).toBe(0);
    await control.delete(helpRequests);
  }, 30_000);
});

describe("announcements", () => {
  test("shown to the companies chosen, while they run", async () => {
    const seen = async (t: Tenant) =>
      (await (await ask(origin(t), "/api/announcements", { cookie: await signInAs(t) })).json())
        .announcements;
    expect(
      await status(
        platform("/announcements", {
          title: "",
          body: "",
          tone: "info",
          startsAt: null,
          endsAt: null,
          tenantIds: null,
        }),
      ),
    ).toBe(400);
    await json("/announcements", {
      title: "Upgrade tonight",
      body: "10 to 11 pm",
      tone: "warning",
      startsAt: null,
      endsAt: null,
      tenantIds: [companies.acme!.id],
    });
    await json("/announcements", {
      title: "Next week",
      body: "",
      tone: "info",
      startsAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      endsAt: null,
      tenantIds: null,
    });
    expect((await seen(companies.acme!)).map((a: { title: string }) => a.title)).toEqual(["Upgrade tonight"]);
    expect(await seen(companies.zenith!)).toEqual([]);
    const [, first] = (await json("/announcements")).announcements;
    await json(`/announcements/${first.id}/end`, {});
    expect(await seen(companies.acme!)).toEqual([]);
  });
});

describe("the activity record and my own account", () => {
  test("activity can be searched and downloaded", async () => {
    const all = await json("/audit");
    expect(all.total).toBeGreaterThan(5);
    const plan = await json("/audit?q=plan");
    expect(plan.entries.every((e: { action: string }) => /plan/i.test(e.action))).toBe(true);
    const acme = await json(`/audit?tenantId=${companies.acme!.id}`);
    expect(acme.entries.every((e: { tenantName: string }) => e.tenantName === "Acme")).toBe(true);
    const file = await platform("/audit/file?q=plan");
    expect(file.headers.get("content-type")).toContain("spreadsheetml");
  });

  test("a super admin's look is their own, made only of the choices offered", async () => {
    const ocean = THEMES.find((t) => t.id === "ocean")!.look;
    const mine = async () => (await json("/me")).admin.appearance;
    expect(await mine()).toBeNull();
    await json("/account/appearance", { look: { ...ocean, font: "Comic Sans" } }, "PUT");
    expect(await mine()).toEqual({ ...ocean, font: "standard" });
    const company = await (await ask(origin(companies.acme!), "/api/auth/me")).json();
    expect(company.company.look).toBeNull();
    await json("/account/appearance", { look: null }, "PUT");
    expect(await mine()).toBeNull();
  });

  test("a password change needs the old one and a code, and ends the other sessions", async () => {
    const other = cookieOf(
      await platform("/login", { email: "root@platform.test", password: PASSWORD, code: nextCode() }),
    );
    expect((await json("/account")).sessions).toHaveLength(2);
    const change = (body: Record<string, string>) =>
      platform(
        "/account/password",
        { current: PASSWORD, next: "an-even-longer-password", code: nextCode(), ...body },
        "PUT",
      );
    expect(await status(change({ current: "wrong" }))).toBe(400);
    expect(await status(change({ code: "000000" }))).toBe(400);
    expect(await status(change({ next: "short" }))).toBe(400);
    expect(await status(change({}))).toBe(200);
    expect(await status(ask(ADMIN, "/api/platform/account", { cookie: other }))).toBe(401);
    expect((await json("/account")).sessions).toHaveLength(1);
  });

  test("moving to a new phone: the old app's codes stop working", async () => {
    const started = await json("/account/authenticator", {
      password: "an-even-longer-password",
      code: nextCode(),
    });
    const confirm = (body: Record<string, string>) =>
      status(platform("/account/authenticator/confirm", body));
    const now = () => codeAt(started.secret, stepAt(new Date()));
    expect(await confirm({ proof: started.proof, code: "123456" })).toBe(400);
    // Being signed in is not enough: a secret of one's own choosing, with a right code for it, is refused.
    // Only what the password and a code from the present app were given for can be confirmed.
    const mine = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
    expect(await confirm({ secret: mine, code: codeAt(mine, stepAt(new Date())) })).toBe(400);
    expect(await confirm({ proof: mine, code: codeAt(mine, stepAt(new Date())) })).toBe(400);
    expect(await confirm({ proof: `${started.proof.slice(0, -4)}AAAA`, code: now() })).toBe(400);
    const before = await control
      .select()
      .from(platformAdmins)
      .where(eq(platformAdmins.email, "root@platform.test"));
    expect(await confirm({ proof: started.proof, code: now() })).toBe(200);
    const after = await control
      .select()
      .from(platformAdmins)
      .where(eq(platformAdmins.email, "root@platform.test"));
    expect(after[0]!.totpSecret).not.toBe(before[0]!.totpSecret);
    // And it is good for that one move only.
    expect(await confirm({ proof: started.proof, code: now() })).toBe(400);
    const [row] = await control
      .select()
      .from(platformAdmins)
      .where(eq(platformAdmins.email, "root@platform.test"));
    expect(row!.totpConfirmedAt).not.toBeNull();
    env.DEV_ADMIN_CODE = ""; // only real codes from here
    const old = await platform("/login", {
      email: "root@platform.test",
      password: "an-even-longer-password",
      code: codeAt(secret, stepAt(new Date()) + 1),
    });
    expect(old.status).toBe(400);
  });
});

describe("plain messages (recovery fixes, item 39)", () => {
  test("a company without modules or a user limit is told what to fill in", async () => {
    const { modules: _m, maxUsers: _u, ...rest } = newCompany("plainco");
    const res = await platform("/tenants", rest);
    expect(res.status).toBe(400);
    expect((await res.json()).error.fields).toMatchObject({
      modules: "Choose at least one module.",
      maxUsers: "Enter how many people may use it, or leave it empty for no limit.",
    });
  });
});
