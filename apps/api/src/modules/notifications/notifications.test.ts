import { beforeEach, describe, expect, test } from "bun:test";
import { addDays, todayIst } from "@crm/shared/time";
import { db } from "../../db/client";
import { chatMessages, notifications, workTaskAssignees, workTasks } from "../../db/schema";
import { client, endedAs, makeUser, resetDb } from "../../test/helpers";
import { checkDueTasks, resetDueCheck } from "./service";

beforeEach(async () => {
  await resetDb();
  resetDueCheck();
});

async function task(title: string, dueDate: string, assignee: number, status = "To Do") {
  const [row] = await db
    .insert(workTasks)
    .values({ title, dueDate, status, closedAs: endedAs(status) })
    .returning();
  await db.insert(workTaskAssignees).values({ taskId: row!.id, userId: assignee });
  return row!;
}

describe("due-date notifications (SPEC 13.3, Flask test 21)", () => {
  test("once per task and due date; nothing for tasks more than 3 days overdue or complete", async () => {
    const u = await makeUser("telecaller");
    const today = todayIst();
    await task("tomorrow", addDays(today, 1), u.id);
    await task("today", today, u.id);
    await task("two days late", addDays(today, -2), u.id);
    await task("ancient", addDays(today, -10), u.id);
    await task("done", today, u.id, "Complete");

    expect(await checkDueTasks(u.id)).toBe(3);
    expect(await checkDueTasks(u.id, true)).toBe(0); // forced re-run makes nothing new
    const rows = await db.select().from(notifications);
    expect(rows.map((r) => r.kind).sort()).toEqual(["task_due", "task_due_soon", "task_overdue"]);
    expect(rows.find((r) => r.kind === "task_due_soon")!.title).toBe("Due tomorrow");
    expect(rows.find((r) => r.kind === "task_overdue")!.title).toMatch(
      /^Overdue since \d{1,2} [A-Z][a-z]{2}$/,
    );
  });
});

describe("live state (SPEC 13.4)", () => {
  test("counts and cursors; all = chat + tasks", async () => {
    const a = await makeUser("manager");
    const b = await makeUser("telecaller");
    await db.insert(chatMessages).values([
      { senderId: b.id, recipientId: a.id, body: "hello", clientId: "c1" },
      { senderId: b.id, recipientId: a.id, body: "again", clientId: "c2" },
    ]);
    await db.insert(notifications).values({ userId: a.id, kind: "task_assigned", title: "x" });
    const fresh = await client(a).json("GET", "/api/live/state");
    expect(fresh.chat).toBe(2);
    expect(fresh.tasks).toBe(1);
    expect(fresh.all).toBe(3);
    expect(fresh.chats).toHaveLength(0); // a cursor below zero returns counts only
    const since = await client(a).json("GET", "/api/live/state?chat_after=0&note_after=0");
    expect(since.chats.map((c: { body: string }) => c.body)).toEqual(["hello", "again"]);
    expect(since.notes).toHaveLength(1);
    expect((await client().get("/api/live/state")).status).toBe(401);
  });
});
