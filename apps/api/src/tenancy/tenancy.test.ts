// Two real companies, each with its own database, built through the super admin API. Their user and
// record ids are the same on purpose: any state or query that forgot the company would mix them up.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ROLE_TEMPLATES } from "@crm/shared/access";
import { COMPANY_TEMPLATES } from "@crm/shared/templates";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { createSession, SESSION_COOKIE } from "../auth/sessions";
import { databaseUrl, db, withOwnConnections } from "../db/client";
import { activityLogs, leads, users } from "../db/schema";
import { env } from "../env";
import { registerJob, runJob } from "../jobs";
import { addSocket, broadcast, closeAllSockets, connectedUserIds, publish } from "../lib/realtime";
import { storage } from "../lib/storage";
import { inviteAdmin } from "../platform/admins";
import { codeAt, stepAt } from "../platform/totp";
import { buildServer } from "../server";
import { currentTenant, perTenant, runInTenant, setTestTenant, type Tenant } from "./context";
import { purgeDeleted } from "./deletion";
import { dbNameFor } from "./provision";
import { allTenants, control, tenantOrigin as origin, refreshTenants, slugProblem } from "./registry";
import { platformAdmins, platformAudit, platformLoginAttempts, tenants } from "./schema";

const server = buildServer();
const ADMIN = "http://admin.localhost:5173";
const PASSWORD = "a-long-test-password";
const companies: Record<string, Tenant> = {};
let primary: Tenant;
let adminCookie = "";

type Opts = { cookie?: string; origin?: string | null; body?: unknown; method?: string };
/** One request the way a browser sends it through the proxy: Host and Origin from the address. */
async function ask(base: string, path: string, o: Opts = {}) {
  const url = new URL(base);
  const headers: Record<string, string> = { host: url.host };
  if (o.origin !== null) headers.origin = o.origin ?? url.origin;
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
const cookieOf = (res: Response) => (res.headers.get("set-cookie") ?? "").split(";")[0]!;

async function dropCompanies() {
  const rows = await control.select().from(tenants).where(eq(tenants.isPrimary, false));
  const admin = postgres(databaseUrl("postgres"), { max: 1, onnotice: () => {} });
  for (const t of rows) {
    if (!t.dbName.startsWith(dbNameFor(""))) throw new Error(`Refusing to drop ${t.dbName}`);
    await admin.unsafe(`DROP DATABASE IF EXISTS "${t.dbName}" WITH (FORCE)`);
  }
  await admin.end();
  await control.delete(tenants).where(eq(tenants.isPrimary, false));
  await control.delete(platformAudit);
  await control.delete(platformAdmins);
  await control.delete(platformLoginAttempts);
  await refreshTenants();
}

const newCompany = (slug: string, extra: Record<string, unknown> = {}) => ({
  name: slug[0]!.toUpperCase() + slug.slice(1),
  slug,
  modules: ["dashboard", "leads", "companies", "tasks", "projects", "chat", "invoices", "invoice_settings"],
  maxUsers: null,
  emailDomain: "",
  notes: "",
  adminName: `${slug} boss`,
  adminEmail: `boss@${slug}.test`,
  ...extra,
});

/** A signed-in cookie for a user of one company. */
async function signInAs(tenant: Tenant, userId = 1) {
  const { token } = await runInTenant(tenant, () => createSession(db, userId));
  return `${SESSION_COOKIE}=${token}`;
}

beforeAll(async () => {
  await dropCompanies();
  primary = (await allTenants()).find((t) => t.isPrimary)!;
  // From here on, anything that reaches for a database outside a company must fail loudly.
  setTestTenant(null);

  const { link } = await inviteAdmin("root@platform.test", "Root");
  const token = link.split("#setup=")[1]!;
  const start = await (await platform("/setup/start", { token })).json();
  const done = await platform("/setup/finish", {
    token,
    secret: start.secret,
    password: PASSWORD,
    code: codeAt(start.secret, stepAt(new Date())),
  });
  expect(done.status).toBe(200);
  adminCookie = cookieOf(done);

  for (const slug of ["acme", "zenith"]) {
    const res = await platform("/tenants", newCompany(slug));
    expect(res.status).toBe(200);
    expect((await res.json()).tenant).toMatchObject({ slug, status: "active", lastError: null });
  }
  for (const t of await allTenants()) companies[t.slug] = t;
}, 60_000);

afterAll(async () => {
  await dropCompanies();
  setTestTenant(primary);
}, 60_000);

describe("addresses", () => {
  test("each address opens its own company", async () => {
    for (const slug of ["acme", "zenith"]) {
      const me = await (await ask(origin(companies[slug]!), "/api/auth/me")).json();
      expect(me.company.name.toLowerCase()).toBe(slug);
      expect(me).toMatchObject({ user: null, setupNeeded: false, recoveryEnabled: false });
    }
  });

  test("an unknown address opens nothing", async () => {
    // "quantumloop" has a full address of its own, so its short one is not used.
    for (const host of ["nobody", "a.acme", "www", "quantumloop"]) {
      const res = await ask(`http://${host}.localhost:5173`, "/api/auth/me");
      expect(res.status).toBe(404);
      expect((await res.json()).error.code).toBe("unknown_company");
    }
  });

  test("the super admin API exists only on the admin address, and company APIs do not", async () => {
    expect((await ask(origin(companies.acme!), "/api/platform/me", { cookie: adminCookie })).status).toBe(
      404,
    );
    expect((await ask(origin(primary), "/api/platform/tenants", { cookie: adminCookie })).status).toBe(404);
    expect((await ask(ADMIN, "/api/auth/me")).status).toBe(404);
    expect((await ask(ADMIN, "/api/leads", { cookie: adminCookie })).status).toBe(404);
  });

  test("the health check needs no company", async () => {
    expect((await ask("http://127.0.0.1:3000", "/api/health", { origin: null })).status).toBe(200);
  });

  test("addresses that would clash or mislead are refused", () => {
    for (const bad of ["admin", "www", "a", "1st", "a--b", "a-", "A b", "x.y", "a_b"])
      expect(slugProblem(bad)).not.toBeNull();
    expect(slugProblem("ratnam-services")).toBeNull();
  });
});

describe("one company cannot reach another", () => {
  test("a session works only in its own company, even with the same user id", async () => {
    const cookie = await signInAs(companies.acme!);
    const own = await (await ask(origin(companies.acme!), "/api/auth/me", { cookie })).json();
    expect(own.user).toMatchObject({ id: 1, email: "boss@acme.test" });
    const other = await (await ask(origin(companies.zenith!), "/api/auth/me", { cookie })).json();
    expect(other.user).toBeNull();
    expect((await ask(origin(companies.zenith!), "/api/leads", { cookie })).status).toBe(401);
    expect((await ask(origin(primary), "/api/leads", { cookie })).status).toBe(401);
  });

  test("records with the same id stay apart", async () => {
    const made: Record<string, number> = {};
    for (const slug of ["acme", "zenith"])
      made[slug] = await runInTenant(companies[slug]!, async () => {
        const [row] = await db
          .insert(leads)
          .values({ name: `Secret of ${slug}`, phone: "9000000000", ownerId: 1 })
          .returning({ id: leads.id });
        return row!.id;
      });
    expect(made.acme).toBe(made.zenith!);
    for (const [slug, other] of [
      ["acme", "zenith"],
      ["zenith", "acme"],
    ] as const) {
      const cookie = await signInAs(companies[slug]!);
      const base = origin(companies[slug]!);
      for (const path of ["/api/leads", `/api/leads/${made[slug]}`, "/api/search?q=Secret"]) {
        const text = await (await ask(base, path, { cookie })).text();
        expect(text).toContain(`Secret of ${slug}`);
        expect(text).not.toContain(`Secret of ${other}`);
      }
    }
  });

  test("requests running at the same time keep their own company", async () => {
    const cookies = { acme: await signInAs(companies.acme!), zenith: await signInAs(companies.zenith!) };
    const asked = Array.from({ length: 40 }, (_, i) => (i % 2 ? "acme" : "zenith") as keyof typeof cookies);
    const got = await Promise.all(
      asked.map(async (slug) =>
        (await ask(origin(companies[slug]!), "/api/auth/me", { cookie: cookies[slug] })).json(),
      ),
    );
    expect(got.map((g) => g.user.email)).toEqual(asked.map((s) => `boss@${s}.test`));
  });

  test("another company's site cannot post here", async () => {
    const form = new FormData();
    form.set("x", "1");
    const post = (from: string) =>
      server.request(`${origin(companies.acme!)}/api/auth/logout`, {
        method: "POST",
        headers: { host: new URL(origin(companies.acme!)).host, origin: from },
        body: form,
      });
    expect((await post(origin(companies.zenith!))).status).toBe(403);
    expect((await post(origin(primary))).status).toBe(403);
    expect((await post(origin(companies.acme!))).status).toBe(200);
  });

  test("files are kept in separate folders", async () => {
    const bytes = (s: string) => new TextEncoder().encode(s);
    for (const slug of ["acme", "zenith"])
      await runInTenant(companies[slug]!, () => storage.put("avatars/1.webp", bytes(slug)));
    expect(await runInTenant(companies.acme!, () => storage.file("avatars/1.webp").text())).toBe("acme");
    expect(await runInTenant(companies.zenith!, () => storage.file("avatars/1.webp").text())).toBe("zenith");
    runInTenant(primary, () => {
      expect(storage.exists("avatars/1.webp")).toBe(false);
      expect(() => storage.exists(`tenants/${companies.acme!.id}/avatars/1.webp`)).toThrow();
    });
    runInTenant(companies.acme!, () => {
      expect(() => storage.exists(`../${companies.zenith!.id}/avatars/1.webp`)).toThrow();
    });
    // Each in its own folder on disk. Other test files leave folders here too, so they are not counted.
    for (const slug of ["acme", "zenith"])
      expect(
        readFileSync(join(env.DATA_DIR, "tenants", String(companies[slug]!.id), "avatars/1.webp"), "utf8"),
      ).toBe(slug);
  });

  test("live updates reach only the same company", () => {
    const got: Record<string, string[]> = { acme: [], zenith: [] };
    const closed: string[] = [];
    for (const slug of ["acme", "zenith"])
      runInTenant(companies[slug]!, () =>
        addSocket(1, { send: (d) => got[slug]!.push(d), close: () => closed.push(slug) }),
      );
    runInTenant(companies.acme!, () => {
      publish(1, { type: "invalidate", keys: ["one"] });
      broadcast({ type: "invalidate", keys: ["all"] });
      expect(connectedUserIds()).toEqual([1]);
    });
    expect(got.acme!.filter((m) => m.includes("invalidate"))).toHaveLength(2);
    expect(got.zenith!.filter((m) => m.includes("invalidate"))).toHaveLength(0);
    runInTenant(companies.acme!, closeAllSockets);
    expect(closed).toEqual(["acme"]);
  });

  test("the company survives timers and callbacks", async () => {
    const box = perTenant(() => ({ n: 0 }));
    const seen = await Promise.all(
      ["acme", "zenith"].map((slug) =>
        runInTenant(companies[slug]!, async () => {
          box().n += 1;
          await new Promise((r) => setTimeout(r, 5));
          return [currentTenant().slug, box().n];
        }),
      ),
    );
    expect(seen).toEqual([
      ["acme", 1],
      ["zenith", 1],
    ]);
  });

  test("outside a company there is no database at all", () => {
    expect(() => db.select()).toThrow("No company in context");
  });
});

describe("background jobs", () => {
  test("run once per active company that has the module, and one failure stops nobody else", async () => {
    const ran: string[] = [];
    registerJob({
      name: "test-leads",
      everyMinutes: 999_999,
      module: "leads",
      run: async () => {
        const { slug } = currentTenant();
        if (slug === "acme") throw new Error("expected in this test");
        const [me] = await db.select({ email: users.email }).from(users).limit(1);
        ran.push(`${slug}:${me?.email}`);
      },
    });
    registerJob({
      name: "test-renewals",
      everyMinutes: 999_999,
      module: "renewals",
      run: async () => ran.push(`renewals:${currentTenant().slug}`),
    });
    await runJob("test-leads");
    expect(ran).toContain("zenith:boss@zenith.test");
    expect(ran.some((r) => r.startsWith("acme"))).toBe(false);
    ran.length = 0;
    await runJob("test-renewals");
    expect(ran).toEqual(["renewals:quantumloop"]);
  });
});

describe("the plan", () => {
  test("a module the company lacks is closed to its managers too", async () => {
    const cookie = await signInAs(companies.acme!);
    const base = origin(companies.acme!);
    const me = await (await ask(base, "/api/auth/me", { cookie })).json();
    expect(me.user.modules).not.toContain("renewals");
    expect((await ask(base, "/api/renewals", { cookie })).status).toBe(403);
    expect((await ask(base, "/api/leads", { cookie })).status).toBe(200);
    const role = { name: "Sneaky", description: "", level: "manager", modules: ["renewals"] };
    expect((await ask(base, "/api/roles", { cookie, body: role })).status).toBe(400);
  });

  test("a new company's invoices do not carry the first company's details", async () => {
    const cookie = await signInAs(companies.acme!);
    const text = await (await ask(origin(companies.acme!), "/api/settings/company", { cookie })).text();
    expect(text).toContain("Acme");
    expect(text.toLowerCase()).not.toContain("quantumloop");
    expect(text).not.toContain("36AABCQ");
    expect(JSON.parse(text).settings.invoicePrefix).toBe("ACM");
  });

  test("the user limit stops new people and reactivation", async () => {
    const t = companies.zenith!;
    const cookie = await signInAs(t);
    const add = (n: number) =>
      ask(origin(t), "/api/users", { cookie, body: { name: `P${n}`, email: `p${n}@zenith.test` } });
    const plan = (maxUsers: number | null) =>
      platform(`/tenants/${t.id}`, { ...newCompany("zenith"), maxUsers }, "PATCH");
    expect((await plan(2)).status).toBe(200);
    expect((await add(1)).status).toBe(200);
    const full = await add(2);
    expect(full.status).toBe(409);
    expect((await full.json()).error.message).toContain("Your plan includes 2 active users");
    expect((await ask(origin(t), "/api/profiles/2/deactivate", { cookie, body: {} })).status).toBe(200);
    expect((await add(3)).status).toBe(200);
    expect((await ask(origin(t), "/api/profiles/2/reactivate", { cookie, body: {} })).status).toBe(409);
    expect((await plan(null)).status).toBe(200);
  });
});

describe("each company's own setup", () => {
  const setupOf = async (t: Tenant, cookie: string) =>
    (await (await ask(origin(t), "/api/customize", { cookie })).json()).lead;

  test("one company's fields and stages do not touch another's", async () => {
    const [acme, zenith] = [companies.acme!, companies.zenith!];
    const cookies = { acme: await signInAs(acme), zenith: await signInAs(zenith) };
    const { version, config } = await setupOf(acme, cookies.acme);
    // A new company starts without the web-agency fields.
    const hidden = (key: string) => config.fields.find((f: { key: string }) => f.key === key).hidden;
    expect([hidden("websiteQuality"), hidden("priority")]).toEqual([true, false]);
    config.names = { one: "Enquiry", many: "Enquiries" };
    config.stages[0].label = "Walked in";
    const res = await ask(origin(acme), "/api/customize/records/lead", {
      cookie: cookies.acme,
      method: "PUT",
      body: { version, config },
    });
    expect(res.status).toBe(200);
    expect((await setupOf(acme, cookies.acme)).config.names.many).toBe("Enquiries");
    const other = await setupOf(zenith, cookies.zenith);
    expect(other).toMatchObject({ version: 0, config: { names: { many: "Leads" } } });
    expect(other.config.stages[0].label).toBe("New");
  });

  test("a manager names the company and switches modules off, within the plan", async () => {
    const t = companies.acme!;
    const cookie = await signInAs(t);
    const save = (name: string, modules: string[]) =>
      ask(origin(t), "/api/customize/company", { cookie, method: "PUT", body: { name, modules } });
    const company = async () => (await (await ask(origin(t), "/api/auth/me", { cookie })).json()).company;
    const on = newCompany("acme").modules as string[];
    // Renewals is not in the plan, so asking for it gives nothing.
    expect((await save("Acme Finance", [...on.filter((m) => m !== "leads"), "renewals"])).status).toBe(200);
    expect(await company()).toMatchObject({ name: "Acme Finance", logo: false, logoUrl: null });
    expect((await company()).modules).not.toContain("renewals");
    expect((await ask(origin(t), "/api/leads", { cookie })).status).toBe(403);
    // Tasks needs Projects.
    expect(
      (
        await save(
          "Acme Finance",
          on.filter((m) => m !== "projects"),
        )
      ).status,
    ).toBe(400);
    // The super admin still sees the whole plan, and the other company is untouched.
    const { tenants: list } = await (await platform("/tenants")).json();
    expect(list.find((x: { slug: string }) => x.slug === "acme").modules).toContain("leads");
    expect((await (await ask(origin(companies.zenith!), "/api/auth/me")).json()).company.name).toBe("Zenith");
    expect((await save("Acme", on)).status).toBe(200);
    expect((await ask(origin(t), "/api/leads", { cookie })).status).toBe(200);
  });

  test.each(["logo", "icon"])("a company's %s is a real picture and belongs to it alone", async (which) => {
    const t = companies.acme!;
    const cookie = await signInAs(t);
    const png = Uint8Array.from(
      atob(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      ),
      (ch) => ch.charCodeAt(0),
    );
    const send = (bytes: Uint8Array<ArrayBuffer>) => {
      const form = new FormData();
      form.set(which, new File([bytes], "picture.png"));
      const base = origin(t);
      return server.request(`${base}/api/customize/${which}`, {
        method: "POST",
        headers: { host: new URL(base).host, origin: base, cookie },
        body: form,
      });
    };
    expect((await send(new TextEncoder().encode("<svg onload=alert(1)>"))).status).toBe(400);
    expect((await send(png)).status).toBe(200);
    const { company } = await (await ask(origin(t), "/api/auth/me")).json();
    const url = company[`${which}Url`];
    expect(company[which === "logo" ? "iconUrl" : "logoUrl"]).toBeNull();
    const picture = await ask(origin(t), url); // no sign-in needed
    expect(picture.headers.get("content-type")).toBe("image/png");
    expect((await ask(origin(companies.zenith!), url)).status).toBe(404);
    expect((await ask(origin(t), "/api/auth/logo/..%2F..%2Favatars%2F1.webp")).status).toBe(404);
    expect((await ask(origin(t), `/api/customize/${which}`, { cookie, method: "DELETE" })).status).toBe(200);
    expect((await ask(origin(t), url)).status).toBe(404);
  });
});

describe("Google sign-in", () => {
  test("the shared callback passes the visit to the company that started it", async () => {
    const back = await ask(origin(primary), "/api/auth/google/callback?code=abc&state=rnd.acme", {
      origin: null,
    });
    expect(back.status).toBe(302);
    expect(back.headers.get("location")).toBe(
      "http://acme.localhost:5173/api/auth/google/callback?code=abc&state=rnd.acme",
    );
    // At its own address it is handled there; without the cookie from the start it goes nowhere.
    const own = await ask(origin(companies.acme!), "/api/auth/google/callback?code=abc&state=rnd.acme", {
      origin: null,
    });
    expect(own.headers.get("location")).toStartWith("/login?error=");
  });

  test("an unlisted company in the state is never redirected to", async () => {
    for (const state of ["rnd.evil", "rnd.evil.com", "rnd", ""]) {
      const res = await ask(origin(primary), `/api/auth/google/callback?code=abc&state=${state}`, {
        origin: null,
      });
      expect(res.headers.get("location")).toStartWith("/login?error=");
    }
  });

  test("the server's own setup and recovery sign-in do not open other companies", async () => {
    const base = origin(companies.acme!);
    const setup = await ask(base, "/api/auth/setup", { body: { name: "X", email: "x@x.test" } });
    expect(setup.status).toBe(404);
    const recovery = await ask(base, "/api/auth/recovery-login", {
      body: { username: "admin", password: "x" },
    });
    expect(recovery.status).toBe(404);
  });
});

describe("super admin", () => {
  test("every page needs a signed-in super admin", async () => {
    for (const path of ["/tenants", "/audit", "/admins"])
      expect((await ask(ADMIN, `/api/platform${path}`)).status).toBe(401);
    expect((await ask(ADMIN, "/api/platform/tenants", { body: newCompany("sneak") })).status).toBe(401);
    // A company manager's cookie means nothing here.
    const cookie = await signInAs(companies.acme!);
    expect((await ask(ADMIN, "/api/platform/tenants", { cookie })).status).toBe(401);
  });

  test("sign-in needs the password and an unused code", async () => {
    const { link } = await inviteAdmin("two@platform.test", "Two");
    const token = link.split("#setup=")[1]!;
    const { secret } = await (await ask(ADMIN, "/api/platform/setup/start", { body: { token } })).json();
    const now = stepAt(new Date());
    const finish = (password: string, code: string) =>
      ask(ADMIN, "/api/platform/setup/finish", { body: { token, secret, password, code } });
    expect((await finish("short", codeAt(secret, now))).status).toBe(400);
    expect((await finish(PASSWORD, "000000")).status).toBe(400);
    expect((await finish(PASSWORD, codeAt(secret, now))).status).toBe(200);
    // The link works once.
    expect((await finish(PASSWORD, codeAt(secret, now))).status).toBe(400);

    const login = (password: string, code: string, email = "two@platform.test") =>
      ask(ADMIN, "/api/platform/login", { body: { email, password, code } });
    expect((await login(PASSWORD, codeAt(secret, now))).status).toBe(400); // code already used
    expect((await login("wrong-password", codeAt(secret, now + 1))).status).toBe(400);
    expect((await login(PASSWORD, "")).status).toBe(400);
    const ok = await login(PASSWORD, codeAt(secret, now + 1));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("set-cookie")).toContain("SameSite=Strict");

    // Removing access ends the open session at once.
    const cookie = cookieOf(ok);
    expect((await ask(ADMIN, "/api/platform/tenants", { cookie })).status).toBe(200);
    const { admins } = await (await platform("/admins")).json();
    const two = admins.find((a: { email: string }) => a.email === "two@platform.test");
    expect((await platform(`/admins/${two.id}/access`, { enabled: false })).status).toBe(200);
    expect((await ask(ADMIN, "/api/platform/tenants", { cookie })).status).toBe(401);
  });

  test("five wrong sign-ins lock that address out", async () => {
    await control.delete(platformLoginAttempts);
    const wrong = () =>
      ask(ADMIN, "/api/platform/login", {
        body: { email: "root@platform.test", password: "nope", code: "123456" },
      });
    for (let i = 0; i < 5; i++) expect((await wrong()).status).toBe(400);
    expect((await wrong()).status).toBe(429);
    await control.delete(platformLoginAttempts);
  });

  test("pausing closes a company and leaves the others alone", async () => {
    const t = companies.acme!;
    const cookie = await signInAs(t);
    const paused = await platform(`/tenants/${t.id}/suspend`, { reason: "Unpaid" });
    expect(paused.status).toBe(200);
    const res = await ask(origin(t), "/api/leads", { cookie });
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("company_suspended");
    expect((await ask(origin(companies.zenith!), "/api/auth/me")).status).toBe(200);
    expect((await platform(`/tenants/${t.id}/resume`, {})).status).toBe(200);
    expect((await ask(origin(t), "/api/leads", { cookie })).status).toBe(200);
    expect((await platform(`/tenants/${primary.id}/suspend`, { reason: "x" })).status).toBe(400);
  });

  test("a company that failed halfway can be finished", async () => {
    const t = companies.zenith!;
    await control.update(tenants).set({ status: "failed", lastError: "boom" }).where(eq(tenants.id, t.id));
    await refreshTenants();
    expect((await ask(origin(t), "/api/auth/me")).status).toBe(404);
    const retried = await platform(`/tenants/${t.id}/retry`, {});
    expect((await retried.json()).tenant).toMatchObject({ status: "active", lastError: null });
    // Nothing was added twice.
    const people = await runInTenant(t, () =>
      db.select().from(users).where(eq(users.email, "boss@zenith.test")),
    );
    expect(people).toHaveLength(1);
  });

  test("a taken address is refused, and what was done is on record", async () => {
    expect((await platform("/tenants", newCompany("acme"))).status).toBe(409);
    expect((await platform("/tenants", newCompany("admin"))).status).toBe(400);
    const { entries } = await (await platform("/audit")).json();
    const actions = entries.map((e: { action: string }) => e.action);
    for (const a of ["Company created", "Company changed", "Company paused", "Company resumed"])
      expect(actions).toContain(a);
  });

  test("the company list shows counts, never records", async () => {
    const text = await (await platform("/tenants")).text();
    expect(text).not.toContain("Secret of");
    const acme = JSON.parse(text).tenants.find((t: { slug: string }) => t.slug === "acme");
    expect(acme.usage.activeUsers).toBe(1);
  });
});

describe("support access", () => {
  const reason = "Their report shows no visits";
  const look = () => platform(`/tenants/${companies.acme!.id}/support`, { reason });

  test("is refused until a manager there allows it, then is view only, and ends on their word", async () => {
    const base = origin(companies.acme!);
    const boss = await signInAs(companies.acme!);
    expect((await look()).status).toBe(409);
    expect((await ask(base, "/api/customize/support", { cookie: boss, body: { hours: 500 } })).status).toBe(
      400,
    );
    expect((await ask(base, "/api/customize/support", { cookie: boss, body: { hours: 1 } })).status).toBe(
      200,
    );
    expect((await platform(`/tenants/${companies.zenith!.id}/support`, { reason })).status).toBe(409);
    expect((await platform(`/tenants/${companies.acme!.id}/support`, { reason: "" })).status).toBe(400);

    const { url } = await (await look()).json();
    const path = url.slice(base.length);
    // The pass is for that company alone, and works once.
    const wrong = await ask(origin(companies.zenith!), path);
    expect(wrong.headers.get("set-cookie") ?? "").not.toContain(SESSION_COOKIE);
    const opened = await ask(base, path);
    expect(opened.headers.get("location")).toBe("/");
    const cookie = cookieOf(opened);
    expect((await ask(base, path)).headers.get("location")).toContain("/login");

    const { user } = await (await ask(base, "/api/auth/me", { cookie })).json();
    expect(user).toMatchObject({ id: 1, support: "Root" });
    expect(user.modules).not.toContain("chat");
    expect((await ask(base, "/api/leads", { cookie })).status).toBe(200);
    expect((await ask(base, "/api/leads", { cookie, body: { name: "x", phone: "9000000001" } })).status).toBe(
      403,
    );
    expect((await ask(base, "/api/customize/support", { cookie, method: "DELETE" })).status).toBe(403);
    for (const closed of [
      "/api/leads/export",
      "/api/leads/template.xlsx",
      "/api/company-export",
      "/api/chat/conversations",
      "/api/live/state",
    ])
      expect([closed, (await ask(base, closed, { cookie })).status]).toEqual([closed, 403]);
    // Refused before anything ran: the company's log does not say its manager took a copy of the data.
    const taken = await runInTenant(companies.acme!, () =>
      db.select().from(activityLogs).where(eq(activityLogs.action, "Data Exported")),
    );
    expect(taken).toEqual([]);

    const said = await (await ask(base, "/api/customize/support", { cookie: boss })).json();
    expect(said.visits[0]).toMatchObject({ who: "Support: Root", why: reason });
    expect((await ask(base, "/api/customize/support", { cookie: boss, method: "DELETE" })).status).toBe(200);
    expect((await ask(base, "/api/leads", { cookie })).status).toBe(401);
    expect((await look()).status).toBe(409);
    const log = await (await platform("/audit")).json();
    expect(JSON.stringify(log)).toContain(reason);
  });

  test("ends by itself when the time is up", async () => {
    const base = origin(companies.acme!);
    await ask(base, "/api/customize/support", {
      cookie: await signInAs(companies.acme!),
      body: { hours: 1 },
    });
    const { url } = await (await look()).json();
    const cookie = cookieOf(await ask(base, url.slice(base.length)));
    expect((await ask(base, "/api/leads", { cookie })).status).toBe(200);
    await runInTenant(companies.acme!, () =>
      db.execute("UPDATE sessions SET expires_at = now() - interval '1 second' WHERE support IS NOT NULL"),
    );
    expect((await ask(base, "/api/leads", { cookie })).status).toBe(401);
  });
});

describe("a ready-made setup", () => {
  test("Field Recovery brings the roles, the rules and the evidence, and can be repeated", async () => {
    const modules = COMPANY_TEMPLATES.field_recovery.modules;
    const res = await platform("/tenants", newCompany("recov", { modules, template: "field_recovery" }));
    const { tenant } = await res.json();
    expect(tenant).toMatchObject({ status: "active", lastError: null });
    const t = (await allTenants()).find((x) => x.slug === "recov")!;
    const { applyTemplate } = await import("./templates");
    await runInTenant(t, () => applyTemplate("field_recovery"));
    const cookie = await signInAs(t);
    const get = async (path: string) => (await ask(origin(t), path, { cookie })).json();
    expect((await get("/api/roles")).roles.map((r: { name: string }) => r.name)).toEqual(
      expect.arrayContaining(ROLE_TEMPLATES.map((r) => r.name)),
    );
    expect((await get("/api/customize/tasks")).strict).toBe(true);
    expect((await get("/api/attendance/settings")).selfieIn).toBe(true);
    expect((await get("/api/cases/options")).rules.photo).toBe(true);
    // A company without it stays as it was.
    const plain = await signInAs(companies.acme!);
    const strict = await ask(origin(companies.acme!), "/api/customize/tasks", { cookie: plain });
    expect((await strict.json()).strict).toBe(false);
  }, 30_000);
});

describe("connections", () => {
  const pidNow = async () => (await db.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`))[0]!.pid;
  /** Which of these connections the database server still has, once it has had a moment to close them. */
  async function stillOpen(pids: number[]) {
    const admin = postgres(databaseUrl("postgres"), { max: 1, onnotice: () => {} });
    try {
      for (let tries = 0; ; tries += 1) {
        const rows = await admin<
          { pid: number }[]
        >`SELECT pid FROM pg_stat_activity WHERE pid = ANY(${pids})`;
        if (!rows.length || tries === 20) return rows.map((r) => r.pid);
        await new Promise((r) => setTimeout(r, 50));
      }
    } finally {
      await admin.end();
    }
  }

  test("a job's turn with a company uses connections of its own and gives them back at once", async () => {
    const used: Record<string, number> = {};
    registerJob({
      name: "test-connections",
      everyMinutes: 999_999,
      run: async () => {
        used[currentTenant().slug] = await pidNow();
      },
    });
    await runJob("test-connections");
    expect(Object.keys(used)).toEqual(expect.arrayContaining(["acme", "zenith"]));
    // Going round every company each minute must not leave a connection open for each of them.
    expect(await stillOpen(Object.values(used))).toEqual([]);
    // A person's request uses the company's ordinary pool, which stays open for a while.
    const ordinary = await runInTenant(companies.acme!, pidNow);
    expect(Object.values(used)).not.toContain(ordinary);
    expect(await stillOpen([ordinary])).toEqual([ordinary]);
  });

  test("work that outlives its turn carries on, on the company's ordinary pool", async () => {
    let late: Promise<number> | undefined;
    const during = await runInTenant(companies.acme!, () =>
      withOwnConnections(async () => {
        late = new Promise((r) => setTimeout(r, 50)).then(pidNow);
        return pidNow();
      }),
    );
    expect(await late).not.toBe(during);
    expect(await stillOpen([during])).toEqual([]);
    // And a turn for one company never serves another's queries.
    const [mine, theirs] = await runInTenant(companies.acme!, () =>
      withOwnConnections(async () => [
        (await db.execute<{ db: string }>(sql`SELECT current_database() AS db`))[0]!.db,
        await runInTenant(
          companies.zenith!,
          async () => (await db.execute<{ db: string }>(sql`SELECT current_database() AS db`))[0]!.db,
        ),
      ]),
    );
    expect([mine, theirs]).toEqual([companies.acme!.dbName, companies.zenith!.dbName]);
  });
});

describe("deleting a company", () => {
  test("takes a pause, its name and a week, can be undone, and leaves the others alone", async () => {
    const made = await (await platform("/tenants", newCompany("gone"))).json();
    const id = made.tenant.id as number;
    const t = (await allTenants()).find((x) => x.slug === "gone")!;
    await runInTenant(t, () => storage.put("branding/x.txt", new Uint8Array([1])));
    const folder = runInTenant(t, () => storage.pathFor("branding/x.txt"));
    const erase = (name: string) => platform(`/tenants/${id}/delete`, { name, reason: "Left us" });

    expect((await erase("Gone")).status).toBe(409); // still active
    await platform(`/tenants/${id}/suspend`, { reason: "Left us" });
    expect((await erase("gone")).status).toBe(400); // not its exact name
    expect((await platform(`/tenants/${primary.id}/delete`, { name: "x", reason: "x" })).status).toBe(400);
    expect((await erase("Gone")).status).toBe(200);
    expect((await platform(`/tenants/${id}/resume`, {})).status).toBe(409);

    const days = (n: number) => new Date(Date.now() + n * 86_400_000);
    expect(await purgeDeleted(days(6))).toBe(0);
    await platform(`/tenants/${id}/keep`, {});
    expect(await purgeDeleted(days(30))).toBe(0);
    expect(existsSync(folder)).toBe(true);

    await erase("Gone");
    expect(await purgeDeleted(days(8))).toBe(1);
    expect(existsSync(folder)).toBe(false);
    const admin = postgres(databaseUrl("postgres"), { max: 1, onnotice: () => {} });
    const left =
      await admin`SELECT datname FROM pg_database WHERE datname IN (${t.dbName}, ${companies.acme!.dbName})`;
    await admin.end();
    expect(left.map((r) => r.datname)).toEqual([companies.acme!.dbName]);
    expect((await allTenants()).some((x) => x.slug === "gone")).toBe(false);
    expect((await ask("http://gone.localhost:5173", "/api/auth/me")).status).toBe(404);
    expect((await ask(origin(companies.acme!), "/api/auth/me")).status).toBe(200);
    expect(JSON.stringify(await (await platform("/audit")).json())).toContain("Company deleted for good");
  }, 60_000);

  test("a company marked for deletion is never made active with the mark still on it", async () => {
    const made = await (await platform("/tenants", newCompany("halfway"))).json();
    const id = made.tenant.id as number;
    const row = async () => (await control.select().from(tenants).where(eq(tenants.id, id)))[0]!;
    // Creating it failed, and someone chose to delete it rather than finish it.
    await control.update(tenants).set({ status: "failed", lastError: "boom" }).where(eq(tenants.id, id));
    await refreshTenants();
    expect(
      (await platform(`/tenants/${id}/delete`, { name: "Halfway", reason: "Never worked" })).status,
    ).toBe(200);
    // Finishing it now would leave a working company that the next pause deletes within the hour.
    expect((await platform(`/tenants/${id}/retry`, {})).status).toBe(409);
    expect((await row()).status).toBe("failed");
    expect((await platform(`/tenants/${id}/keep`, {})).status).toBe(200);
    expect((await (await platform(`/tenants/${id}/retry`, {})).json()).tenant.status).toBe("active");
    expect((await row()).deleteAfter).toBeNull();

    // However a mark came to be older than the pause, the purge takes it off instead of acting on it.
    const longAgo = new Date(Date.now() - 30 * 86_400_000);
    await platform(`/tenants/${id}/suspend`, { reason: "Not paid" });
    await control
      .update(tenants)
      .set({ deleteAfter: longAgo, deleteReason: "Old" })
      .where(eq(tenants.id, id));
    expect(await purgeDeleted()).toBe(0);
    expect(await row()).toMatchObject({ status: "suspended", deleteAfter: null, deleteReason: null });
    const t = (await allTenants()).find((x) => x.slug === "halfway")!;
    const admin = postgres(databaseUrl("postgres"), { max: 1, onnotice: () => {} });
    const left = await admin`SELECT 1 FROM pg_database WHERE datname = ${t.dbName}`;
    await admin.end();
    expect(left).toHaveLength(1);

    // Marked while paused, it goes after its week as before.
    expect((await platform(`/tenants/${id}/delete`, { name: "Halfway", reason: "Left" })).status).toBe(200);
    expect(await purgeDeleted(new Date(Date.now() + 8 * 86_400_000))).toBe(1);
  }, 60_000);
});
