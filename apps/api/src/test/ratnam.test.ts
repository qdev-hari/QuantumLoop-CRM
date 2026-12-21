// Ratnam Services' own acceptance checklist (section 12 of their specification), in their order and as
// one working day. It runs in a new company with its own database, exactly as they will get it, and
// people sign in with the passwords they are given. Made-up names only.
//
// UAT-04 and UAT-05 describe following people on a map. It was agreed that nobody is followed: a place
// is read when the person taps the button, so those two check that instead.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { ROLE_TEMPLATES } from "@crm/shared/access";
import { addDays, istToDate, todayIst } from "@crm/shared/time";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { createSession, SESSION_COOKIE } from "../auth/sessions";
import { databaseUrl, db } from "../db/client";
import { clock } from "../modules/cases/visits";
import { buildServer } from "../server";
import { runInTenant, setTestTenant, type Tenant } from "../tenancy/context";
import { buildTenant, dbNameFor } from "../tenancy/provision";
import { allTenants, control, refreshTenants, tenantOrigin } from "../tenancy/registry";
import { tenants } from "../tenancy/schema";

const SLUG = "ratnam-uat";
const server = buildServer();
const today = todayIst();
const tomorrow = addDays(today, 1);
const DOOR = { lat: 16.5062, lng: 80.648, accuracy: 12 };
const SELFIE = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
let primary: Tenant;
let ratnam: Tenant;
const cookies: Record<string, string> = {};
const ids: Record<string, number> = {};

async function dropCompany() {
  const admin = postgres(databaseUrl("postgres"), { max: 1, onnotice: () => {} });
  await admin.unsafe(`DROP DATABASE IF EXISTS "${dbNameFor(SLUG)}" WITH (FORCE)`);
  await admin.end();
  await control.delete(tenants).where(eq(tenants.slug, SLUG));
  await refreshTenants();
}

/** One request from someone's browser, at the company's own address. */
async function ask(who: string | null, method: string, path: string, body?: unknown) {
  const url = new URL(tenantOrigin(ratnam));
  const headers: Record<string, string> = { host: url.host, origin: url.origin };
  if (who) headers.cookie = cookies[who]!;
  const form = body instanceof FormData;
  if (body !== undefined && !form) headers["content-type"] = "application/json";
  return server.request(`${url.origin}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : form ? (body as FormData) : JSON.stringify(body),
  });
}
const status = async (...a: Parameters<typeof ask>) => (await ask(...a)).status;
async function ok<T = any>(...a: Parameters<typeof ask>): Promise<T> {
  const res = await ask(...a);
  if (!res.ok) throw new Error(`${a[0]} ${a[1]} ${a[2]} → ${res.status}: ${await res.text()}`);
  return (await res.json()) as T;
}
const problem = async (...a: Parameters<typeof ask>) =>
  (await (await ask(...a)).json()).error.message as string;

beforeAll(async () => {
  primary = (await allTenants()).find((t) => t.isPrimary)!;
  setTestTenant(null);
  await dropCompany();
  const [row] = await control
    .insert(tenants)
    .values({
      slug: SLUG,
      name: "Ratnam Services",
      dbName: dbNameFor(SLUG),
      modules: ["dashboard", "tasks", "projects", "attendance", "cases", "activity_logs"],
      adminName: "Asha Admin",
      adminEmail: "asha@ratnam.example",
      template: "field_recovery",
    })
    .returning();
  expect((await buildTenant(row!.id)).status).toBe("active");
  await refreshTenants();
  ratnam = (await allTenants()).find((t) => t.slug === SLUG)!;
  const { token } = await runInTenant(ratnam, () => createSession(db, 1));
  cookies.Asha = `${SESSION_COOKIE}=${token}`;
  clock.now = () => istToDate(today, "11:00:00");
}, 60_000);

afterAll(async () => {
  clock.now = () => new Date();
  await dropCompany();
  setTestTenant(primary);
}, 60_000);

test("UAT-01: the administrator adds people with a branch, role and manager, and they sign in", async () => {
  // The Field Recovery setup brought the roles.
  const made = (await ok("Asha", "GET", "/api/roles")).roles as Array<{ id: number; name: string }>;
  const roles = Object.fromEntries(made.map((r) => [r.name, r.id]));
  for (const t of ROLE_TEMPLATES) expect(roles[t.name]).toBeGreaterThan(0);
  const branches: Record<string, number> = {};
  for (const name of ["Vijayawada", "Secunderabad"])
    branches[name] = (await ok("Asha", "POST", "/api/branches", { name, region: name, address: "" })).id;

  for (const [name, code, branch, role, boss] of [
    ["Vani", "RS-1", "Vijayawada", "Branch Manager", null],
    ["Farah", "RS-2", "Vijayawada", "Field Executive", "Vani"],
    ["Kiran", "RS-3", "Vijayawada", "Field Executive", "Vani"],
    ["Sana", "RS-4", "Secunderabad", "Branch Manager", null],
  ] as const) {
    const made = await ok("Asha", "POST", "/api/users", {
      name,
      email: "",
      employeeCode: code,
      phone: "",
      branchId: branches[branch],
      reportsTo: boss ? ids[boss] : null,
      roleIds: [roles[role]],
      password: true,
    });
    const list = await ok("Asha", "GET", "/api/users");
    ids[name] = (list.users as Array<{ id: number; name: string }>).find((u) => u.name === name)!.id;
    const login = await ask(null, "POST", "/api/auth/password-login", {
      login: code,
      password: made.temporaryPassword,
    });
    expect([name, login.status]).toEqual([name, 200]);
    cookies[name] = login.headers.get("set-cookie")!.split(";")[0]!;
    // Nothing opens until they have chosen a password of their own.
    expect(await status(name, "GET", "/api/attendance/today")).toBe(403);
    await ok(name, "PUT", "/api/profiles/me/password", {
      current: made.temporaryPassword,
      next: `${name} keeps this one`,
    });
  }
  const { user } = await ok("Farah", "GET", "/api/auth/me");
  expect(user.roleNames).toEqual(["Field Executive"]);
  expect(user.grants.can).toEqual({});
  expect(await status("Farah", "GET", "/api/roles")).toBe(403);
}, 60_000);

let caseId = 0;
let visitId = 0;

test("UAT-02: nobody finds or opens a borrower who is not theirs", async () => {
  const lender = (await ok("Asha", "POST", "/api/cases/lenders", { name: "Sample Bank" })).id;
  const body = {
    lenderId: lender,
    borrowerName: "Sample Borrower",
    reference: "SB-1",
    loanAccount: "30012345678901",
    phone: "9848000001",
    address: "12-3, Benz Circle",
    assigneeId: ids.Farah,
  };
  caseId = (await ok("Vani", "POST", "/api/cases", body)).id;
  for (const who of ["Kiran", "Sana"]) {
    expect(await status(who, "GET", `/api/cases/${caseId}`)).toBe(404);
    expect((await ok(who, "GET", "/api/cases?q=Sample")).items).toEqual([]);
    expect((await ok(who, "GET", "/api/search?q=9848000001")).cases).toEqual([]);
  }
  expect((await ok("Farah", "GET", "/api/search?q=9848000001")).cases).toHaveLength(1);
  expect((await ok("Sana", "GET", "/api/reports/visits")).rows).toEqual([]);
  expect(
    (await ok("Sana", "GET", "/api/reports/filters")).branches.map((b: { name: string }) => b.name),
  ).toEqual(["Secunderabad"]);
});

const punch = (who: string, kind: string, given: Record<string, string> = {}, photo = true) => {
  const form = new FormData();
  form.set("kind", kind);
  if (photo) form.set("photo", new File([SELFIE], "selfie.jpg"));
  for (const [k, v] of Object.entries(given)) form.set(k, v);
  return ask(who, "POST", "/api/attendance/punch", form);
};
const HERE = { lat: String(DOOR.lat), lng: String(DOOR.lng), accuracy: "12" };

test("UAT-03: checking in and out keeps the time, place and selfie, once", async () => {
  await ok("Asha", "PUT", "/api/attendance/settings", {
    workingDays: [0, 1, 2, 3, 4, 5, 6],
    evidence: { selfieIn: true, selfieOut: true, location: true },
  });
  expect((await punch("Farah", "in", HERE)).status).toBe(200);
  expect((await punch("Farah", "in", HERE)).status).toBe(400); // already in
  expect((await punch("Farah", "out", HERE)).status).toBe(200);
  const { punches } = await ok("Vani", "GET", `/api/attendance/punches?day=${today}&userId=${ids.Farah}`);
  expect(punches.map((p: any) => [p.kind, p.lat, p.hasPhoto])).toEqual([
    ["in", DOOR.lat, true],
    ["out", DOOR.lat, true],
  ]);
  expect(await status("Vani", "GET", `/api/attendance/punches/${punches[0].id}/photo`)).toBe(200);
  expect(await status("Kiran", "GET", `/api/attendance/punches/${punches[0].id}/photo`)).toBe(404);
}, 30_000);

test("UAT-04 and 05: a place is read only on a tap, and a missing one is said, not guessed", async () => {
  // Nothing accepts a place outside a punch or a visit.
  for (const path of ["/api/location", "/api/attendance/location", "/api/cases/location"])
    expect(await status("Farah", "POST", path, HERE)).toBe(404);
  expect((await punch("Kiran", "in", {})).status).toBe(400);
  expect((await punch("Kiran", "in", { note: "GPS is off on my phone" })).status).toBe(200);
  const { punches } = await ok("Vani", "GET", "/api/attendance/approvals");
  expect(punches).toMatchObject([{ name: "Kiran", lat: null, note: "GPS is off on my phone" }]);
}, 30_000);

test("UAT-06 and 13: assigning, reassigning and rescheduling tell people and are kept; odd hours need a reason", async () => {
  const plan = { assigneeId: ids.Kiran, day: today, timeFrom: "19:30" };
  expect(await problem("Vani", "POST", `/api/cases/${caseId}/visits`, plan)).toContain("08:00 to 19:00");
  visitId = (
    await ok("Vani", "POST", `/api/cases/${caseId}/visits`, { ...plan, windowReason: "Borrower works late" })
  ).id;
  const change = { day: today, timeFrom: "11:00", assigneeId: ids.Farah };
  expect(await status("Vani", "PATCH", `/api/cases/visits/${visitId}`, change)).toBe(400); // no reason
  await ok("Vani", "PATCH", `/api/cases/visits/${visitId}`, { ...change, reason: "Kiran is busy" });
  const titles = async (who: string) =>
    (await ok(who, "GET", "/api/live/notifications")).notifications.map((n: { title: string }) => n.title);
  expect(await titles("Kiran")).toContain("Visit for C-000001 went to Farah");
  expect(await titles("Farah")).toContain("Visit for C-000001");
  expect(JSON.stringify(await titles("Farah"))).not.toContain("Borrower");
  const logs = JSON.stringify(await ok("Asha", "GET", "/api/activity"));
  expect(logs).toContain("Visit Reassigned");
  expect(logs).toContain("Kiran is busy");

  // The same for a task on the case.
  const { task } = await ok("Vani", "POST", "/api/tasks", {
    title: "Collect the papers",
    caseId,
    dueDate: today,
    assigneeIds: [ids.Kiran],
  });
  const path = `/api/tasks/${task.id}`;
  expect(await status("Vani", "PATCH", path, { assigneeIds: [ids.Farah] })).toBe(400); // no reason
  await ok("Vani", "PATCH", path, { assigneeIds: [ids.Farah], reason: "Kiran is on training" });
  await ok("Vani", "PATCH", path, { dueDate: tomorrow, reason: "Branch is closed today" });
  expect(await titles("Kiran")).toContain("A task of yours went to Farah");
  expect(await titles("Farah")).toContain("A task of yours was moved");
  const after = JSON.stringify(await ok("Asha", "GET", "/api/activity"));
  for (const said of [
    "Task Reassigned",
    "Kiran is on training",
    "Task Rescheduled",
    "Branch is closed today",
  ])
    expect(after).toContain(said);
});

const submit = (body: Record<string, unknown>) =>
  ask("Farah", "POST", `/api/cases/visits/${visitId}/submit`, { clientId: "x", at: DOOR, ...body });

test("UAT-07 to 09: a visit is made, needs its answers, and only notes money", async () => {
  await ok("Farah", "POST", `/api/cases/visits/${visitId}/start`, { fix: DOOR, reason: "" });
  expect((await submit({ status: "unsuccessful" })).status).toBe(400); // UAT-08: no reason chosen
  expect((await submit({ status: "completed", outcome: "Borrower Contacted" })).status).toBe(400);
  const card = { amount: 500, day: today, reference: "4111 1111 1111 1111" };
  const done = { status: "completed", outcome: "Payment Commitment Recorded", remark: "Will pay on Friday." };
  const promise = { amount: 5000, day: tomorrow };
  expect((await submit({ ...done, promise, paid: card })).status).toBe(400); // UAT-09: never a card number
  const res = await submit({
    ...done,
    promise: { amount: 5000, day: tomorrow },
    paid: { ...card, reference: "UTR 412345678901" },
    followUp: { day: today, reason: "Call about the papers" },
    photoReason: "The borrower asked me not to take one",
  });
  expect(res.status).toBe(200);
  const d = await ok("Vani", "GET", `/api/cases/${caseId}`);
  expect(d.visits[0]).toMatchObject({
    status: "completed",
    startLat: DOOR.lat,
    remark: "Will pay on Friday.",
  });
  expect(d.events.map((e: { event: string }) => e.event)).toContain("Visit Completed");
  expect(d.payments.map((p: { status: string }) => p.status).sort()).toEqual(["open", "unverified"]);
});

test("UAT-10: the follow-up has an owner and a day, shows on both screens, and turns overdue", async () => {
  expect((await ok("Farah", "GET", "/api/cases/followups")).items[0]).toMatchObject({
    ownerName: "Farah",
    day: today,
    reason: "Call about the papers",
  });
  const count = async (key: string, day = today) =>
    (await ok("Vani", "GET", `/api/dashboard/numbers?keys=${key}&day=${day}`)).figures[key].value;
  expect(await count("case_followups_due")).toBe(1);
  expect(await count("case_followups_late")).toBe(0);
  expect(await count("case_followups_late", tomorrow)).toBe(1);
});

test("UAT-11: a manager's correction keeps the original, who changed it, when and why", async () => {
  await ok("Vani", "POST", `/api/cases/visits/${visitId}/correct`, {
    outcome: "Borrower Contacted",
    remark: "Will pay next Friday.",
    reason: "Wrong day written",
  });
  const { items: logs } = await ok("Asha", "GET", "/api/activity");
  expect(logs.find((l: { action: string }) => l.action === "Visit Corrected")).toMatchObject({
    userName: "Vani",
    reason: "Wrong day written",
    before: { remark: "Will pay on Friday." },
    after: { remark: "Will pay next Friday." },
  });
});

test("UAT-12: a manager filters and downloads a report, and the download is logged", async () => {
  expect(await status("Farah", "GET", "/api/reports/visits/file")).toBe(403);
  const file = await ask("Vani", "GET", `/api/reports/visits/file?format=csv&person=${ids.Farah}`);
  expect(file.status).toBe(200);
  expect(await file.text()).toContain("Sample Borrower");
  expect(await status("Vani", "GET", "/api/reports/attendance/file")).toBe(200);
  const { items: logs } = await ok("Asha", "GET", "/api/activity");
  const exports = logs.filter((l: { action: string }) => l.action === "Report Exported");
  expect(exports.map((l: { entityLabel: string }) => l.entityLabel)).toEqual(["Attendance", "Visits"]);
}, 30_000);

test("UAT-14: leave is decided, the employee sees it, and visits are planned around it", async () => {
  await ok("Farah", "POST", "/api/attendance/requests/leave", {
    day: tomorrow,
    endDay: tomorrow,
    leaveType: "casual",
    reason: "Family function",
  });
  const [request] = (await ok("Vani", "GET", "/api/attendance/approvals")).requests;
  await ok("Vani", "POST", "/api/attendance/requests/decide", { ids: [request.id], decision: "approved" });
  expect((await ok("Farah", "GET", "/api/attendance/requests")).requests[0].status).toBe("approved");
  const plan = { assigneeId: ids.Farah, day: tomorrow };
  expect(await problem("Vani", "POST", `/api/cases/${caseId}/visits`, plan)).toContain("on approved leave");
});
