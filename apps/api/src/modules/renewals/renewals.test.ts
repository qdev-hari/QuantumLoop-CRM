import { beforeEach, describe, expect, test } from "bun:test";
import { addMonths } from "@crm/shared/renewals";
import { addDays, todayIst } from "@crm/shared/time";
import { eq } from "drizzle-orm";
import { db } from "../../db/client";
import { companies, notifications, renewalCycles, renewalServices } from "../../db/schema";
import { client, makeUser, resetDb, type TestUser } from "../../test/helpers";
import { sendRenewalReminders } from "./routes";

beforeEach(resetDb);

const today = todayIst();
const company = async (name = "Acme Traders") =>
  (await db.insert(companies).values({ name }).returning())[0]!.id;

const add = async (m: TestUser, companyId: number, over: Record<string, unknown> = {}) =>
  (
    await client(m).json("POST", "/api/renewals", {
      companyId,
      type: "domain",
      name: "acme.in",
      vendor: "ResellerClub",
      cycleMonths: 12,
      nextDue: addDays(today, 40),
      clientPrice: 1500,
      vendorCost: 900,
      ...over,
    })
  ).renewal;

const notes = (userId: number) => db.select().from(notifications).where(eq(notifications.userId, userId));

describe("the register", () => {
  test("add, list, edit; our cost is for managers only", async () => {
    const m = await makeUser("manager", "Meena");
    const acc = await makeUser("telecaller", "Arun");
    // Arun gets the Accountant preset, which includes Renewals.
    const roles = (await client(m).json("GET", "/api/roles")).roles;
    const accountant = roles.find((r: { name: string }) => r.name === "Accountant");
    await client(m).json("PUT", `/api/roles/users/${acc.id}`, { roleIds: [accountant.id] });
    const c = await company();

    const made = await add(m, c);
    expect(made).toMatchObject({
      type: "domain",
      name: "acme.in",
      companyName: "Acme Traders",
      ownerName: "Meena",
      clientPrice: 1500,
      vendorCost: 900,
      status: "active",
      cycle: { status: "upcoming", amount: 1500 },
    });

    const seen = (await client(acc).json("GET", "/api/renewals")).items;
    expect(seen).toHaveLength(1);
    expect(seen[0].vendorCost).toBeNull();
    // A non-manager can edit, but cannot change what the service costs us.
    await client(acc).json("PATCH", `/api/renewals/${made.id}`, {
      ...made,
      clientPrice: 1800,
      vendorCost: 1,
    });
    const [row] = await db.select().from(renewalServices);
    expect(row).toMatchObject({ clientPrice: 1800, vendorCost: 900 });
    expect((await client(acc).delete(`/api/renewals/${made.id}`)).status).toBe(403);

    // Someone without the module is refused.
    const t = await makeUser("telecaller");
    expect((await client(t).get("/api/renewals")).status).toBe(403);

    // Filters.
    await add(m, await company("Zen Clinic"), { type: "amc", name: "Website AMC", ownerId: acc.id });
    const list = async (q: string) => (await client(m).json("GET", `/api/renewals?${q}`)).items;
    expect(await list("type=amc")).toHaveLength(1);
    expect(await list(`ownerId=${acc.id}`)).toHaveLength(1);
    expect(await list("q=zen")).toHaveLength(1);
    expect(await list("q=acme.in")).toHaveLength(1);
    expect(await list("")).toHaveLength(2);
  });

  test("validation", async () => {
    const m = await makeUser("manager");
    const c = await company();
    const post = (over: Record<string, unknown>) =>
      client(m).post("/api/renewals", {
        companyId: c,
        type: "domain",
        name: "x.in",
        nextDue: today,
        cycleMonths: 12,
        clientPrice: 100,
        ...over,
      });
    expect((await post({})).status).toBe(200);
    expect((await post({ name: " " })).status).toBe(400);
    expect((await post({ type: "yacht" })).status).toBe(400);
    expect((await post({ companyId: null })).status).toBe(400);
    expect((await post({ companyId: 99999 })).status).toBe(400);
    expect((await post({ nextDue: "" })).status).toBe(400);
    expect((await post({ cycleMonths: 5 })).status).toBe(400);
    expect((await post({ clientPrice: -1 })).status).toBe(400);
    expect((await post({ quantity: 0 })).status).toBe(400);
    expect((await client(m).get("/api/renewals/99999")).status).toBe(404);
  });
});

describe("a renewal from start to finish", () => {
  test("steps, a contact, then renewed: the service rolls forward", async () => {
    const m = await makeUser("manager");
    const due = addDays(today, 10);
    const r = await add(m, await company(), { nextDue: due });

    await client(m).json("POST", `/api/renewals/${r.id}/events`, {
      kind: "contact",
      body: "Called Ravi, will pay Friday",
    });
    let detail = await client(m).json("GET", `/api/renewals/${r.id}`);
    expect(detail.renewal.cycle.status).toBe("contacted"); // logging a contact moves it on
    await client(m).json("POST", `/api/renewals/${r.id}/step`, { status: "paid" });
    expect((await client(m).post(`/api/renewals/${r.id}/step`, { status: "renewed" })).status).toBe(400);
    expect((await client(m).post(`/api/renewals/${r.id}/events`, { body: " " })).status).toBe(400);

    const done = await client(m).json("POST", `/api/renewals/${r.id}/renew`);
    const next = addMonths(due, 12);
    expect(done.renewal).toMatchObject({ nextDue: next, cycle: { status: "upcoming" } });

    detail = await client(m).json("GET", `/api/renewals/${r.id}`);
    expect(detail.cycles.map((x: { dueDate: string; status: string }) => [x.dueDate, x.status])).toEqual([
      [next, "upcoming"],
      [due, "renewed"],
    ]);
    const trail = detail.events.map((e: { body: string }) => e.body);
    expect(trail).toContain("Called Ravi, will pay Friday");
    expect(trail).toContain("Marked: Paid");
    expect(trail.some((b: string) => b.startsWith("Renewed. Next due"))).toBe(true);
  });

  test("not renewing cancels the service; reactivating opens a renewal again", async () => {
    const m = await makeUser("manager");
    const r = await add(m, await company());
    await client(m).json("POST", `/api/renewals/${r.id}/not-renewing`, { reason: "Moved to another agency" });
    let detail = await client(m).json("GET", `/api/renewals/${r.id}`);
    expect(detail.renewal).toMatchObject({ status: "cancelled", cycle: null });
    expect((await client(m).json("GET", "/api/renewals")).items).toHaveLength(0);
    expect((await client(m).json("GET", "/api/renewals?status=cancelled")).items).toHaveLength(1);
    expect((await client(m).post(`/api/renewals/${r.id}/renew`)).status).toBe(400);

    await client(m).json("PATCH", `/api/renewals/${r.id}`, { ...detail.renewal, status: "active" });
    detail = await client(m).json("GET", `/api/renewals/${r.id}`);
    expect(detail.renewal).toMatchObject({ status: "active", cycle: { status: "upcoming" } });
    expect(await db.select().from(renewalCycles)).toHaveLength(1);
  });

  test("changing the due date moves the open renewal", async () => {
    const m = await makeUser("manager");
    const r = await add(m, await company());
    const moved = addDays(today, 90);
    await client(m).json("PATCH", `/api/renewals/${r.id}`, { ...r, nextDue: moved, clientPrice: 2000 });
    const [cycle] = await db.select().from(renewalCycles);
    expect(cycle).toMatchObject({ dueDate: moved, amount: 2000 });
  });
});

describe("calendar", () => {
  test("a monthly service appears every month; a yearly one only when due", async () => {
    const m = await makeUser("manager");
    const c = await company();
    const first = `${today.slice(0, 7)}-15`;
    await add(m, c, { type: "email", name: "Mailboxes", cycleMonths: 1, nextDue: first });
    await add(m, c, { name: "acme.in", cycleMonths: 12, nextDue: first });
    const month = async (ym: string) =>
      (await client(m).json("GET", `/api/renewals/calendar?month=${ym}`)).items.map(
        (i: { name: string; date: string; current: boolean }) => `${i.name}@${i.date}${i.current ? "*" : ""}`,
      );
    expect(await month(today.slice(0, 7))).toEqual([`acme.in@${first}*`, `Mailboxes@${first}*`]);
    const nextMonth = addMonths(first, 1);
    expect(await month(nextMonth.slice(0, 7))).toEqual([`Mailboxes@${nextMonth}`]);
    expect((await client(m).get("/api/renewals/calendar?month=2026-13x")).status).toBe(400);
  });
});

describe("reminders", () => {
  test("one reminder per lead time, to the owner; managers join in the last week", async () => {
    const boss = await makeUser("manager", "Boss");
    const owner = await makeUser("manager", "Owner");
    const c = await company();
    // Domain lead times: 60, 30, 15, 7, 1.
    const r = await add(owner, c, { nextDue: addDays(today, 40) });

    // Added 40 days out: the 60-day mark has passed, so one catch-up reminder to the owner only.
    expect(await sendRenewalReminders(today)).toBe(1);
    expect(await sendRenewalReminders(today)).toBe(0);
    expect(await notes(owner.id)).toHaveLength(1);
    expect(await notes(boss.id)).toHaveLength(0);
    const [first] = await notes(owner.id);
    expect(first).toMatchObject({ kind: "renewal_due", renewalId: r.id, title: "Domain renewal: acme.in" });
    expect(first!.body).toContain("Acme Traders");
    expect(first!.body).toContain("in 40 days");

    // Nothing new until the 30-day mark.
    expect(await sendRenewalReminders(addDays(today, 5))).toBe(0);
    expect(await sendRenewalReminders(addDays(today, 10))).toBe(1);
    // In the last week, with nobody having contacted the client, both managers hear about it.
    expect(await sendRenewalReminders(addDays(today, 33))).toBe(2);
    expect(await notes(boss.id)).toHaveLength(1);
    // Overdue: once.
    expect(await sendRenewalReminders(addDays(today, 41))).toBe(2);
    expect(await sendRenewalReminders(addDays(today, 45))).toBe(0);
    expect((await notes(owner.id)).at(-1)!.kind).toBe("renewal_overdue");

    // The unread reminders are counted, and opening the renewal reads them.
    expect((await client(owner).json("GET", "/api/live/state")).renewals).toBe(4);
    await client(owner).json("GET", `/api/renewals/${r.id}`);
    expect((await client(owner).json("GET", "/api/live/state")).renewals).toBe(0);
  });

  test("once the client is contacted, managers are left out; closed and paused services are silent", async () => {
    const boss = await makeUser("manager");
    const owner = await makeUser("manager");
    const c = await company();
    const r = await add(owner, c, { nextDue: addDays(today, 5) });
    await client(owner).json("POST", `/api/renewals/${r.id}/step`, { status: "contacted" });
    expect(await sendRenewalReminders(today)).toBe(1);
    expect(await notes(boss.id)).toHaveLength(0);

    const paused = await add(owner, c, { name: "paused.in", nextDue: addDays(today, 3) });
    await client(owner).json("PATCH", `/api/renewals/${paused.id}`, { ...paused, status: "paused" });
    const gone = await add(owner, c, { name: "gone.in", nextDue: addDays(today, 3) });
    await client(owner).json("POST", `/api/renewals/${gone.id}/not-renewing`, { reason: "" });
    expect(await sendRenewalReminders(today)).toBe(0);
  });

  test("a manager can change the reminder times for a type", async () => {
    const m = await makeUser("manager");
    const t = await makeUser("telecaller");
    const saved = await client(m).json("PUT", "/api/renewals/lead-times", {
      type: "amc",
      days: [10, 90, 10],
    });
    expect(saved.leadDays.amc).toEqual([90, 10]);
    expect((await client(m).json("GET", "/api/renewals/options")).leadDays.domain).toEqual([
      60, 30, 15, 7, 1,
    ]);
    expect((await client(m).put("/api/renewals/lead-times", { type: "amc", days: [] })).status).toBe(400);
    expect((await client(m).put("/api/renewals/lead-times", { type: "boat", days: [5] })).status).toBe(400);
    expect((await client(t).put("/api/renewals/lead-times", { type: "amc", days: [5] })).status).toBe(403);
  });
});
