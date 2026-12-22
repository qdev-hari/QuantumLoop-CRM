// Recovery fixes, part 3: case rules, visits and search (items 11 to 21).
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { addDays } from "@crm/shared/time";
import { and, eq } from "drizzle-orm";
import { db } from "../../db/client";
import { casePayments, notifications } from "../../db/schema";
import { at, type Cast, errorOf, makeCast, status, today } from "../../test/recovery-cast";
import { clock } from "./visits";

let c: Cast;
const finish = (who: string, id: number, extra: Record<string, unknown> = {}) =>
  c.as(who).post(`/api/cases/${id}/stage`, {
    stage: "Resolved",
    reason: "Paid in full",
    note: "Bank letter.",
    ...extra,
  });
const pay = (who: string, id: number, extra: Record<string, unknown> = {}) =>
  c.as(who).post(`/api/cases/${id}/payments`, {
    kind: "reported",
    amount: 20_000,
    extent: "partial",
    day: today,
    reference: "UTR 412345678901",
    ...extra,
  });
const promise = (who: string, id: number, extra: Record<string, unknown> = {}) =>
  c.as(who).post(`/api/cases/${id}/payments`, { kind: "promise", amount: 28_500, day: today, ...extra });
const paymentsOf = (id: number) =>
  db.select().from(casePayments).where(eq(casePayments.caseId, id)).orderBy(casePayments.id);

// Hooks inside a describe stay with these tests when several files run in one process.
describe("recovery fixes, part 3", () => {
  beforeEach(async () => {
    c = await makeCast();
  });
  afterAll(() => {
    clock.now = () => new Date();
  });

  test("item 11: a finished case cannot be edited until it is reopened", async () => {
    const id = await c.newCase({ assigneeId: c.p.Farah!.id });
    expect(await status(finish("Vani", id))).toBe(200);
    expect(await errorOf(c.as("Vani").patch(`/api/cases/${id}`, { area: "Guntur" }))).toMatchObject({
      message: "This case is finished. Reopen it first.",
    });
    expect((await c.detail(id)).can.open).toBe(false);
    // Notes stay allowed.
    expect(await status(c.as("Vani").post(`/api/cases/${id}/notes`, { note: "Letter filed." }))).toBe(200);
    await c
      .as("Vani")
      .json("POST", `/api/cases/${id}/stage`, { stage: "In Progress", note: "Cheque bounced" });
    expect(await status(c.as("Vani").patch(`/api/cases/${id}`, { area: "Guntur" }))).toBe(200);
  });

  test("item 12: finishing a case withdraws its open promises, and they stop counting as due", async () => {
    const id = await c.newCase({ assigneeId: c.p.Farah!.id, amountDue: 48_500 });
    await pay("Farah", id);
    await promise("Farah", id);
    const due = async () =>
      (await c.as("Vani").json("GET", "/api/dashboard/numbers?keys=promises_due")).figures.promises_due.value;
    expect(await due()).toBe(1);
    expect(await status(finish("Vani", id))).toBe(200);
    const [paid, promised] = await paymentsOf(id);
    expect(promised).toMatchObject({ status: "withdrawn", decisionNote: "The case was finished" });
    expect(paid!.status).toBe("unverified"); // can still be verified
    expect(await due()).toBe(0);
  });

  test("item 13: Resolved asks for a closing reason too, and keeps it (D4)", async () => {
    const id = await c.newCase({ assigneeId: c.p.Farah!.id });
    expect(await errorOf(finish("Vani", id, { reason: "" }))).toMatchObject({
      fields: { reason: "Choose a closing reason." },
    });
    expect(await status(finish("Vani", id, { reason: "Settled with the bank" }))).toBe(200);
    expect((await c.detail(id)).case.closeReason).toBe("Settled with the bank");
  });

  test("item 14: the case adds up its money, and the manager hears when all of it is verified", async () => {
    const id = await c.newCase({ assigneeId: c.p.Farah!.id, managerId: c.p.Kiran!.id, amountDue: 40_000 });
    const money = async () => (await c.detail(id)).money;
    expect(await money()).toEqual({ due: 40_000, verified: 0, waiting: 0, promised: 0, left: 40_000 });
    await pay("Farah", id);
    await pay("Farah", id, { amount: 9_000 });
    await promise("Farah", id, { amount: 5_000 });
    expect(await money()).toEqual({
      due: 40_000,
      verified: 0,
      waiting: 29_000,
      promised: 5_000,
      left: 40_000,
    });
    const [first, second, third] = await paymentsOf(id);
    await c.as("Vani").json("POST", `/api/cases/payments/${first!.id}/decide`, { status: "verified" });
    await c
      .as("Vani")
      .json("POST", `/api/cases/payments/${second!.id}/decide`, { status: "rejected", note: "No UTR" });
    await c
      .as("Farah")
      .json("POST", `/api/cases/payments/${third!.id}/withdraw`, { reason: "Typed wrongly" });
    expect(await money()).toEqual({ due: 40_000, verified: 20_000, waiting: 0, promised: 0, left: 20_000 });
    await pay("Farah", id, { extent: "full" });
    const last = (await paymentsOf(id))[3]!;
    const res = await c
      .as("Vani")
      .json("POST", `/api/cases/payments/${last.id}/decide`, { status: "verified" });
    expect(res.message).toBe("Payment Verified. The full amount due is now verified.");
    expect((await money()).left).toBe(0);
    const told = await db
      .select({ title: notifications.title })
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, c.p.Kiran!.id),
          eq(notifications.title, "C-000001: the full amount is verified"),
        ),
      );
    expect(told).toHaveLength(1);
  });

  test("item 15: finishing the last follow-up moves the case on from Follow-up Required", async () => {
    const id = await c.newCase({ assigneeId: c.p.Farah!.id });
    const add = (reason: string) =>
      c.as("Farah").json("POST", `/api/cases/${id}/followups`, { day: today, reason });
    await add("Call about papers");
    await add("Ask for the receipt");
    expect((await c.detail(id)).case.stage).toBe("Follow-up Required");
    const [one, two] = (await c.detail(id)).followUps;
    await c.as("Farah").json("POST", `/api/cases/followups/${one.id}/done`, { result: "Sent" });
    expect((await c.detail(id)).case.stage).toBe("Follow-up Required");
    await c.as("Farah").json("POST", `/api/cases/followups/${two.id}/done`, { result: "Got it" });
    const d = await c.detail(id);
    expect(d.case.stage).toBe("In Progress");
    expect(d.events[0]).toMatchObject({ event: "Stage Changed", detail: "Follow-up Required → In Progress" });
    // The same when deciding a promise closes the last one.
    await promise("Farah", id, { day: addDays(today, 2) });
    expect((await c.detail(id)).case.stage).toBe("Follow-up Required");
    const p = (await paymentsOf(id))[0]!;
    await c.as("Vani").json("POST", `/api/cases/payments/${p.id}/decide`, { status: "broken" });
    expect((await c.detail(id)).case.stage).toBe("In Progress");
  });

  test("item 17: a case needs a phone or an address, and keeps its address while visits are planned (D5)", async () => {
    const add = (extra: Record<string, unknown>) =>
      c.as("Vani").post("/api/cases", { lenderId: c.bank, borrowerName: "No Contact", ...extra });
    const neither = "Enter a phone number or an address, so the borrower can be reached.";
    expect(await errorOf(add({}))).toMatchObject({
      message: neither,
      fields: { phone: neither, address: neither },
    });
    expect(await status(add({ phone: "98480 12345" }))).toBe(200);
    const id = await c.newCase({ phone: "", address: "12-3, Benz Circle" });
    expect(await errorOf(c.as("Vani").patch(`/api/cases/${id}`, { address: "" }))).toMatchObject({
      message: neither,
    });
    const other = await c.newCase();
    await c.newVisit(other);
    expect(await errorOf(c.as("Vani").patch(`/api/cases/${other}`, { address: "" }))).toMatchObject({
      message: "Visits are planned to this address. Cancel them, or enter the new address.",
    });
    expect(await status(c.as("Vani").patch(`/api/cases/${other}`, { phone: "" }))).toBe(200);
    // The import gives the first message.
    const form = new FormData();
    form.set("file", new File(["Lender,Borrower name,Area\nState Bank,Nobody Known,Krishna\n"], "cases.csv"));
    const r = await c.as("Vani").json("POST", "/api/cases/import", form);
    expect(r.failed[0].problem).toBe(neither);
  });

  test("item 18: no visit at an impossible time, and no second visit for the same person that day", async () => {
    const id = await c.newCase();
    const plan = (extra: Record<string, unknown>) =>
      c.as("Vani").post(`/api/cases/${id}/visits`, { assigneeId: c.p.Farah!.id, day: today, ...extra });
    clock.now = () => at("11:00");
    expect(await errorOf(plan({ timeFrom: "08:00" }))).toMatchObject({
      message: "That time has already passed today. Choose a later time, or leave the time empty.",
    });
    expect(await errorOf(plan({ day: "2099-01-01" }))).toMatchObject({
      message: "Choose a day within a year.",
    });
    const first = await plan({ timeFrom: "15:00" });
    expect(first.status).toBe(200);
    const { id: visitId } = await first.json();
    const again = await plan({ timeFrom: "16:00" });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({
      error: { message: "Farah already has a visit for this that day.", visitId },
    });
    expect(await status(plan({ assigneeId: c.p.Kiran!.id }))).toBe(200);
  });

  test("item 20: a callback outcome needs the day to contact them again", async () => {
    const id = await c.newCase({ assigneeId: c.p.Farah!.id });
    const visit = await c.newVisit(id);
    await c.start(visit);
    const say = "Say when to contact them again.";
    expect(await errorOf(c.submit(visit, { outcome: "Borrower Requested Callback" }))).toMatchObject({
      message: say,
      fields: { followUpDay: say },
    });
    expect(
      await status(
        c.submit(visit, {
          outcome: "Borrower Requested Callback",
          followUp: { day: addDays(today, 1), reason: "Call after six" },
        }),
      ),
    ).toBe(200);
  });

  test("item 21: search finds what people search by, and only within reach", async () => {
    const id = await c.newCase({
      assigneeId: c.p.Farah!.id,
      borrowerName: "Ramesh Gupta",
      alternatePhone: "+91 99887 76655",
      guarantorName: "Lakshmi Narayana",
      guarantorPhone: "90001 23456",
      address: "Plot 44, Gandhi Nagar",
      loanAccount: "3001-2345-6789",
    });
    const finds = async (who: string, q: string) =>
      (await c.as(who).json("GET", `/api/cases?q=${encodeURIComponent(q)}`)).items.map(
        (r: { id: number }) => r.id,
      );
    for (const q of [
      "gupta ramesh",
      "7665",
      "2345 6",
      "lakshmi",
      "gandhi nagar",
      "300123456789",
      String(id),
      "C-000001",
    ])
      for (const who of ["Vani", "Farah"]) expect([who, q, await finds(who, q)]).toEqual([who, q, [id]]);
    // Part of the account number does not find it, so the masked one cannot be guessed.
    expect(await finds("Vani", "456789")).toEqual([]);
    expect(await finds("Ravi", "gupta")).toEqual([]);
    const global = await c.as("Farah").json("GET", "/api/search?q=lakshmi");
    expect(JSON.stringify(global)).toContain("Ramesh Gupta");
  });
});
