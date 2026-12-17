// Tasks on cases and strict task rules: who may reassign, move, cancel and reopen, the reason it takes, and
// who hears about it (TSK-01 to TSK-05, REP-03, UAT-06). Also the last place each person fetched.
import { beforeEach, describe, expect, test } from "bun:test";
import { ROLE_TEMPLATES } from "@crm/shared/access";
import { addDays, istToDate, todayIst } from "@crm/shared/time";
import { eq } from "drizzle-orm";
import { db } from "../../db/client";
import { attendancePunches, caseEvents, notifications, users, workTasks } from "../../db/schema";
import { client, makeUser, resetDb, type TestUser } from "../../test/helpers";
import { sendCaseReminders } from "../cases/jobs";
import { checkDueTasks, resetDueCheck } from "../notifications/service";

const p: Record<string, TestUser> = {};
const today = todayIst();
const later = addDays(today, 3);
let caseId = 0;
const as = (name: string) => client(p[name]!);
const status = async (r: Promise<Response>) => (await r).status;
const notes = async (name: string) =>
  (await db.select().from(notifications).where(eq(notifications.userId, p[name]!.id))).map((n) => [
    n.title,
    n.body,
  ]);
const events = async () =>
  (await db.select().from(caseEvents).where(eq(caseEvents.caseId, caseId))).map((e) => e.event);

beforeEach(async () => {
  await resetDb();
  resetDueCheck();
  p.Boss = await makeUser("manager", "Boss");
  const boss = as("Boss");
  const role: Record<string, number> = {};
  for (const t of ROLE_TEMPLATES)
    role[t.name] = (await boss.json("POST", "/api/roles", { ...t, level: "telecaller" })).role.id;
  const branch: Record<string, number> = {};
  for (const name of ["North", "South"])
    branch[name] = (await boss.json("POST", "/api/branches", { name, region: name, address: "" })).id;
  for (const [name, where, r] of [
    ["Vani", "North", "Branch Manager"],
    ["Farah", "North", "Field Executive"],
    ["Kiran", "North", "Field Executive"],
    ["Sana", "South", "Branch Manager"],
  ] as const) {
    p[name] = await makeUser("telecaller", name);
    await db.update(users).set({ branchId: branch[where]! }).where(eq(users.id, p[name]!.id));
    await boss.json("PUT", `/api/roles/users/${p[name]!.id}`, { roleIds: [role[r]] });
  }
  const lenderId = (await boss.json("POST", "/api/cases/lenders", { name: "Bank" })).id;
  caseId = (
    await as("Vani").json("POST", "/api/cases", {
      lenderId,
      borrowerName: "Secret Borrower",
      address: "Main Road",
      assigneeId: p.Vani!.id,
    })
  ).id;
});

const onCase = async (extra: Record<string, unknown> = {}) =>
  (
    await as("Vani").json("POST", "/api/tasks", {
      title: "Collect papers from Secret Borrower",
      caseId,
      dueDate: today,
      assigneeIds: [p.Farah!.id],
      ...extra,
    })
  ).task;

describe("a task on a case", () => {
  test("is linked, shown on the case and told by the case number only", async () => {
    const t = await onCase({ priority: "High", description: "Ask for the originals" });
    expect(t).toMatchObject({ caseId, caseNumber: "C-000001", controlled: true, priority: "High" });
    const d = await as("Vani").json("GET", `/api/cases/${caseId}`);
    expect(d.tasks.map((x: { id: number }) => x.id)).toEqual([t.id]);
    expect(await events()).toContain("Task Added");
    const told = JSON.stringify(await notes("Farah"));
    expect(told).toContain("Task on C-000001");
    expect(told).not.toContain("Secret");
    await as("Vani").post(`/api/tasks/${t.id}/comments`, { body: "Secret Borrower is out" });
    await checkDueTasks(p.Farah!.id, true);
    expect(JSON.stringify(await notes("Farah"))).not.toContain("Secret");
  });

  test("opens the case to whoever has it, only while it is open, and to nobody else", async () => {
    expect(await status(as("Farah").get(`/api/cases/${caseId}`))).toBe(404);
    const t = await onCase();
    expect(await status(as("Farah").get(`/api/cases/${caseId}`))).toBe(200);
    for (const who of ["Kiran", "Sana"]) {
      expect(await status(as(who).get(`/api/cases/${caseId}`))).toBe(404);
      expect(await status(as(who).get(`/api/tasks/${t.id}`))).toBe(404);
      expect(JSON.stringify(await as(who).json("GET", "/api/tasks"))).not.toContain("Secret");
    }
    await as("Farah").json("POST", `/api/tasks/${t.id}/status`, { status: "Complete" });
    expect(await status(as("Farah").get(`/api/cases/${caseId}`))).toBe(404);
  });

  test("can't be used to reach or share someone else's case", async () => {
    const body = { title: "Peek", caseId, assigneeIds: [] };
    expect(await status(as("Kiran").post("/api/tasks", body))).toBe(404);
    expect(await status(as("Sana").post("/api/tasks", body))).toBe(404);
    const own = (await as("Kiran").json("POST", "/api/tasks", { title: "Mine" })).task;
    expect(await status(as("Kiran").patch(`/api/tasks/${own.id}`, { caseId }))).toBe(404);
    // Farah works on it, but may not bring Kiran in.
    await onCase();
    expect(await status(as("Farah").post("/api/tasks", { ...body, assigneeIds: [p.Kiran!.id] }))).toBe(400);
    const hers = (await as("Farah").json("POST", "/api/tasks", { ...body, assigneeIds: [p.Farah!.id] })).task;
    expect(
      await status(as("Farah").patch(`/api/tasks/${hers.id}`, { assigneeIds: [p.Kiran!.id], reason: "x" })),
    ).toBe(400);
    // Nor link a task Kiran already has.
    const shared = (
      await as("Farah").json("POST", "/api/tasks", { title: "Shared", assigneeIds: [p.Kiran!.id] })
    ).task;
    expect(await status(as("Farah").patch(`/api/tasks/${shared.id}`, { caseId }))).toBe(400);
  });

  test("goes with the case, and is cancelled when the case is finished", async () => {
    const t = await onCase();
    await as("Vani").json("POST", `/api/cases/${caseId}/assign`, { assigneeId: p.Farah!.id, reason: "x" });
    await as("Vani").json("POST", `/api/cases/${caseId}/assign`, { assigneeId: p.Kiran!.id, reason: "Busy" });
    const moved = (await as("Vani").json("GET", `/api/tasks/${t.id}`)).task;
    expect(moved.assignees.map((a: { name: string }) => a.name)).toEqual(["Kiran"]);
    await as("Vani").json("POST", `/api/cases/${caseId}/stage`, {
      stage: "Closed",
      reason: "Paid in full",
      note: "Done",
    });
    const [row] = await db.select().from(workTasks).where(eq(workTasks.id, t.id));
    expect(row).toMatchObject({ status: "Cancelled", closeReason: "The case was finished" });
  });
});

describe("changing a controlled task (TSK-02, TSK-03, UAT-06)", () => {
  test("reassigning needs a reason and tells both people", async () => {
    const t = await onCase();
    const give = { assigneeIds: [p.Kiran!.id] };
    expect(await status(as("Vani").patch(`/api/tasks/${t.id}`, give))).toBe(400);
    expect(await status(as("Farah").patch(`/api/tasks/${t.id}`, { ...give, reason: "No" }))).toBe(403);
    await as("Vani").json("PATCH", `/api/tasks/${t.id}`, { ...give, reason: "Farah is on leave" });
    const [title, body] = (await notes("Farah")).at(-1)!;
    expect(title).toBe("A task of yours went to Kiran");
    expect(body).toContain("Farah is on leave");
    expect((await notes("Kiran")).at(-1)![1]).toContain("Due ");
    expect(await events()).toContain("Task Reassigned");
    const log = JSON.stringify(await as("Boss").json("GET", "/api/activity"));
    expect(log).toContain("Farah → Kiran");
    expect(log).toContain("Farah is on leave");
  });

  test("moving needs a reason, by any route, and is remembered", async () => {
    const t = await onCase();
    const drag = { startDate: "", dueDate: later };
    expect(await status(as("Vani").post(`/api/tasks/${t.id}/dates`, drag))).toBe(400);
    expect(await status(as("Vani").patch(`/api/tasks/${t.id}`, { dueDate: later }))).toBe(400);
    expect(await status(as("Farah").post(`/api/tasks/${t.id}/dates`, { ...drag, reason: "x" }))).toBe(403);
    await as("Vani").json("POST", `/api/tasks/${t.id}/dates`, { ...drag, reason: "Bank holiday" });
    const { task } = await as("Farah").json("GET", `/api/tasks/${t.id}`);
    expect(task).toMatchObject({ dueDate: later, movedFrom: today, moveReason: "Bank holiday" });
    expect((await notes("Farah")).at(-1)![0]).toBe("A task of yours was moved");
    expect(await status(as("Farah").patch(`/api/tasks/${t.id}`, { priority: "Low" }))).toBe(403);
  });

  test("only whoever looks after it cancels or reopens it", async () => {
    const t = await onCase();
    const set = (who: string, s: string, reason?: string) =>
      as(who).post(`/api/tasks/${t.id}/status`, { status: s, reason });
    expect(await status(set("Farah", "In Progress"))).toBe(200);
    expect(await status(set("Farah", "Cancelled", "Don't want to"))).toBe(403);
    expect(await status(set("Farah", "Unsuccessful"))).toBe(400);
    expect(await status(set("Farah", "Unsuccessful", "Nobody home"))).toBe(200);
    expect((await notes("Vani")).at(-1)![0]).toBe("A task could not be done");
    expect(await status(set("Farah", "To Do", "Again"))).toBe(403);
    expect(await status(set("Vani", "To Do"))).toBe(400);
    expect(await status(set("Vani", "To Do", "Try once more"))).toBe(200);
    expect((await notes("Farah")).at(-1)![0]).toBe("A task was reopened");
    expect(await status(set("Vani", "Cancelled"))).toBe(400);
    expect(await status(set("Vani", "Cancelled", "Paid already"))).toBe(200);
    expect((await notes("Farah")).at(-1)).toEqual(["A task was cancelled", "Task on C-000001. Paid already"]);
    expect(await events()).toEqual(
      expect.arrayContaining(["Task Unsuccessful", "Task Reopened", "Task Cancelled"]),
    );
  });

  test("other tasks stay free unless the company wants strict rules", async () => {
    const t = (
      await as("Boss").json("POST", "/api/tasks", {
        title: "Order chairs",
        dueDate: today,
        assigneeIds: [p.Farah!.id],
      })
    ).task;
    const free = as("Farah");
    await free.json("PATCH", `/api/tasks/${t.id}`, { dueDate: later });
    await free.json("POST", `/api/tasks/${t.id}/status`, { status: "Complete" });
    await free.json("POST", `/api/tasks/${t.id}/status`, { status: "To Do" });
    expect(await status(free.put("/api/customize/tasks", { strict: true }))).toBe(403);
    await as("Boss").json("PUT", "/api/customize/tasks", { strict: true });
    expect(await status(free.patch(`/api/tasks/${t.id}`, { dueDate: today, reason: "x" }))).toBe(403);
    await free.json("POST", `/api/tasks/${t.id}/status`, { status: "Complete" });
    expect(await status(free.post(`/api/tasks/${t.id}/status`, { status: "To Do", reason: "x" }))).toBe(403);
    // Vani looks after Farah's branch, so she may; Sana does not even see it.
    expect(
      await status(as("Vani").post(`/api/tasks/${t.id}/status`, { status: "To Do", reason: "Not finished" })),
    ).toBe(200);
    expect(await status(as("Sana").post(`/api/tasks/${t.id}/status`, { status: "Complete" }))).toBe(404);
  });
});

test("pending work lists tasks and moved visits, for the right people (REP-03)", async () => {
  const late = await onCase();
  await db
    .update(workTasks)
    .set({ dueDate: addDays(today, -2) })
    .where(eq(workTasks.id, late.id));
  const moved = await onCase();
  await as("Vani").json("PATCH", `/api/tasks/${moved.id}`, { dueDate: later, reason: "Holiday" });
  await onCase({ assigneeIds: [] });
  const failed = await onCase();
  await as("Vani").json("POST", `/api/tasks/${failed.id}/status`, {
    status: "Unsuccessful",
    reason: "Locked",
  });
  const visit = await as("Vani").json("POST", `/api/cases/${caseId}/visits`, {
    assigneeId: p.Farah!.id,
    day: today,
  });
  await as("Vani").json("PATCH", `/api/cases/visits/${visit.id}`, {
    assigneeId: p.Farah!.id,
    day: later,
    reason: "Rain",
  });
  const kinds = async (who: string, q = "") =>
    (await as(who).json("GET", `/api/reports/pending${q}`)).rows.map((r: { kind: string }) => r.kind);
  for (const who of ["Boss", "Vani"])
    expect(await kinds(who)).toEqual([
      "Task overdue",
      "Task not assigned",
      "Task unsuccessful",
      "Task given",
      "Visit planned",
    ]);
  expect((await kinds("Vani", "?status=moved")).sort()).toEqual(["Task moved", "Visit moved"]);
  expect(await kinds("Sana")).toEqual([]);
});

test("reminders follow the company's time and days (FUP-02)", async () => {
  const rules = { windowFrom: "08:00", windowTo: "19:00", mismatchMetres: 200, noticeDays: 0, photo: false };
  await as("Boss").json("PUT", "/api/cases/rules", { ...rules, remindAt: "07:30", remindDaysBefore: 2 });
  expect(
    await status(as("Boss").put("/api/cases/rules", { ...rules, remindAt: "25:00", remindDaysBefore: 2 })),
  ).toBe(400);
  const due = addDays(today, 2);
  await as("Vani").json("POST", `/api/cases/${caseId}/followups`, { day: due, reason: "Call" });
  const at = (day: string, time: string) => istToDate(day, `${time}:00`);
  expect(await sendCaseReminders(at(today, "07:00"))).toBe(0);
  expect(await sendCaseReminders(at(today, "07:35"))).toBe(1);
  expect(await sendCaseReminders(at(addDays(today, 1), "07:35"))).toBe(0);
  expect(await sendCaseReminders(at(due, "07:35"))).toBe(1);
});

test("managers see where their people last fetched a location; others see only their own punches", async () => {
  const punch = (who: string, at: Date, lat: number | null) =>
    db.insert(attendancePunches).values({
      userId: p[who]!.id,
      day: todayIst(at),
      kind: "in",
      at,
      lat,
      lng: lat && 80.6,
      accuracy: lat && 15,
    });
  await punch("Farah", new Date(Date.now() - 3 * 86_400_000), 16.1);
  await punch("Kiran", new Date(Date.now() - 2 * 86_400_000), 16.2);
  await punch("Kiran", new Date(), 16.3);
  await punch("Kiran", new Date(), null); // no reading, so it says nothing about where
  const { people } = await as("Vani").json("GET", "/api/locations");
  expect(people.map((x: any) => [x.name, x.last?.lat, x.last?.today])).toEqual([
    ["Kiran", 16.3, true],
    ["Farah", 16.1, false],
  ]);
  expect((await as("Sana").json("GET", "/api/locations")).people).toEqual([]);
  expect(await status(as("Farah").get("/api/locations"))).toBe(403);
  const mine = await as("Kiran").json("GET", `/api/attendance/punches?day=${today}`);
  expect(mine.punches).toHaveLength(2);
  expect(await status(as("Kiran").get(`/api/attendance/punches?day=${today}&userId=${p.Farah!.id}`))).toBe(
    403,
  );
});
