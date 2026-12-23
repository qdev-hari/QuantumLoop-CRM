// Recovery fixes, part 2: who is given cases, who manages them, and what happens when people leave
// or take leave (items 7 to 10).
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { addDays } from "@crm/shared/time";
import { and, eq } from "drizzle-orm";
import { db } from "../../db/client";
import { attendanceSettings, cases, notifications } from "../../db/schema";
import { type Cast, makeCast, status, today } from "../../test/recovery-cast";
import { clock } from "./visits";

let c: Cast;
const told = (name: string, kind: string) =>
  db
    .select({ title: notifications.title, caseId: notifications.caseId })
    .from(notifications)
    .where(and(eq(notifications.userId, c.p[name]!.id), eq(notifications.kind, kind)))
    .orderBy(notifications.id);

// Hooks inside a describe stay with these tests when several files run in one process.
describe("recovery fixes, part 2", () => {
  beforeEach(async () => {
    c = await makeCast();
  });
  afterAll(() => {
    clock.now = () => new Date();
  });

  describe("item 7: the auditor and Accounts are not offered as assignees (D2)", () => {
    test("they are not in the people list, and giving them a case or a visit is refused", async () => {
      const people = (await c.as("Boss").json("GET", "/api/cases/options")).people as Array<{ name: string }>;
      const names = people.map((x) => x.name);
      for (const who of ["Farah", "Ravi", "Kiran", "Vani"])
        expect([who, names.includes(who)]).toEqual([who, true]);
      for (const who of ["Audra", "Asha"]) expect([who, names.includes(who)]).toEqual([who, false]);
      const id = await c.newCase({}, "Boss");
      expect(
        await status(c.as("Boss").post(`/api/cases/${id}/assign`, { assigneeId: c.p.Audra!.id, reason: "" })),
      ).toBe(400);
      expect(
        await status(c.as("Boss").post(`/api/cases/${id}/visits`, { assigneeId: c.p.Asha!.id, day: today })),
      ).toBe(400);
      expect(
        await status(c.as("Boss").post(`/api/cases/${id}/assign`, { assigneeId: c.p.Farah!.id, reason: "" })),
      ).toBe(200);
    });

    test("the signed-in user says whether they can be given cases", async () => {
      const me = async (who: string) => (await c.as(who).json("GET", "/api/auth/me")).user.worksCases;
      expect([await me("Farah"), await me("Kiran"), await me("Boss")]).toEqual([true, true, true]);
      expect([await me("Audra"), await me("Asha")]).toEqual([false, false]);
    });
  });

  describe("item 8: a new case is managed by the assignee's supervisor (D8)", () => {
    test("the person the assignee reports to manages it, and hears of the visits", async () => {
      const farah = await c.newCase({ assigneeId: c.p.Farah!.id }, "Boss");
      const ravi = await c.newCase({ assigneeId: c.p.Ravi!.id }, "Boss");
      expect((await c.detail(farah, "Boss")).case.managerName).toBe("Vani");
      expect((await c.detail(ravi, "Boss")).case.managerName).toBe("Kiran");
      // Nobody to report to, or nobody given it: whoever added it, as before.
      expect(
        (await c.detail(await c.newCase({ assigneeId: c.p.Vani!.id }, "Boss"), "Boss")).case.managerName,
      ).toBe("Boss");
      expect((await c.detail(await c.newCase({}, "Boss"), "Boss")).case.managerName).toBe("Boss");
      const visit = await c.newVisit(farah, {}, "Boss");
      await c.start(visit);
      expect(await status(c.submit(visit))).toBe(200);
      expect((await told("Vani", "case_result")).map((t) => t.caseId)).toEqual([farah]);
      expect(await told("Boss", "case_result")).toEqual([]);
    });

    test("the import takes a Managed by column", async () => {
      const form = new FormData();
      const csv =
        "Lender,Borrower name,Phone,Address,Assign to,Managed by\nState Bank,Row One,98480 11111,1 Road,Farah,Kiran\nState Bank,Row Two,98480 22222,2 Road,Farah,\nState Bank,Row Three,98480 33333,3 Road,,Audra\n";
      form.set("file", new File([csv], "cases.csv"));
      form.set("commit", "1");
      const r = await c.as("Boss").json("POST", "/api/cases/import", form);
      expect(r.good).toBe(2);
      expect(r.failed[0].problem).toContain('Managed by "Audra"');
      const rows = await db.select({ managerId: cases.managerId }).from(cases).orderBy(cases.id);
      expect(rows.map((x) => x.managerId)).toEqual([c.p.Kiran!.id, c.p.Vani!.id]);
    });
  });

  describe("item 9: when someone leaves, their work is seen to (D7)", () => {
    test("their cases count as not assigned, the message gives the counts, and their managers hear", async () => {
      const one = await c.newCase({ assigneeId: c.p.Farah!.id });
      const two = await c.newCase({ assigneeId: c.p.Farah!.id, managerId: c.p.Kiran!.id });
      await c.newVisit(one);
      await c.as("Farah").json("POST", `/api/cases/${two}/followups`, { day: today, reason: "Call" });
      const unassigned = async () =>
        (await c.as("Vani").json("GET", "/api/dashboard/numbers?keys=cases_unassigned")).figures
          .cases_unassigned.value as number;
      const listed = async () =>
        (await c.as("Vani").json("GET", "/api/cases?assignee=none")).items.map((r: { id: number }) => r.id);
      const before = await unassigned();
      expect(await listed()).toEqual([]);
      const res = await c.as("Boss").json("POST", `/api/profiles/${c.p.Farah!.id}/deactivate`, {});
      expect(res.message).toBe(
        "Farah can no longer sign in. They still have 2 open cases, 1 planned visit and 1 follow-up. Reassign them from Cases → Not assigned.",
      );
      expect(res.left).toEqual({ cases: 2, visits: 1, followUps: 1 });
      expect(await unassigned()).toBe(before + 2);
      expect((await listed()).sort()).toEqual([one, two].sort());
      const row = (await c.as("Vani").json("GET", "/api/cases?assignee=none")).items[0];
      expect(row).toMatchObject({ assigneeName: "Farah", assigneeLeft: true });
      expect((await told("Vani", "case_assigned")).map((t) => t.title)).toContain(
        "1 case of Farah needs someone new",
      );
      expect((await told("Kiran", "case_assigned")).map((t) => t.title)).toContain(
        "1 case of Farah needs someone new",
      );
      // Reassigning moves what she had planned.
      expect(
        await status(
          c.as("Vani").post(`/api/cases/${one}/assign`, { assigneeId: c.p.Ravi!.id, reason: "Farah left" }),
        ),
      ).toBe(200);
      expect((await c.detail(one)).visits[0].assigneeName).toBe("Ravi");
    });

    test("the pending work report lists them under Case not assigned", async () => {
      await c.newCase({ assigneeId: c.p.Farah!.id });
      await c.as("Boss").json("POST", `/api/profiles/${c.p.Farah!.id}/deactivate`, {});
      const r = await c
        .as("Vani")
        .json("GET", `/api/reports/pending?from=${addDays(today, -30)}&to=${today}`);
      expect(r.rows.map((x: { kind: string }) => x.kind)).toContain("Case not assigned");
    });
  });

  describe("item 10: leave approved over a planned visit", () => {
    test("the approver is told which visits fall on it, and the case's manager hears", async () => {
      await db.update(attendanceSettings).set({ workingDays: [0, 1, 2, 3, 4, 5, 6] });
      await db
        .insert(attendanceSettings)
        .values({ id: 1, workingDays: [0, 1, 2, 3, 4, 5, 6] })
        .onConflictDoNothing();
      const tomorrow = addDays(today, 1);
      const id = await c.newCase({ assigneeId: c.p.Ravi!.id, managerId: c.p.Kiran!.id });
      await c.newVisit(id, { assigneeId: c.p.Ravi!.id, day: tomorrow });
      const { request } = await c.as("Ravi").json("POST", "/api/attendance/requests/leave", {
        day: tomorrow,
        leaveType: "sick",
      });
      const res = await c.as("Vani").json("POST", "/api/attendance/requests/decide", {
        ids: [request.id],
        decision: "approved",
      });
      expect(res.message).toBe(
        "1 request approved. 1 visit is planned on those days: C-000001. Move it or give it to someone else.",
      );
      expect(res.visits).toEqual([{ id: expect.any(Number), caseId: id, number: "C-000001", day: tomorrow }]);
      expect((await told("Kiran", "case_visit")).map((t) => t.title)).toContain(
        "Visit for C-000001 falls on approved leave",
      );
      // Leave with no visits answers as before.
      const { request: other } = await c.as("Farah").json("POST", "/api/attendance/requests/leave", {
        day: tomorrow,
        leaveType: "casual",
      });
      const plain = await c.as("Vani").json("POST", "/api/attendance/requests/decide", {
        ids: [other.id],
        decision: "approved",
      });
      expect([plain.message, plain.visits]).toEqual(["1 request approved.", []]);
    });
  });
});
