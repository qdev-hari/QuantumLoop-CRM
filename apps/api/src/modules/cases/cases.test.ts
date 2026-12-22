// Ratnam's recovery work, as each of its roles. Vijayawada: Vani manages, Farah and Kiran visit.
// Secunderabad: Sana manages, Feroz visits. Audra reads everything and changes nothing.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { ROLE_TEMPLATES } from "@crm/shared/access";
import { checkPlace, maskAccount, metresBetween } from "@crm/shared/records";
import { addDays, istToDate, todayIst } from "@crm/shared/time";
import { and, desc, eq } from "drizzle-orm";
import { db } from "../../db/client";
import {
  activityLogs,
  attendanceSettings,
  borrowers,
  caseEvents,
  cases,
  caseVisits,
  notifications,
  recordFiles,
} from "../../db/schema";
import { storage } from "../../lib/storage";
import { client, makeUser, resetDb, type TestUser } from "../../test/helpers";
import { clearUnusedFiles } from "../files/service";
import { sendRecoveryDigest, sendRecoveryReminders } from "./daily-jobs";
import { sendCaseReminders } from "./jobs";
import { clock } from "./visits";

const p: Record<string, TestUser> = {};
const branch: Record<string, number> = {};
let bank = 0;
const today = todayIst();
const at = (time: string, day = today) => istToDate(day, `${time}:00`);
const HOME = { lat: 16.5062, lng: 80.648, accuracy: 12 };
/** About 300 m north of home. */
const AWAY = { lat: 16.5089, lng: 80.648, accuracy: 12 };

beforeEach(async () => {
  clock.now = () => at("11:00");
  await resetDb();
  p.Boss = await makeUser("manager", "Boss");
  const boss = client(p.Boss);
  const role: Record<string, number> = {};
  for (const t of ROLE_TEMPLATES)
    role[t.name] = (await boss.json("POST", "/api/roles", { ...t, level: "telecaller" })).role.id;
  for (const name of ["Vijayawada", "Secunderabad"])
    branch[name] = (await boss.json("POST", "/api/branches", { name, region: name, address: "" })).id;
  for (const [name, at, r] of [
    ["Vani", "Vijayawada", "Branch Manager"],
    ["Farah", "Vijayawada", "Field Executive"],
    ["Kiran", "Vijayawada", "Field Executive"],
    ["Sana", "Secunderabad", "Branch Manager"],
    ["Feroz", "Secunderabad", "Field Executive"],
    ["Audra", "Secunderabad", "Read-only Auditor"],
  ] as const) {
    p[name] = await makeUser("telecaller", name);
    await boss.json("PATCH", `/api/users/${p[name]!.id}`, { branchId: branch[at] });
    await boss.json("PUT", `/api/roles/users/${p[name]!.id}`, { roleIds: [role[r]] });
  }
  bank = (await boss.json("POST", "/api/cases/lenders", { name: "State Bank" })).id;
});
afterAll(() => {
  clock.now = () => new Date();
});

const as = (name: string) => client(p[name]!);
const status = async (r: Promise<Response>) => (await r).status;
const message = async (r: Promise<Response>) => (await (await r).json()).error.message as string;
let n = 0;
async function newCase(extra: Record<string, unknown> = {}, who = "Vani") {
  n += 1;
  const r = await as(who).json("POST", "/api/cases", {
    lenderId: bank,
    borrowerName: `Borrower ${n}`,
    reference: `REF-${n}`,
    loanAccount: "30012345678901",
    phone: `98480${String(n).padStart(5, "0")}`,
    address: "12-3, Benz Circle",
    area: "Krishna",
    amountDue: 50_000,
    ...extra,
  });
  return r.id as number;
}
const detail = (id: number, who = "Vani") => as(who).json("GET", `/api/cases/${id}`);
async function newVisit(caseId: number, extra: Record<string, unknown> = {}, who = "Vani") {
  const r = await as(who).json("POST", `/api/cases/${caseId}/visits`, {
    assigneeId: p.Farah!.id,
    day: today,
    ...extra,
  });
  return r.id as number;
}
const start = (id: number, fix: object | null = HOME, reason = "", who = "Farah") =>
  as(who).post(`/api/cases/visits/${id}/start`, { fix, reason });
const submit = (id: number, body: Record<string, unknown> = {}, who = "Farah") =>
  as(who).post(`/api/cases/visits/${id}/submit`, {
    clientId: "c1",
    status: "completed",
    outcome: "Borrower Contacted",
    remark: "Met at home.",
    at: HOME,
    ...body,
  });

describe("who sees a case (UAT-02)", () => {
  test("only the person it is given to, their managers, and nobody in another branch", async () => {
    const id = await newCase({ assigneeId: p.Farah!.id });
    const sees = async (who: string) => {
      const one = await status(as(who).get(`/api/cases/${id}`));
      const list = (await as(who).json("GET", "/api/cases?q=Borrower")).items.length;
      return [one, list];
    };
    expect(await sees("Boss")).toEqual([200, 1]);
    expect(await sees("Vani")).toEqual([200, 1]);
    expect(await sees("Farah")).toEqual([200, 1]);
    expect(await sees("Audra")).toEqual([200, 1]);
    for (const who of ["Kiran", "Sana", "Feroz"]) expect([who, ...(await sees(who))]).toEqual([who, 404, 0]);
    // Every other door to it is shut as well.
    for (const path of ["stage", "notes", "payments", "followups", "visits", "assign"])
      expect([path, (await as("Kiran").post(`/api/cases/${id}/${path}`, GOOD[path])).status]).toEqual([
        path,
        404,
      ]);
    expect(
      await status(
        as("Kiran").post("/api/cases", {
          lenderId: bank,
          borrowerName: "X",
          phone: "9848000001",
          address: "a",
        }),
      ),
    ).toBe(403);
  });

  test("a visit or follow-up opens the case while it is open, and no longer", async () => {
    const id = await newCase();
    expect(await status(as("Farah").get(`/api/cases/${id}`))).toBe(404);
    const visit = await newVisit(id);
    expect(await status(as("Farah").get(`/api/cases/${id}`))).toBe(200);
    await start(visit);
    expect(await status(submit(visit))).toBe(200);
    expect(await status(as("Farah").get(`/api/cases/${id}`))).toBe(404);
    // Their own visit stays readable, without the borrower's phone.
    const own = await as("Farah").json("GET", `/api/cases/visits/${visit}`);
    expect(own.borrower.phone).toBeNull();
    expect(await status(as("Kiran").get(`/api/cases/visits/${visit}`))).toBe(404);
  });

  test("the auditor reads and changes nothing", async () => {
    const id = await newCase({ assigneeId: p.Farah!.id });
    for (const path of Object.keys(GOOD))
      expect([path, (await as("Audra").post(`/api/cases/${id}/${path}`, GOOD[path])).status]).not.toEqual([
        path,
        200,
      ]);
    expect(await status(as("Audra").patch(`/api/cases/${id}`, { area: "x" }))).toBe(400);
    expect((await detail(id)).case.assigneeName).toBe("Farah");
  });

  test("account numbers are masked in lists and for field staff", async () => {
    const id = await newCase({ assigneeId: p.Farah!.id });
    expect((await detail(id, "Vani")).values.loanAccount).toBe("30012345678901");
    expect((await detail(id, "Farah")).values.loanAccount).toBe("••••8901");
    const everything = await (await as("Vani").get("/api/cases")).text();
    expect(everything).not.toContain("30012345678901");
    expect([maskAccount("1234"), maskAccount(""), maskAccount(null)]).toEqual(["••••", "", ""]);
  });
});

const GOOD: Record<string, Record<string, unknown>> = {
  stage: { stage: "In Progress" },
  notes: { note: "hello" },
  payments: { kind: "promise", amount: 100, day: addDays(today, 2) },
  followups: { day: addDays(today, 2), reason: "Call" },
  visits: { assigneeId: 1, day: today },
  assign: { assigneeId: null, reason: "x" },
};

describe("creating and assigning", () => {
  test("a branch manager adds cases to their own branch, for their own people", async () => {
    const id = await newCase();
    expect((await detail(id)).case).toMatchObject({
      branchName: "Vijayawada",
      managerName: "Vani",
      stage: "New",
    });
    const add = (extra: Record<string, unknown>) =>
      as("Vani").post("/api/cases", {
        lenderId: bank,
        borrowerName: "B",
        phone: "9848000001",
        address: "a",
        ...extra,
      });
    expect(await status(add({ branchId: branch.Secunderabad }))).toBe(400);
    expect(await status(add({ assigneeId: p.Feroz!.id }))).toBe(400);
    expect(await status(add({ lenderId: 999 }))).toBe(400);
    // The bank's reference is unique for that bank, whatever its capitals.
    await newCase({ reference: "SBI-77" });
    expect(await message(add({ reference: "sbi-77" }))).toContain("already has a case");
    // None of the refused ones left a borrower behind.
    expect(await db.select().from(borrowers).where(eq(borrowers.name, "B"))).toHaveLength(0);
  });

  test("another case for the same borrower needs that borrower to be in reach", async () => {
    const id = await newCase();
    const { borrowerId } = (await detail(id)).case;
    const second = (who: string) =>
      as(who).post("/api/cases", {
        lenderId: bank,
        borrowerId,
        reference: `second-${who}`,
        phone: "9848000001",
        address: "a",
      });
    expect(await status(second("Sana"))).toBe(404);
    expect(await status(second("Vani"))).toBe(200);
  });

  test("reassigning needs a reason, moves what is open and tells both (UAT-06)", async () => {
    const id = await newCase({ assigneeId: p.Farah!.id });
    expect((await detail(id)).case.stage).toBe("Assigned");
    const visit = await newVisit(id);
    await as("Vani").json("POST", `/api/cases/${id}/followups`, {
      day: today,
      reason: "Call",
      ownerId: p.Farah!.id,
    });
    const give = (reason: string) =>
      as("Vani").post(`/api/cases/${id}/assign`, { assigneeId: p.Kiran!.id, reason });
    expect(await status(give(""))).toBe(400);
    expect(await status(give("On leave"))).toBe(200);
    const d = await detail(id);
    expect(d.visits[0].assigneeName).toBe("Kiran");
    expect(d.followUps[0].ownerName).toBe("Kiran");
    expect(await status(start(visit))).toBe(404); // no longer Farah's
    const told = await db.select().from(notifications).where(eq(notifications.caseId, id));
    const latest = told.filter((t) => t.kind === "case_assigned").map((t) => [t.userId, t.title]);
    expect(latest).toContainEqual([p.Kiran!.id, "C-000001 was assigned to you"]);
    expect(latest).toContainEqual([p.Farah!.id, "C-000001 was given to Kiran"]);
    // Lock screens show notifications, so none may name the borrower.
    expect(JSON.stringify(told)).not.toContain("Borrower ");
    const [log] = await db.select().from(activityLogs).orderBy(desc(activityLogs.id)).limit(1);
    expect(log).toMatchObject({
      reason: "On leave",
      before: { assignee: "Farah" },
      after: { assignee: "Kiran" },
    });
  });
});

describe("planning a visit", () => {
  test("outside the contact hours it needs a reason (UAT-13)", async () => {
    const id = await newCase();
    const plan = (extra: Record<string, unknown>) =>
      as("Vani").post(`/api/cases/${id}/visits`, { assigneeId: p.Farah!.id, day: today, ...extra });
    expect(await status(plan({ timeFrom: "18:30", timeTo: "19:30" }))).toBe(400);
    expect(await status(plan({ timeFrom: "07:00" }))).toBe(400);
    expect(await status(plan({ timeFrom: "19:30", windowReason: "Borrower asked for after work" }))).toBe(
      200,
    );
    expect(await status(plan({ day: addDays(today, -1) }))).toBe(400);
    expect(await status(plan({ assigneeId: p.Feroz!.id }))).toBe(400);
    expect(
      await status(
        as("Boss").put("/api/cases/rules", {
          windowFrom: "09:00",
          windowTo: "08:00",
          mismatchMetres: 200,
          noticeDays: 0,
        }),
      ),
    ).toBe(400);
    expect(
      await status(
        as("Vani").put("/api/cases/rules", {
          windowFrom: "00:00",
          windowTo: "23:59",
          mismatchMetres: 200,
          noticeDays: 0,
        }),
      ),
    ).toBe(403);
  });

  test("rescheduling and cancelling need a reason and reach the person", async () => {
    const id = await newCase();
    const visit = await newVisit(id);
    const change = (body: Record<string, unknown>) =>
      as("Vani").patch(`/api/cases/visits/${visit}`, {
        assigneeId: p.Farah!.id,
        day: addDays(today, 1),
        ...body,
      });
    expect(await status(change({}))).toBe(400);
    expect(await status(change({ reason: "Borrower travelling" }))).toBe(200);
    expect(await message(start(visit))).toContain("planned for");
    expect(
      await status(
        as("Farah").patch(`/api/cases/visits/${visit}`, { assigneeId: p.Farah!.id, day: today, reason: "x" }),
      ),
    ).toBe(400);
    expect(await status(as("Vani").post(`/api/cases/visits/${visit}/cancel`, { reason: "Paid" }))).toBe(200);
    expect(await status(as("Vani").post(`/api/cases/visits/${visit}/cancel`, { reason: "Paid" }))).toBe(400);
  });
});

describe("at the door", () => {
  test("a normal visit, from start to the case's history (UAT-07)", async () => {
    const id = await newCase({ assigneeId: p.Farah!.id });
    const visit = await newVisit(id);
    expect(await status(start(visit, HOME, "", "Kiran"))).toBe(404);
    expect(await status(start(visit, HOME, "", "Vani"))).toBe(403); // her case, his visit
    expect(await status(submit(visit))).toBe(400); // not started
    expect(await status(start(visit))).toBe(200);
    expect(await status(start(visit))).toBe(200); // tapped twice
    expect((await detail(id)).case.stage).toBe("In Progress");
    expect(await status(submit(visit, { outcome: "" }))).toBe(400);
    expect(await status(submit(visit, { remark: " " }))).toBe(400);
    expect(await status(submit(visit, { pinHere: true }))).toBe(200);
    const d = await detail(id);
    expect(d.visits[0]).toMatchObject({ status: "completed", startCheck: "no_pin", startAccuracy: 12 });
    expect(d.case.pin).toEqual({ lat: HOME.lat, lng: HOME.lng });
    expect(d.events.map((e: { event: string }) => e.event)).toEqual([
      "Address Place Saved",
      "Visit Completed",
      "Stage Changed",
      "Visit Started",
      "Visit Scheduled",
      "Stage Changed",
      "Case Assigned",
      "Case Created",
    ]);
  });

  test("sent again after a lost connection it counts once; a different second answer is refused (VIS-08)", async () => {
    const visit = await newVisit(await newCase({ assigneeId: p.Farah!.id }));
    await start(visit);
    const promise = { amount: 5000, day: addDays(today, 3) };
    expect(await status(submit(visit, { promise }))).toBe(200);
    expect(await status(submit(visit, { promise }))).toBe(200);
    expect(await status(submit(visit, { clientId: "other", remark: "Changed my mind" }))).toBe(409);
    const [row] = await db.select().from(caseVisits).where(eq(caseVisits.id, visit));
    expect(row!.remark).toBe("Met at home.");
    const d = await detail(row!.caseId);
    expect(d.payments).toHaveLength(1);
    expect(d.followUps).toHaveLength(1); // made by itself for the promised day
  });

  test("an unsuccessful visit needs a reason (UAT-08)", async () => {
    const visit = await newVisit(await newCase());
    await start(visit);
    const fail = (body: Record<string, unknown>) =>
      submit(visit, { status: "unsuccessful", outcome: "", remark: "", ...body });
    expect(await status(fail({}))).toBe(400);
    expect(await status(fail({ failReason: "Other" }))).toBe(400); // and says what
    expect(await status(fail({ failReason: "Address not found" }))).toBe(200);
  });

  test("being elsewhere, weak GPS and no GPS ask for a reason and never block (BR-06)", async () => {
    const id = await newCase();
    await as("Vani").json("PUT", `/api/cases/${id}/pin`, { pin: { lat: HOME.lat, lng: HOME.lng } });
    for (const [fix, check, says] of [
      [AWAY, "far", "300 m from"],
      [{ ...HOME, accuracy: 800 }, "weak", "weak"],
      [null, "none", "could not be fetched"],
    ] as const) {
      const visit = await newVisit(id);
      const asked = await start(visit, fix);
      expect(asked.status).toBe(409);
      const { error } = await asked.json();
      expect(error.concerns.join()).toContain(says);
      expect(await status(start(visit, fix, "Met them at their shop"))).toBe(200);
      const [row] = await db.select().from(caseVisits).where(eq(caseVisits.id, visit));
      expect(row).toMatchObject({ startCheck: check, startReason: "Met them at their shop" });
      expect(await status(submit(visit, { at: fix }))).toBe(200);
    }
    const near = await newVisit(id);
    expect(await status(start(near, { ...HOME, accuracy: 30 }))).toBe(200);
    const bad = await newVisit(id, { assigneeId: p.Kiran!.id });
    expect(await status(start(bad, { lat: 91, lng: 0, accuracy: 5 }, "", "Kiran"))).toBe(400);
    expect(await status(start(bad, { lat: 0, lng: 0, accuracy: 5 }, "", "Kiran"))).toBe(400);
  });

  test("after hours it needs a reason, unless that was agreed when it was planned", async () => {
    const id = await newCase();
    const plain = await newVisit(id);
    const agreed = await newVisit(id, {
      timeFrom: "19:30",
      windowReason: "Asked for after work",
      assigneeId: p.Kiran!.id,
    });
    clock.now = () => at("19:45");
    const { error } = await (await start(plain)).json();
    expect(error.concerns[0]).toContain("08:00 to 19:00");
    expect(await status(start(agreed, HOME, "", "Kiran"))).toBe(200);
  });

  test("a pause stops visits until it ends, and only one visit runs at a time", async () => {
    const id = await newCase({ assigneeId: p.Farah!.id });
    const visit = await newVisit(id);
    await as("Farah").json("PUT", `/api/cases/${id}/pause`, {
      until: addDays(today, 3),
      reason: "Death in the family",
    });
    expect(await message(start(visit, HOME, "please"))).toContain("Death in the family");
    expect(
      await status(as("Vani").post(`/api/cases/${id}/visits`, { assigneeId: p.Farah!.id, day: today })),
    ).toBe(400);
    await as("Vani").json("PUT", `/api/cases/${id}/pause`, { until: null, reason: "" });
    expect(await status(start(visit))).toBe(200);
    expect(await message(start(await newVisit(await newCase())))).toContain("Finish your visit for C-000001");
  });

  test("the first visit can wait for the borrower to be told", async () => {
    await as("Boss").json("PUT", "/api/cases/rules", {
      windowFrom: "08:00",
      windowTo: "19:00",
      mismatchMetres: 200,
      noticeDays: 1,
    });
    const id = await newCase();
    const visit = await newVisit(id);
    expect(await message(start(visit, HOME, "let me in"))).toContain("must be told");
    await as("Vani").json("PATCH", `/api/cases/${id}`, { noticeOn: today });
    expect(await status(start(visit))).toBe(400); // not a full day yet
    await as("Vani").json("PATCH", `/api/cases/${id}`, { noticeOn: addDays(today, -1) });
    expect(await status(start(visit))).toBe(200);
  });

  test("a correction keeps what was there, and nobody corrects their own (UAT-11)", async () => {
    const id = await newCase({ assigneeId: p.Farah!.id });
    const visit = await newVisit(id);
    await start(visit);
    await submit(visit);
    const correct = (who: string, body: Record<string, unknown> = {}) =>
      as(who).post(`/api/cases/visits/${visit}/correct`, {
        outcome: "Payment Reported",
        remark: "They showed a receipt.",
        reason: "Wrong outcome chosen",
        ...body,
      });
    expect(await status(correct("Farah"))).toBe(400);
    expect(await status(correct("Vani", { reason: "" }))).toBe(400);
    expect(await status(correct("Vani"))).toBe(200);
    const [log] = await db.select().from(activityLogs).orderBy(desc(activityLogs.id)).limit(1);
    expect(log).toMatchObject({
      action: "Visit Corrected",
      userName: "Vani",
      reason: "Wrong outcome chosen",
      before: { result: "Borrower Contacted", remark: "Met at home." },
      after: { result: "Payment Reported", remark: "They showed a receipt." },
    });
    const [event] = await db.select().from(caseEvents).limit(1);
    const gone = db.delete(caseEvents).where(eq(caseEvents.id, event!.id));
    expect(
      await gone.then(
        () => "deleted",
        (e) => String(e.cause ?? e),
      ),
    ).toContain("cannot be changed");
  });

  test("an outcome about money says how much, and whether it was all of it", async () => {
    const id = await newCase({ assigneeId: p.Farah!.id });
    const visit = await newVisit(id);
    await start(visit);
    const paid = (over: object = {}) => ({
      outcome: "Payment Reported",
      paid: { amount: 20_000, extent: "partial", day: today, reference: "UTR 412345678901", ...over },
    });
    const fields = async (body: Record<string, unknown>) => {
      const res = await submit(visit, body);
      return [res.status, Object.keys((await res.json()).error?.fields ?? {})];
    };
    expect(await fields({ outcome: "Payment Reported" })).toEqual([400, ["paidAmount"]]);
    expect(await fields({ outcome: "Payment Commitment Recorded" })).toEqual([400, ["promiseAmount"]]);
    expect(await fields(paid({ amount: 0 }))).toEqual([400, ["paidAmount"]]);
    // All of the 50,000 due is not a part of it.
    expect(await fields(paid({ amount: 50_000 }))).toEqual([400, ["paidAmount"]]);
    expect(await fields(paid({ extent: "some" }))).toEqual([400, ["paid.extent"]]);
    expect(await status(submit(visit, paid()))).toBe(200);
    const d = await detail(id);
    expect(d.payments[0]).toMatchObject({
      kind: "reported",
      amount: 20_000,
      extent: "partial",
      visitId: visit,
    });
    expect(d.events.map((e: { detail: string }) => e.detail)).toContainEqual(
      expect.stringContaining("₹20,000 on"),
    );
    // On the case itself, the same question.
    await as("Vani").json("POST", `/api/cases/${id}/payments`, {
      kind: "reported",
      amount: 30_000,
      extent: "full",
      day: today,
    });
    expect((await detail(id)).payments[0]).toMatchObject({ amount: 30_000, extent: "full" });
  });

  test("the visit shows what was promised, paid and said before", async () => {
    const id = await newCase({ assigneeId: p.Farah!.id });
    const first = await newVisit(id);
    await start(first);
    await submit(first, {
      outcome: "Payment Commitment Recorded",
      remark: "Will pay after the harvest.",
      promise: { amount: 8000, day: addDays(today, 5) },
    });
    const second = await newVisit(id, { assigneeId: p.Kiran!.id });
    const seen = await as("Kiran").json("GET", `/api/cases/visits/${second}`);
    expect(seen.case).toMatchObject({ number: "C-000001", amountDue: 50_000 });
    expect(seen.payments).toMatchObject([{ kind: "promise", amount: 8000, status: "open" }]);
    expect(seen.past[0]).toMatchObject({
      outcome: "Payment Commitment Recorded",
      remark: "Will pay after the harvest.",
      assigneeName: "Farah",
    });
    // Once their visit is over and the case isn't theirs, it is no longer theirs to see.
    await start(second, HOME, "", "Kiran");
    await submit(second, { clientId: "c2" }, "Kiran");
    const after = await as("Kiran").json("GET", `/api/cases/visits/${second}`);
    expect([after.payments, after.borrower.phone, after.can.photo]).toEqual([[], null, false]);
  });

  test("a photo of the borrower, for the people working on the case", async () => {
    const id = await newCase({ assigneeId: p.Farah!.id });
    const path = `/api/cases/${id}/borrower-photo`;
    const send = (who: string, bytes = [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]) => {
      const form = new FormData();
      form.set("photo", new File([new Uint8Array(bytes)], "x.jpg"));
      return as(who).post(path, form);
    };
    expect(await status(as("Farah").get(path))).toBe(404);
    expect(await status(send("Farah", [1, 2, 3, 4, 5]))).toBe(400); // not a picture
    expect(await status(send("Kiran"))).toBe(404);
    expect(await status(send("Audra"))).toBe(400); // sees the case, does not work on it
    expect(await status(send("Farah"))).toBe(200);
    const [b] = await db.select().from(borrowers);
    expect(storage.exists(`borrowers/${b!.photo}`)).toBe(true);
    const got = await as("Vani").get(path);
    expect([got.status, got.headers.get("cache-control")]).toEqual([200, "private, no-store"]);
    expect(await status(as("Kiran").get(path))).toBe(404);
    const visit = await newVisit(id, { assigneeId: p.Kiran!.id });
    const seen = await as("Kiran").json("GET", `/api/cases/visits/${visit}`);
    expect([seen.borrower.photo, seen.can.photo]).toEqual([b!.photo, true]);
    expect(await status(as("Kiran").get(path))).toBe(200); // while they have a visit there
    // A new one takes the place of the old, and neither stays behind.
    // Files go just after the change is saved.
    const gone = async (file: string) => {
      for (let i = 0; i < 40 && storage.exists(`borrowers/${file}`); i += 1) await Bun.sleep(25);
      expect(storage.exists(`borrowers/${file}`)).toBe(false);
    };
    expect(await status(send("Vani"))).toBe(200);
    await gone(b!.photo!);
    const next = (await db.select().from(borrowers))[0]!.photo!;
    expect(await status(as("Vani").delete(path))).toBe(200);
    await gone(next);
    expect((await detail(id)).case.photo).toBeNull();
    const events = (await detail(id)).events.map((e: { event: string }) => e.event);
    for (const e of ["Added", "Changed", "Removed"]) expect(events).toContain(`Borrower Photo ${e}`);
  });

  test("distance", () => {
    expect(metresBetween(HOME, AWAY)).toBe(300);
    expect(checkPlace(AWAY, HOME, 300).check).toBe("match");
    expect(checkPlace({ ...AWAY, accuracy: 90 }, HOME, 220).check).toBe("match"); // within its own error
    expect(checkPlace(HOME, null, 200)).toEqual({ check: "no_pin", metres: null });
  });
});

describe("a visit of one's own", () => {
  const add = (who: string, id: number, extra: Record<string, unknown> = {}) =>
    as(who).post(`/api/cases/${id}/visits`, { assigneeId: p[who]!.id, day: today, ...extra });

  test("field staff add visits for themselves, on their own cases only", async () => {
    const id = await newCase({ assigneeId: p.Farah!.id });
    const res = await add("Farah", id);
    expect(res.status).toBe(200);
    const { id: visit } = await res.json();
    expect(await status(start(visit))).toBe(200);
    // Twice on one day is a slip: they are shown the one they have.
    const again = await add("Farah", id);
    expect([again.status, (await again.json()).error.visitId]).toEqual([409, visit]);
    expect(await status(add("Farah", id, { assigneeId: p.Kiran!.id, day: addDays(today, 1) }))).toBe(400);
    expect(await status(add("Kiran", id))).toBe(404);
    expect(await status(add("Audra", id))).toBe(400);
    const told = await db.select().from(notifications).where(eq(notifications.userId, p.Vani!.id));
    expect(told.map((t) => t.title)).toContain("Farah added a visit for C-000001");
    expect((await detail(id)).events.map((e: { event: string }) => e.event)).toContain("Visit Added");
  });

  test("a pause, a finished case and past days still hold", async () => {
    const id = await newCase({ assigneeId: p.Farah!.id });
    expect(await status(add("Farah", id, { day: addDays(today, -1) }))).toBe(400);
    await as("Vani").json("PUT", `/api/cases/${id}/pause`, { until: addDays(today, 2), reason: "Wedding" });
    expect(await message(add("Farah", id))).toContain("Wedding");
  });
});

describe("photos as proof", () => {
  const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
  const snap = (visit: number, who = "Farah", bytes: Uint8Array<ArrayBuffer> = JPEG) => {
    const form = new FormData();
    form.set("photo", new File([bytes], "visit.jpg"));
    return as(who).post(`/api/cases/visits/${visit}/photos`, form as never);
  };
  const photos = async (visit: number, who = "Vani") =>
    (await as(who).json("GET", `/api/cases/visits/${visit}`)).photos as Array<{ id: number }>;

  test("only during the visit, only by the person making it, and fixed afterwards", async () => {
    const id = await newCase({ assigneeId: p.Farah!.id });
    const visit = await newVisit(id);
    expect(await status(snap(visit))).toBe(400); // not started
    await start(visit);
    expect(await status(snap(visit, "Vani"))).toBe(403);
    expect(await status(snap(visit, "Kiran"))).toBe(404);
    expect(await status(snap(visit, "Farah", new TextEncoder().encode("<svg>")))).toBe(400);
    expect(await status(snap(visit))).toBe(200);
    expect(await status(snap(visit))).toBe(200);
    const [first, second] = await photos(visit);
    const path = (photo: number) => `/api/cases/visits/${visit}/photos/${photo}`;
    expect(await status(as("Farah").delete(path(first!.id)))).toBe(200);
    expect(await status(submit(visit))).toBe(200);

    expect(await status(snap(visit))).toBe(400);
    expect(await status(as("Farah").delete(path(second!.id)))).toBe(400);
    const seen = await as("Vani").get(path(second!.id));
    expect([seen.status, seen.headers.get("cache-control")]).toEqual([200, "private, no-store"]);
    for (const who of ["Kiran", "Sana", "Feroz"])
      expect(await status(as(who).get(path(second!.id)))).toBe(404);
    const d = await detail(id);
    expect(d.visits[0].photos).toBe(1);
    expect(d.events.find((e: { event: string }) => e.event === "Visit Completed").detail).toContain(
      "1 photo",
    );
  }, 30_000);

  test("another visit's number does not open the photo", async () => {
    const mine = await newVisit(await newCase({ assigneeId: p.Farah!.id }));
    await start(mine);
    await snap(mine);
    const [photo] = await photos(mine);
    const other = await newVisit(await newCase({ assigneeId: p.Kiran!.id }), { assigneeId: p.Kiran!.id });
    expect(await status(as("Kiran").get(`/api/cases/visits/${other}/photos/${photo!.id}`))).toBe(404);
  }, 30_000);

  test("when the company asks for one, a missing photo needs a reason", async () => {
    await as("Boss").json("PUT", "/api/cases/rules", {
      windowFrom: "08:00",
      windowTo: "19:00",
      mismatchMetres: 200,
      noticeDays: 0,
      photo: true,
    });
    const id = await newCase({ assigneeId: p.Farah!.id });
    const visit = await newVisit(id);
    await start(visit);
    expect(await message(submit(visit))).toContain("Take a photo");
    expect(await status(submit(visit, { photoReason: "The family asked me not to" }))).toBe(200);
    const [row] = await db.select().from(caseVisits).where(eq(caseVisits.id, visit));
    expect(row!.photoReason).toBe("The family asked me not to");
    const next = await newVisit(id);
    await start(next);
    await snap(next);
    expect(await status(submit(next))).toBe(200);
    const bare = await newVisit(id);
    await start(bare, null, "No signal");
    expect(await status(submit(bare, { at: null, photoReason: "Camera broke" }))).toBe(200);
    const told = (who: string) =>
      db
        .select()
        .from(notifications)
        .where(and(eq(notifications.userId, p[who]!.id), eq(notifications.kind, "case_result")))
        .orderBy(notifications.id);
    const rows = await told("Vani");
    expect(rows.map((n) => n.title)).toEqual([
      "C-000001: visit completed, no photo",
      "C-000001: visit completed",
      "C-000001: visit completed, no photo or location",
    ]);
    expect(rows[2]!.body).not.toContain("Camera broke"); // it shows on lock screens
    // Nobody in charge of the case: the company's managers hear about it instead.
    await db.update(cases).set({ managerId: null }).where(eq(cases.id, id));
    const last = await newVisit(id);
    await start(last);
    expect(await status(submit(last, { photoReason: "Camera broke" }))).toBe(200);
    expect((await told("Boss")).map((n) => n.title)).toEqual(["C-000001: visit completed, no photo"]);
  }, 30_000);
});

describe("money is only written down (UAT-09)", () => {
  test("a reported payment waits for someone else to verify it", async () => {
    const id = await newCase({ assigneeId: p.Farah!.id });
    const pay = (who: string, extra: Record<string, unknown> = {}) =>
      as(who).post(`/api/cases/${id}/payments`, {
        kind: "reported",
        amount: 2000,
        day: today,
        reference: "UTR 412345678901",
        ...extra,
      });
    expect(await status(pay("Farah"))).toBe(200);
    expect(await status(pay("Farah", { amount: 0 }))).toBe(400);
    expect(await status(pay("Farah", { day: addDays(today, 1) }))).toBe(400);
    expect(await message(pay("Farah", { reference: "4111 1111 1111 1111" }))).toContain("card number");
    const [row] = (await detail(id)).payments;
    expect(row.status).toBe("unverified");
    const decide = (who: string, s: string, note = "") =>
      as(who).post(`/api/cases/payments/${row.id}/decide`, { status: s, note });
    expect(await status(decide("Farah", "verified"))).toBe(400);
    expect(await status(decide("Sana", "verified"))).toBe(404);
    expect(await status(decide("Vani", "kept"))).toBe(400);
    expect(await status(decide("Vani", "rejected"))).toBe(400); // say why
    expect(await status(decide("Vani", "verified"))).toBe(200);
    expect(await status(decide("Vani", "rejected", "x"))).toBe(400); // decided already
    await pay("Vani");
    const own = (await detail(id)).payments[0];
    expect(
      await status(as("Vani").post(`/api/cases/payments/${own.id}/decide`, { status: "verified" })),
    ).toBe(403);
  });
});

describe("follow-ups (UAT-10)", () => {
  test("are listed for their owner, shown overdue, and finished with a result", async () => {
    const id = await newCase({ assigneeId: p.Farah!.id });
    await as("Farah").json("POST", `/api/cases/${id}/followups`, { day: today, reason: "Call about papers" });
    const due = async (who: string) => (await as(who).json("GET", "/api/cases/followups")).items;
    expect(await due("Farah")).toHaveLength(1);
    expect(await due("Vani")).toHaveLength(1);
    expect(await due("Kiran")).toHaveLength(0);
    expect(await due("Sana")).toHaveLength(0);
    const f = (await due("Farah"))[0];
    expect(await status(as("Kiran").post(`/api/cases/followups/${f.id}/done`, { result: "x" }))).toBe(404);
    expect(
      await status(as("Farah").post(`/api/cases/followups/${f.id}/move`, { day: addDays(today, 1) })),
    ).toBe(400);
    expect(
      await status(
        as("Farah").post(`/api/cases/followups/${f.id}/move`, {
          day: addDays(today, 1),
          reason: "Asked for tomorrow",
        }),
      ),
    ).toBe(200);
    clock.now = () => at("11:00", addDays(today, 3));
    expect((await due("Farah"))[0].day).toBe(addDays(today, 1)); // overdue: still there
    expect(await status(as("Farah").post(`/api/cases/followups/${f.id}/done`, { result: "" }))).toBe(400);
    expect(
      await status(as("Farah").post(`/api/cases/followups/${f.id}/done`, { result: "Brought the papers" })),
    ).toBe(200);
    expect(await status(as("Farah").post(`/api/cases/followups/${f.id}/done`, { result: "again" }))).toBe(
      400,
    );
  });

  test("reminders go out once, in the morning, and managers hear what slipped", async () => {
    const id = await newCase({ assigneeId: p.Farah!.id });
    await as("Farah").json("POST", `/api/cases/${id}/followups`, { day: today, reason: "Call" });
    await newVisit(id);
    expect(await sendCaseReminders(at("08:30"))).toBe(0);
    expect(await sendCaseReminders(at("09:05"))).toBe(2);
    expect(await sendCaseReminders(at("12:00"))).toBe(0);
    const tomorrow = addDays(today, 1);
    expect(await sendCaseReminders(at("09:05", tomorrow))).toBe(3); // Farah; Vani twice
    const late = await db
      .select({ kind: notifications.kind })
      .from(notifications)
      .where(and(eq(notifications.userId, p.Vani!.id), eq(notifications.dueOn, tomorrow)));
    expect(late.map((l) => l.kind).sort()).toEqual(["case_followup_late", "case_visit_late"]);
  });
});

describe("finishing a case (BR-10)", () => {
  test("needs the permission, a reason and a note, and clears what was open", async () => {
    const id = await newCase({ assigneeId: p.Farah!.id });
    await newVisit(id);
    const move = (who: string, stage: string, extra: Record<string, unknown> = {}) =>
      as(who).post(`/api/cases/${id}/stage`, { stage, ...extra });
    const done = { reason: "Paid in full", note: "Bank confirmed by letter." };
    expect(await status(move("Farah", "Closed", done))).toBe(400);
    expect(await status(move("Farah", "Follow-up Required"))).toBe(200);
    expect(await status(move("Vani", "Closed", { note: "x" }))).toBe(400);
    expect(await status(move("Vani", "Closed", { reason: "Paid in full" }))).toBe(400);
    expect(await status(move("Vani", "Closed", done))).toBe(200);
    const d = await detail(id);
    expect(d.case).toMatchObject({ closeReason: "Paid in full", closeNote: "Bank confirmed by letter." });
    expect(d.visits[0].status).toBe("cancelled");
    expect(
      await status(as("Vani").post(`/api/cases/${id}/visits`, { assigneeId: p.Farah!.id, day: today })),
    ).toBe(400);
    // Out of the list unless asked for.
    expect((await as("Vani").json("GET", "/api/cases")).items).toHaveLength(0);
    expect((await as("Vani").json("GET", "/api/cases?stage=Closed")).items).toHaveLength(1);
    expect(await status(move("Farah", "In Progress", { note: "back" }))).toBe(400);
    expect(await status(move("Vani", "In Progress"))).toBe(400);
    expect(await status(move("Vani", "In Progress", { note: "Cheque returned" }))).toBe(200);
    expect((await detail(id)).case.closeReason).toBeNull();
  });

  test("a finished stage stays guarded even if the company opens it to all", async () => {
    const { case: setup } = await as("Boss").json("GET", "/api/customize");
    for (const s of setup.config.stages) s.restricted = false;
    await as("Boss").json("PUT", "/api/customize/records/case", setup);
    const id = await newCase({ assigneeId: p.Farah!.id });
    const res = as("Farah").post(`/api/cases/${id}/stage`, { stage: "Resolved", note: "done" });
    expect(await status(res)).toBe(400);
  });
});

describe("files", () => {
  const upload = async (who: string, name = "letter.pdf", type = "case") => {
    const form = new FormData();
    form.set("file", new File(["%PDF-1.4 test"], name));
    const res = await as(who).post(`/api/files/${type}`, form as never);
    return res.ok ? ((await res.json()).file as { id: number; name: string }) : res.status;
  };

  test("an attachment opens only for people who see the case", async () => {
    const id = await newCase({ assigneeId: p.Farah!.id });
    const file = (await upload("Vani")) as { id: number };
    expect(await status(as("Farah").get(`/api/files/${file.id}`))).toBe(404); // not attached yet
    expect(await status(as("Farah").post(`/api/cases/${id}/files`, { fileId: file.id }))).toBe(400); // not hers
    expect(await status(as("Vani").post(`/api/cases/${id}/files`, { fileId: file.id }))).toBe(200);
    const open = await as("Farah").get(`/api/files/${file.id}`);
    expect([
      open.status,
      open.headers.get("content-type"),
      open.headers.get("x-content-type-options"),
    ]).toEqual([200, "application/pdf", "nosniff"]);
    expect(await status(as("Kiran").get(`/api/files/${file.id}`))).toBe(404);
    expect(await upload("Vani", "page.html")).toBe(400);
    expect(await status(as("Farah").delete(`/api/cases/${id}/files/${file.id}`))).toBe(400);
    expect(await status(as("Vani").delete(`/api/cases/${id}/files/${file.id}`))).toBe(200);
  });

  test("a File field keeps one file, with its real name, and unused ones are cleared", async () => {
    const { case: setup } = await as("Boss").json("GET", "/api/customize");
    setup.config.fields.push({
      key: "new:1",
      label: "Letter",
      type: "file",
      section: "case",
      hint: "",
      required: true,
      hidden: false,
      inList: false,
      options: [],
    });
    const { config } = await as("Boss").json("PUT", "/api/customize/records/case", setup);
    const key = config.fields.find((f: { label: string }) => f.label === "Letter").key;
    const body = { lenderId: bank, borrowerName: "Z", phone: "9848000001", address: "a" };
    expect(await status(as("Vani").post("/api/cases", body))).toBe(400); // required
    const mine = (await upload("Vani")) as { id: number; name: string };
    const hers = (await upload("Sana")) as { id: number };
    expect(
      await status(as("Vani").post("/api/cases", { ...body, custom: { [key]: { id: hers.id, name: "x" } } })),
    ).toBe(400);
    const { id } = await as("Vani").json("POST", "/api/cases", {
      ...body,
      custom: { [key]: { id: mine.id, name: "<b>fake</b>" } },
    });
    expect((await detail(id)).values.custom[key]).toEqual({ id: mine.id, name: "letter.pdf" });
    // Saved again unchanged, then replaced.
    await as("Vani").json("PATCH", `/api/cases/${id}`, {
      custom: { [key]: { id: mine.id, name: "letter.pdf" } },
    });
    const next = (await upload("Vani", "new.pdf")) as { id: number };
    await as("Vani").json("PATCH", `/api/cases/${id}`, { custom: { [key]: { id: next.id, name: "" } } });
    expect(await status(as("Vani").get(`/api/files/${mine.id}`))).toBe(404);
    expect(await clearUnusedFiles(new Date(Date.now() + 2 * 86_400_000))).toBe(2); // the old one and Sana's
    expect((await db.select().from(recordFiles)).map((r) => r.id)).toEqual([next.id]);
  });
});

describe("the company's own setup", () => {
  test("its fields, required ones included, work on cases too", async () => {
    const { case: setup } = await as("Boss").json("GET", "/api/customize");
    setup.config.fields.push({
      key: "new:1",
      label: "Days overdue",
      type: "number",
      section: "case",
      hint: "",
      required: false,
      hidden: false,
      inList: true,
      options: [],
    });
    setup.config.fields.find((f: { key: string }) => f.key === "area").required = true;
    const { config } = await as("Boss").json("PUT", "/api/customize/records/case", setup);
    const key = config.fields.find((f: { label: string }) => f.label === "Days overdue").key;
    expect(
      await status(
        as("Vani").post("/api/cases", {
          lenderId: bank,
          borrowerName: "Q",
          phone: "9848000001",
          address: "a",
        }),
      ),
    ).toBe(400);
    const id = await newCase({ custom: { [key]: "90" } });
    expect((await as("Vani").json("GET", "/api/cases")).items[0].extra).toEqual({ [key]: 90 });
    await as("Vani").json("PATCH", `/api/cases/${id}`, { area: "Guntur", address: "New street" });
    const d = await detail(id);
    expect(d.values).toMatchObject({ area: "Guntur", amountDue: 50_000, custom: { [key]: 90 } });
  });

  test("a new address forgets the old place on the map", async () => {
    const id = await newCase();
    await as("Vani").json("PUT", `/api/cases/${id}/pin`, { pin: { lat: 16.5, lng: 80.6 } });
    await as("Vani").json("PATCH", `/api/cases/${id}`, { area: "Krishna" });
    expect((await detail(id)).case.pin).not.toBeNull();
    await as("Vani").json("PATCH", `/api/cases/${id}`, { address: "Moved away" });
    expect((await detail(id)).case.pin).toBeNull();
  });

  test("visits go to the case's address, and those still to be made follow it", async () => {
    const id = await newCase();
    const made = await newVisit(id, { address: "Somewhere typed by hand" });
    const planned = await newVisit(id, { assigneeId: p.Kiran!.id });
    const where = async (v: number) => (await as("Vani").json("GET", `/api/cases/visits/${v}`)).visit.address;
    expect(await where(made)).toBe("12-3, Benz Circle");
    await start(made);
    await as("Vani").json("PATCH", `/api/cases/${id}`, { address: "4-5, Moghalrajpuram" });
    expect([await where(made), await where(planned)]).toEqual(["12-3, Benz Circle", "4-5, Moghalrajpuram"]);
  });
});

describe("general tasks", () => {
  test("stay within someone's own branch", async () => {
    const { id } = await as("Vani")
      .json("POST", "/api/tasks", { title: "Print letters" })
      .then((r) => r.task ?? r);
    const give = (who: string) => as("Vani").patch(`/api/tasks/${id}`, { assigneeIds: [p[who]!.id] });
    expect(await message(give("Feroz"))).toContain("another branch");
    expect(await status(give("Farah"))).toBe(200);
  });
});

describe("the daily report", () => {
  test("is worked out from what each person recorded, and seen by their managers only", async () => {
    const id = await newCase({ assigneeId: p.Farah!.id });
    const visit = await newVisit(id);
    await start(visit);
    expect(await status(submit(visit))).toBe(200);
    await newVisit(id); // planned for today, not made
    const pay = (body: Record<string, unknown>) =>
      as("Farah").json("POST", `/api/cases/${id}/payments`, body);
    await pay({ kind: "reported", amount: 2000, day: today, extent: "partial", reference: "UTR 1" });
    await pay({ kind: "promise", amount: 5000, day: addDays(today, 2) });
    const paid = (await detail(id)).payments.find((x: { kind: string }) => x.kind === "reported");
    await as("Vani").json("POST", `/api/cases/payments/${paid.id}/decide`, { status: "verified" });
    await as("Farah").json("POST", `/api/cases/${id}/followups`, {
      day: addDays(today, 3),
      reason: "Call back",
    });
    const other = await newCase({ assigneeId: p.Farah!.id });
    await as("Vani").json("POST", `/api/cases/${other}/stage`, {
      stage: "Closed",
      reason: "Paid in full",
      note: "Bank confirmed.",
    });

    const mine = await as("Farah").json("GET", "/api/cases/daily/day");
    expect(mine.figures).toEqual({
      visits: 1,
      unsuccessful: 0,
      notMade: 1,
      collected: 2000,
      payments: 1,
      verified: 2000,
      promises: 1,
      promised: 5000,
      closed: 1,
      // Hers, and the one the promise set to check on it.
      followUps: 2,
    });
    expect(mine.visits.map((v: { status: string }) => v.status).sort()).toEqual(["completed", "scheduled"]);
    expect(mine.closed[0]).toMatchObject({ id: other, stage: "Closed" });
    expect(mine.editable).toBe(true);

    // Kiran works beside her and sees only his own; Feroz's manager does not see her.
    expect(await status(as("Kiran").get(`/api/cases/daily/day?userId=${p.Farah!.id}`))).toBe(403);
    expect(await status(as("Farah").get("/api/cases/daily/team"))).toBe(403);
    const team = await as("Vani").json("GET", "/api/cases/daily/team");
    expect(team.people.map((x: { name: string }) => x.name)).toEqual(["Farah"]);
    expect(team.notSubmitted).toEqual([{ id: p.Farah!.id, name: "Farah" }]);
    expect((await as("Sana").json("GET", "/api/cases/daily/team")).people).toEqual([]);
    expect((await as("Vani").json("GET", `/api/cases/daily/day?userId=${p.Farah!.id}`)).figures.visits).toBe(
      1,
    );

    // Her note is the same one Team Work shows.
    await as("Farah").json("PUT", "/api/cases/daily/day/report", { done: "One visit, part payment." });
    const after = await as("Vani").json("GET", "/api/cases/daily/team");
    expect([after.notSubmitted, after.people[0].report.done]).toEqual([[], "One visit, part payment."]);

    const range = await as("Vani").json(
      "GET",
      `/api/cases/daily/range?from=${addDays(today, -6)}&to=${today}`,
    );
    expect(range.totals).toMatchObject({ visits: 1, collected: 2000, closed: 1 });
    expect(range.people[0]).toMatchObject({ name: "Farah", notes: 1 });
    expect(
      await status(as("Vani").get(`/api/cases/daily/range?from=${addDays(today, -100)}&to=${today}`)),
    ).toBe(400);
    const book = await as("Vani").get(`/api/cases/daily/range.xlsx?from=${today}&to=${today}`);
    expect([book.status, book.headers.get("content-type")]).toEqual([
      200,
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ]);
    expect(await status(as("Farah").get("/api/cases/daily/range.xlsx"))).toBe(403);
  }, 30_000);

  test("the evening reminder and the managers' line", async () => {
    await db.update(attendanceSettings).set({ workingDays: [0, 1, 2, 3, 4, 5, 6] });
    await db
      .insert(attendanceSettings)
      .values({ id: 1, workingDays: [0, 1, 2, 3, 4, 5, 6] })
      .onConflictDoNothing();
    const id = await newCase({ assigneeId: p.Farah!.id, amountDue: 200_000 });
    const visit = await newVisit(id);
    await start(visit);
    await submit(visit);
    await as("Farah").json("POST", `/api/cases/${id}/payments`, {
      kind: "reported",
      amount: 185000,
      day: today,
      reference: "UTR 2",
    });
    expect(await sendRecoveryReminders(at("18:00"))).toBe(0);
    expect(await sendRecoveryReminders(at("18:35"))).toBe(1);
    expect(await sendRecoveryReminders(at("19:00"))).toBe(0);
    // The Administrator, and Vani, who manages the cases of Farah's branch.
    expect(await sendRecoveryDigest(at("20:05"))).toBe(2);
    const [line] = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, p.Boss!.id), eq(notifications.kind, "recovery_digest")));
    expect(line!.title).toBe("Today: 0 of 1 reports in · 1 visit · ₹1,85,000 reported");
  });
});
