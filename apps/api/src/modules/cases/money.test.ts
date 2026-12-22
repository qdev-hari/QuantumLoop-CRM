// Recovery fixes, part 1: records that must survive, money that must add up (items 1 to 6).
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { WIDGETS } from "@crm/shared/dashboard";
import { addDays } from "@crm/shared/time";
import { eq } from "drizzle-orm";
import { db } from "../../db/client";
import { borrowers, caseFollowups, casePayments, cases, notifications } from "../../db/schema";
import { makeUser } from "../../test/helpers";
import { type Cast, errorOf, makeCast, status, today } from "../../test/recovery-cast";
import { clock } from "./visits";

let c: Cast;
// Hooks inside a describe stay with these tests when several files run in one process.
describe("recovery fixes, part 1", () => {
  beforeEach(async () => {
    c = await makeCast();
  });
  afterAll(() => {
    clock.now = () => new Date();
  });

  const pay = (who: string, caseId: number, extra: Record<string, unknown> = {}) =>
    c.as(who).post(`/api/cases/${caseId}/payments`, {
      kind: "reported",
      amount: 2000,
      extent: "partial",
      day: today,
      reference: "UTR 412345678901",
      ...extra,
    });
  const promise = (who: string, caseId: number, extra: Record<string, unknown> = {}) =>
    c.as(who).post(`/api/cases/${caseId}/payments`, {
      kind: "promise",
      amount: 5000,
      day: addDays(today, 3),
      ...extra,
    });
  const decide = (who: string, id: number, s: string, note = "") =>
    c.as(who).post(`/api/cases/payments/${id}/decide`, { status: s, note });
  const withdraw = (who: string, id: number, reason = "Typed wrongly") =>
    c.as(who).post(`/api/cases/payments/${id}/withdraw`, { reason });
  const reopen = (who: string, id: number, reason = "Verified by mistake") =>
    c.as(who).post(`/api/cases/payments/${id}/reopen`, { reason });
  const paymentsOf = async (caseId: number) =>
    db.select().from(casePayments).where(eq(casePayments.caseId, caseId)).orderBy(casePayments.id);
  const followUpsOf = async (caseId: number) =>
    db.select().from(caseFollowups).where(eq(caseFollowups.caseId, caseId)).orderBy(caseFollowups.id);

  describe("item 1: someone with recovery records is deactivated, never removed", () => {
    test("removing an executive who reported a payment is refused and changes nothing", async () => {
      const id = await c.newCase({ assigneeId: c.p.Farah!.id });
      expect(await status(pay("Farah", id))).toBe(200);
      const res = await c.as("Boss").delete(`/api/users/${c.p.Farah!.id}`);
      expect(res.status).toBe(409);
      expect((await res.json()).error.message).toBe(
        "Farah has cases, visits or payments in their name, so they can't be removed. Deactivate them instead: they can no longer sign in, and their records keep their name.",
      );
      const [row] = await db.select().from(cases).where(eq(cases.id, id));
      expect(row!.assigneeId).toBe(c.p.Farah!.id);
      expect((await paymentsOf(id))[0]!.createdBy).toBe(c.p.Farah!.id);
      // A supervisor whose name is only on the case as its manager is kept as well.
      const managed = await c.newCase({ managerId: c.p.Kiran!.id });
      expect(managed).toBeGreaterThan(0);
      expect(await status(c.as("Boss").delete(`/api/users/${c.p.Kiran!.id}`))).toBe(409);
    });

    test("someone added a minute ago with no work is removed as before", async () => {
      const fresh = await makeUser("telecaller", "New Joiner");
      expect(await status(c.as("Boss").delete(`/api/users/${fresh.id}`))).toBe(200);
    });
  });

  describe("item 2: unassigning a case", () => {
    test("a supervisor who would lose sight of it is refused, and nothing changes", async () => {
      // Ravi reports to Kiran; the case is managed by Vani, who is outside Kiran's team.
      const id = await c.newCase({ assigneeId: c.p.Ravi!.id, managerId: c.p.Vani!.id });
      expect((await c.detail(id, "Kiran")).case.assigneeName).toBe("Ravi");
      const res = await c
        .as("Kiran")
        .post(`/api/cases/${id}/assign`, { assigneeId: null, reason: "Not ours" });
      expect(res.status).toBe(400);
      expect((await res.json()).error.message).toBe(
        "You would no longer see this case once nobody has it. Give it to someone you look after, or ask its manager to unassign it.",
      );
      expect((await c.detail(id, "Kiran")).case.assigneeId).toBe(c.p.Ravi!.id);
    });

    test("what was planned waits with nobody, and goes to whoever gets the case next", async () => {
      const id = await c.newCase({ assigneeId: c.p.Ravi!.id, managerId: c.p.Kiran!.id });
      const visit = await c.newVisit(id, { assigneeId: c.p.Ravi!.id }, "Kiran");
      await c
        .as("Kiran")
        .json("POST", `/api/cases/${id}/followups`, { day: today, reason: "Call", ownerId: c.p.Ravi!.id });
      expect(
        await status(
          c.as("Kiran").post(`/api/cases/${id}/assign`, { assigneeId: null, reason: "Ravi left the area" }),
        ),
      ).toBe(200);
      let d = await c.detail(id, "Kiran");
      expect([d.case.assigneeId, d.visits[0].assigneeId, d.followUps[0].ownerId]).toEqual([null, null, null]);
      expect(await status(c.as("Ravi").get(`/api/cases/${id}`))).toBe(404);
      // Vani gives it to Farah: the waiting visit and follow-up are hers now.
      expect(
        await status(c.as("Vani").post(`/api/cases/${id}/assign`, { assigneeId: c.p.Farah!.id, reason: "" })),
      ).toBe(200);
      d = await c.detail(id, "Vani");
      expect([d.visits[0].assigneeId, d.followUps[0].ownerId]).toEqual([c.p.Farah!.id, c.p.Farah!.id]);
      expect(await status(c.start(visit))).toBe(200);
    });
  });

  describe("item 3: money and phone fields", () => {
    const add = (extra: Record<string, unknown>) =>
      c.as("Vani").post("/api/cases", {
        lenderId: c.bank,
        borrowerName: "Odd Values",
        phone: "98480 12345",
        address: "1-2, Main Road",
        ...extra,
      });
    const fieldsOf = async (r: Promise<Response>) => {
      const res = await r;
      return [res.status, Object.keys((await res.json()).error?.fields ?? {})];
    };

    test("a new case refuses a negative or zero amount due and a phone that is not one", async () => {
      expect(await fieldsOf(add({ amountDue: -2500 }))).toEqual([400, ["amountDue"]]);
      expect(await errorOf(add({ amountDue: 0 }))).toMatchObject({
        message: "Amount due: enter an amount above 0, or leave it empty.",
      });
      expect(await fieldsOf(add({ phone: "call me" }))).toEqual([400, ["phone"]]);
      expect(await fieldsOf(add({ phone: "12" }))).toEqual([400, ["phone"]]);
      expect(await status(add({ amountDue: 125_000 }))).toBe(200);
    });

    test("an edit is checked too, but an old odd phone does not block an unrelated change", async () => {
      const id = await c.newCase();
      expect(await fieldsOf(c.as("Vani").patch(`/api/cases/${id}`, { amountDue: -1 }))).toEqual([
        400,
        ["amountDue"],
      ]);
      expect(await fieldsOf(c.as("Vani").patch(`/api/cases/${id}`, { phone: "call me" }))).toEqual([
        400,
        ["phone"],
      ]);
      const [row] = await db.select().from(cases).where(eq(cases.id, id));
      await db.update(borrowers).set({ phone: "ask the neighbour" }).where(eq(borrowers.id, row!.borrowerId));
      expect(await status(c.as("Vani").patch(`/api/cases/${id}`, { area: "Guntur" }))).toBe(200);
    });

    test("a promise or payment of more than twice the amount due, or a year back, is refused", async () => {
      const id = await c.newCase({ assigneeId: c.p.Farah!.id, amountDue: 125_000 });
      const twice =
        "That is more than twice the ₹1,25,000 due. Check the amount. If it is right, ask the case's manager to correct the amount due first.";
      expect(await errorOf(promise("Farah", id, { amount: 900_000 }))).toMatchObject({
        message: twice,
        fields: { promiseAmount: twice },
      });
      expect(await errorOf(pay("Farah", id, { amount: 1_250_000, extent: "full" }))).toMatchObject({
        fields: { paidAmount: twice },
      });
      expect(await errorOf(pay("Farah", id, { day: addDays(today, -400) }))).toMatchObject({
        message: "Check the year: that is more than a year ago.",
        fields: { paidDay: "Check the year: that is more than a year ago." },
      });
      expect(await status(promise("Farah", id, { amount: 250_000 }))).toBe(200); // exactly twice is allowed
      // The same from a visit.
      const visit = await c.newVisit(id);
      await c.start(visit);
      expect(
        await errorOf(
          c.submit(visit, {
            outcome: "Payment Commitment Recorded",
            promise: { amount: 900_000, day: addDays(today, 2) },
          }),
        ),
      ).toMatchObject({ fields: { promiseAmount: twice } });
    });

    test("the import gives the same answers", async () => {
      const form = new FormData();
      const csv =
        "Lender,Borrower name,Phone,Address,Amount due\nState Bank,Row One,call me,1 Road,1000\nState Bank,Row Two,98480 11111,2 Road,-5\nState Bank,Row Three,98480 22222,3 Road,4000\n";
      form.set("file", new File([csv], "cases.csv"));
      const r = await c.as("Vani").json("POST", "/api/cases/import", form);
      expect(r.good).toBe(1);
      expect(r.failed.map((f: { problem: string }) => f.problem)).toEqual([
        "Phone: enter a phone number.",
        "Amount due: enter 0 or more.",
      ]);
    });
  });

  describe("item 4: a wrong promise or payment can be put right", () => {
    test("a mistaken promise is withdrawn, its follow-up cancelled, and it counts nowhere", async () => {
      const id = await c.newCase({ assigneeId: c.p.Farah!.id });
      expect(await status(promise("Farah", id, { amount: 9000 }))).toBe(200);
      const [p] = await paymentsOf(id);
      expect((await followUpsOf(id))[0]!.paymentId).toBe(p!.id);
      expect(await status(withdraw("Farah", p!.id, ""))).toBe(400); // say why
      expect(await status(withdraw("Kiran", p!.id))).toBe(404);
      expect(await status(withdraw("Farah", p!.id))).toBe(200);
      expect((await paymentsOf(id))[0]).toMatchObject({
        status: "withdrawn",
        decidedBy: c.p.Farah!.id,
        decisionNote: "Typed wrongly",
      });
      expect((await followUpsOf(id))[0]).toMatchObject({ status: "cancelled" });
      expect(await status(withdraw("Farah", p!.id))).toBe(400); // already
      const events = (await c.detail(id)).events.map((e: { event: string }) => e.event);
      expect(events).toContain("Promise Withdrawn");
      // Not in the payments report unless asked for.
      const report = (s = "") =>
        c
          .as("Vani")
          .json("GET", `/api/reports/payments?from=${addDays(today, -1)}&to=${addDays(today, 10)}${s}`);
      expect((await report()).rows).toHaveLength(0);
      expect((await report("&status=withdrawn")).rows).toHaveLength(1);
      // Nor in the daily report.
      const day = await c.as("Farah").json("GET", "/api/cases/daily/day");
      expect([day.figures.promises, day.figures.promised, day.payments]).toEqual([0, 0, []]);
    });

    test("the person who noted a promise cannot mark it kept; a manager can, and its follow-up closes", async () => {
      const id = await c.newCase({ assigneeId: c.p.Farah!.id });
      await promise("Farah", id);
      const [p] = await paymentsOf(id);
      expect(await errorOf(decide("Farah", p!.id, "kept"))).toMatchObject({
        message: "Someone else confirms a promise you noted. If they paid, record the payment.",
      });
      expect(await status(decide("Vani", p!.id, "kept"))).toBe(200);
      expect((await followUpsOf(id))[0]).toMatchObject({ status: "done", result: "Promise kept" });
      // The recorder may still say it was broken.
      await promise("Farah", id, { amount: 3000 });
      const second = (await paymentsOf(id))[1]!;
      expect(await status(decide("Farah", second.id, "broken"))).toBe(200);
      expect((await followUpsOf(id))[1]).toMatchObject({ status: "done", result: "Promise broken" });
    });

    test("a decision can be undone, with a reason, by whoever may make it", async () => {
      const id = await c.newCase({ assigneeId: c.p.Farah!.id });
      await pay("Farah", id);
      const [p] = await paymentsOf(id);
      expect(await status(decide("Vani", p!.id, "verified"))).toBe(200);
      expect(await status(reopen("Farah", p!.id))).toBe(400); // may not verify, so may not undo
      expect(await status(reopen("Vani", p!.id, ""))).toBe(400);
      expect(await status(reopen("Vani", p!.id))).toBe(200);
      expect((await paymentsOf(id))[0]).toMatchObject({ status: "unverified", decidedBy: null });
      const d = await c.detail(id);
      expect(d.events[0]).toMatchObject({ event: "Decision Undone", userName: "Vani" });
      expect(d.events[0].detail).toContain("Verified by mistake");
      expect(await status(reopen("Vani", p!.id))).toBe(400); // nothing to undo
      // A withdrawn one comes back too.
      await withdraw("Farah", p!.id);
      expect(await status(reopen("Asha", p!.id))).toBe(200);
      expect((await paymentsOf(id))[0]!.status).toBe("unverified");
    });

    test("correcting a promise visit to an outcome without one withdraws its promise", async () => {
      const id = await c.newCase({ assigneeId: c.p.Farah!.id });
      const visit = await c.newVisit(id);
      await c.start(visit);
      await c.submit(visit, {
        outcome: "Payment Commitment Recorded",
        promise: { amount: 8000, day: addDays(today, 2) },
      });
      const res = await c.as("Vani").post(`/api/cases/visits/${visit}/correct`, {
        outcome: "Borrower Contacted",
        remark: "Only spoke to them.",
        reason: "Wrong outcome chosen",
      });
      expect(res.status).toBe(200);
      expect((await res.json()).message).toContain("promise");
      expect((await paymentsOf(id))[0]).toMatchObject({
        status: "withdrawn",
        decisionNote: "Wrong outcome chosen",
      });
    });
  });

  describe("item 5: the same spreadsheet twice", () => {
    const send = async (csv: string) => {
      const form = new FormData();
      form.set("file", new File([csv], "cases.csv"));
      form.set("commit", "1");
      return c.as("Vani").json("POST", "/api/cases/import", form);
    };
    const head = "Lender,Borrower name,Phone,Address,Bank reference\n";

    test("a second run imports nothing and says why", async () => {
      const csv = `${head}State Bank,Ramesh Gupta,98480 33333,4 Road,\nState Bank,Sita Devi,98480 44444,5 Road,\n`;
      expect((await send(csv)).good).toBe(2);
      const again = await send(csv);
      expect(again.good).toBe(0);
      expect(again.failed[0].problem).toMatch(
        /^This borrower already has an open case with this lender: C-0000\d\d\. If it is another loan, add its bank reference\.$/,
      );
    });

    test("a repeat inside the file is refused with its row; another loan with its own reference is not", async () => {
      const csv = `${head}State Bank,Ramesh Gupta,98480 33333,4 Road,\nState Bank,ramesh  gupta,+91 98480 33333,4 Road,\nState Bank,Ramesh Gupta,98480 33333,4 Road,L-1\nState Bank,Ramesh Gupta,98480 33333,4 Road,L-2\n`;
      const r = await send(csv);
      expect(r.good).toBe(3);
      expect(r.failed).toMatchObject([{ line: 3, problem: "The same lender and borrower are on row 2." }]);
    });
  });

  describe("item 6: Accounts can do what its role says", () => {
    test("Accounts is offered only finishing and reopening; a field executive keeps their control", async () => {
      const id = await c.newCase({ assigneeId: c.p.Farah!.id });
      expect((await c.detail(id, "Asha")).can).toMatchObject({ stage: false, close: true, move: true });
      expect((await c.detail(id, "Farah")).can).toMatchObject({ stage: true, close: false, move: true });
      expect(await status(c.as("Asha").post(`/api/cases/${id}/stage`, { stage: "In Progress" }))).toBe(400);
      const done = { stage: "Closed", reason: "Paid in full", note: "Bank letter." };
      expect(await status(c.as("Asha").post(`/api/cases/${id}/stage`, done))).toBe(200);
      expect(
        await status(
          c.as("Asha").post(`/api/cases/${id}/stage`, { stage: "In Progress", note: "Cheque bounced" }),
        ),
      ).toBe(200);
    });

    test("the list finds exactly the cases with money to see to, finished ones included", async () => {
      const waiting = await c.newCase({ assigneeId: c.p.Farah!.id });
      const promised = await c.newCase({ assigneeId: c.p.Farah!.id });
      const plain = await c.newCase({ assigneeId: c.p.Farah!.id });
      await pay("Farah", waiting);
      await promise("Farah", promised, { day: today });
      await promise("Farah", plain, { day: addDays(today, 5) }); // not due yet
      await c
        .as("Asha")
        .json("POST", `/api/cases/${waiting}/stage`, { stage: "Closed", reason: "Paid in full", note: "x" });
      const list = async (money: string) =>
        (await c.as("Asha").json("GET", `/api/cases?money=${money}`)).items;
      const verify = await list("verify");
      expect(verify.map((r: { id: number }) => r.id)).toEqual([waiting]);
      expect(verify[0]).toMatchObject({ toVerify: true, promiseDue: false });
      expect((await list("promises")).map((r: { id: number }) => r.id)).toEqual([promised]);
      expect(
        (await c.as("Asha").json("GET", "/api/cases")).items.find((r: { id: number }) => r.id === promised),
      ).toMatchObject({
        promiseDue: true,
      });
    });

    test("the dashboard cards lead to those lists", () => {
      const card = (key: string) => WIDGETS.find((w) => w.key === key)!;
      expect(card("payments_to_verify")).toMatchObject({
        to: "/cases",
        search: { tab: "cases", money: "verify" },
      });
      expect(card("promises_due")).toMatchObject({
        to: "/cases",
        search: { tab: "cases", money: "promises" },
      });
      expect(card("payments_month")).toMatchObject({
        to: "/reports",
        search: { report: "payments", status: "verified" },
      });
    });

    test("the people who may verify hear of a reported payment; the reporter does not", async () => {
      const id = await c.newCase({ assigneeId: c.p.Farah!.id });
      await pay("Farah", id);
      await pay("Farah", id, { amount: 1000 });
      const told = await db
        .select({ userId: notifications.userId, title: notifications.title, caseId: notifications.caseId })
        .from(notifications)
        .where(eq(notifications.kind, "case_payment"));
      const of = (name: string) => told.filter((t) => t.userId === c.p[name]!.id);
      expect(of("Asha")).toEqual([
        { userId: c.p.Asha!.id, title: "C-000001: payment reported, to verify", caseId: id },
        { userId: c.p.Asha!.id, title: "C-000001: payment reported, to verify", caseId: id },
      ]);
      expect(of("Vani")).toHaveLength(2);
      expect(of("Boss")).toHaveLength(2);
      for (const who of ["Farah", "Sana", "Audra", "Kiran"]) expect([who, of(who)]).toEqual([who, []]);
      expect(JSON.stringify(told)).not.toContain("Borrower");
    });
  });
});
