// Ports of the Flask task tests (tests/test_app.py 1-4, 9-12, 14-28) plus v2 rules (SPEC 12, 16).
import { beforeEach, describe, expect, test } from "bun:test";
import { addDays, todayIst } from "@crm/shared/time";
import { eq, sql } from "drizzle-orm";
import { db } from "../../db/client";
import {
  activityLogs,
  companies,
  notifications,
  projectActivities,
  projectMembers,
  projects,
  workTaskAssignees,
  workTaskEvents,
  workTaskFiles,
  workTaskLinks,
  workTasks,
  workTaskTags,
  workTaskTime,
} from "../../db/schema";
import { storage } from "../../lib/storage";
import { client, endedAs, makeUser, resetDb, type TestUser } from "../../test/helpers";
import { checkDueTasks, resetDueCheck } from "../notifications/service";
import { fileKey, fileTaskFiles, refileProjectTaskFiles } from "./files";
import {
  folderName,
  ganttLayout,
  ganttSavePayload,
  groupFeed,
  linkifyParts,
  nextOccurrence,
  nextRepeatDate,
  normalizeTags,
  periodRange,
  scopeTasks,
  taskMoments,
  wallMs,
} from "./logic";

beforeEach(async () => {
  await resetDb();
  resetDueCheck();
});

async function makeProject(
  owner: TestUser,
  members: TestUser[] = [],
  name = "Project",
  extra: Partial<typeof projects.$inferInsert> = {},
) {
  const [p] = await db
    .insert(projects)
    .values({ name, projectManagerId: owner.id, status: "Planning", priority: "Medium", ...extra })
    .returning();
  for (const u of new Set([owner, ...members]))
    await db.insert(projectMembers).values({ projectId: p!.id, userId: u.id }).onConflictDoNothing();
  return p!.id;
}

async function makeTask(
  creator: TestUser,
  fields: Partial<typeof workTasks.$inferInsert> = {},
  assignees: TestUser[] = [],
) {
  const [t] = await db
    .insert(workTasks)
    .values({
      title: "Task",
      status: "To Do",
      closedAs: endedAs(fields.status),
      createdBy: creator.id,
      ...fields,
    })
    .returning();
  for (const u of assignees) await db.insert(workTaskAssignees).values({ taskId: t!.id, userId: u.id });
  return t!.id;
}

const row = async (id: number) => (await db.select().from(workTasks).where(eq(workTasks.id, id)))[0]!;
const events = async (id: number) =>
  (
    await db.select().from(workTaskEvents).where(eq(workTaskEvents.taskId, id)).orderBy(workTaskEvents.id)
  ).map((e) => e.body);

function fileForm(...files: Array<[string, string]>) {
  const form = new FormData();
  for (const [name, body] of files) form.append("files", new File([body], name));
  return form;
}

// ---------- 1-4 visibility ----------

describe("task visibility (Flask tests 1-4)", () => {
  test("an outsider gets 404 on view, status, comment and timer", async () => {
    const owner = await makeUser("telecaller");
    const outsider = await makeUser("telecaller");
    const project = await makeProject(owner);
    const secret = await makeTask(owner, { title: "Secret project task", projectId: project });
    const o = client(outsider);
    expect((await o.get(`/api/tasks/${secret}`)).status).toBe(404);
    expect((await o.post(`/api/tasks/${secret}/status`, { status: "Complete" })).status).toBe(404);
    expect((await o.post(`/api/tasks/${secret}/comments`, { body: "hi" })).status).toBe(404);
    expect((await o.post(`/api/tasks/${secret}/timer/start`)).status).toBe(404);
    expect((await o.patch(`/api/tasks/${secret}`, { title: "x" })).status).toBe(404);
    expect((await o.post(`/api/tasks/${secret}/dates`, { startDate: "2026-01-01" })).status).toBe(404);
    expect((await o.delete(`/api/tasks/${secret}`)).status).toBe(404);
    expect((await row(secret)).status).toBe("To Do");
  });

  test("an outsider sees no project tasks in the list but does see tasks with no project", async () => {
    const owner = await makeUser("telecaller");
    const outsider = await makeUser("field_sales");
    const project = await makeProject(owner);
    await makeTask(owner, { title: "Secret project task", projectId: project });
    await makeTask(owner, { title: "General office task" });
    const list = await client(outsider).json("GET", "/api/tasks");
    const titles = list.items.map((t: { title: string }) => t.title);
    expect(titles).toContain("General office task");
    expect(titles).not.toContain("Secret project task");
  });

  test("manager, owner, member and assignee can open it; one assignment reveals the project (K6)", async () => {
    const manager = await makeUser("manager");
    const owner = await makeUser("telecaller");
    const member = await makeUser("telecaller");
    const helper = await makeUser("telecaller");
    const project = await makeProject(owner, [member]);
    const secret = await makeTask(owner, { title: "Secret", projectId: project });
    for (const u of [manager, owner, member])
      expect((await client(u).get(`/api/tasks/${secret}`)).status).toBe(200);
    expect((await client(helper).get(`/api/tasks/${secret}`)).status).toBe(404);
    const handed = await makeTask(owner, { title: "Handed over", projectId: project }, [helper]);
    expect((await client(helper).get(`/api/tasks/${handed}`)).status).toBe(200);
    expect((await client(helper).get(`/api/tasks/${secret}`)).status).toBe(200);
  });

  test("an outsider cannot file a task under the project", async () => {
    const owner = await makeUser("telecaller");
    const outsider = await makeUser("telecaller");
    const project = await makeProject(owner);
    expect((await client(outsider).post("/api/tasks", { title: "Sneaky", projectId: project })).status).toBe(
      400,
    );
    expect(await db.select().from(workTasks).where(eq(workTasks.title, "Sneaky"))).toHaveLength(0);
  });
});

// ---------- create ----------

describe("create (SPEC 12.5)", () => {
  test("events, project activity, activity log; subtasks take the parent's project; one level only", async () => {
    const m = await makeUser("manager");
    const project = await makeProject(m, [], "Site");
    const c = client(m);
    const { task } = await c.json("POST", "/api/tasks", {
      title: "Parent",
      projectId: project,
      dueDate: "2026-12-01",
    });
    expect(task.project).toEqual({ id: project, name: "Site" });
    expect(task.dueDate).toBe("2026-12-01");
    expect(task.assignees).toEqual([]);
    const { task: sub } = await c.json("POST", "/api/tasks", { title: "Child", parentId: task.id });
    expect(sub.projectId).toBe(project);
    expect(await events(task.id)).toEqual(["created this task", "added subtask Child"]);
    expect((await c.post("/api/tasks", { title: "Grandchild", parentId: sub.id })).status).toBe(400);
    expect((await c.post("/api/tasks", { title: "" })).status).toBe(400);
    expect((await c.post("/api/tasks", { title: "x".repeat(201) })).status).toBe(400);
    expect((await c.post("/api/tasks", { title: "Bad", status: "Nope" })).status).toBe(400);
    const acts = await db.select().from(projectActivities).where(eq(projectActivities.projectId, project));
    expect(acts.map((a) => [a.event, a.detail])).toEqual([
      ["Task added", "Parent"],
      ["Task added", "Child"],
    ]);
    const logs = await db.select().from(activityLogs);
    expect(logs.filter((l) => l.action === "Created task")).toHaveLength(2);
  });
});

// ---------- update (C12) ----------

describe("partial update and events (SPEC 12.5, C12)", () => {
  test("only the fields sent change", async () => {
    const m = await makeUser("manager");
    const id = await makeTask(m, {
      title: "Keep",
      description: "Old text",
      priority: "High",
      startDate: "2026-11-01",
      dueDate: "2026-11-05",
      estimateMinutes: 60,
    });
    await db.insert(workTaskTags).values({ taskId: id, tag: "seo" });
    await client(m).json("PATCH", `/api/tasks/${id}`, { priority: "Low" });
    const r = await row(id);
    expect([r.title, r.description, r.priority, r.startDate, r.dueDate, r.estimateMinutes]).toEqual([
      "Keep",
      "Old text",
      "Low",
      "2026-11-01",
      "2026-11-05",
      60,
    ]);
    expect(await db.select().from(workTaskTags).where(eq(workTaskTags.taskId, id))).toHaveLength(1);
    expect(await events(id)).toEqual(["set priority to Low"]);
  });

  test("every event string", async () => {
    const m = await makeUser("manager", "Mia");
    const helper = await makeUser("telecaller", "Hari");
    const a = await makeProject(m, [], "Alpha");
    const id = await makeTask(m, { title: "Old", projectId: a });
    const c = client(m);
    await c.json("PATCH", `/api/tasks/${id}`, {
      title: "New",
      description: "Text",
      priority: "Urgent",
      startDate: "2026-11-01",
      dueDate: "2026-11-03",
      repeat: "weekly",
      estimate: "2h 30m",
      assigneeIds: [helper.id],
      tags: "Design,  Big  Thing ,design",
    });
    await c.json("PATCH", `/api/tasks/${id}`, { startTime: "09:00", dueTime: "17:30" });
    await c.json("PATCH", `/api/tasks/${id}`, {
      priority: "",
      startDate: "",
      dueDate: null,
      repeat: "",
      estimate: "",
      assigneeIds: [],
      tags: ["design"],
      projectId: null,
    });
    expect(await events(id)).toEqual([
      "renamed this task to New",
      "updated the description",
      "set priority to Urgent",
      "set start date to 2026-11-01",
      "set due date to 2026-11-03",
      "set this task to repeat every week",
      "set the estimate to 2h 30m",
      `assigned this task to Hari`,
      "added tag design",
      "added tag big thing",
      "set the time to 1 Nov 9:00 AM to 3 Nov 5:30 PM",
      "cleared the priority",
      "cleared the start date",
      "cleared the due date",
      "stopped this task repeating",
      "cleared the estimate",
      "unassigned Hari",
      "removed tag big thing",
      "removed this task from its project",
    ]);
    const r = await row(id);
    expect([r.startTime, r.dueTime, r.projectId]).toEqual([null, null, null]);
    const notes = await db.select().from(notifications).where(eq(notifications.userId, helper.id));
    expect(notes.map((n) => [n.kind, n.title, n.body])).toEqual([
      ["task_assigned", "Mia assigned you a task", "New"],
      ["task_changed", "You were taken off a task", "New"],
    ]);
  });

  test("validation messages", async () => {
    const m = await makeUser("manager");
    const id = await makeTask(m);
    const c = client(m);
    const msg = async (body: Record<string, unknown>) =>
      (await (await c.patch(`/api/tasks/${id}`, body)).json()).error.message;
    expect(await msg({ title: " " })).toBe("Enter a task name of up to 200 characters.");
    expect(await msg({ status: "Done" })).toBe("Choose a valid status and priority.");
    expect(await msg({ startDate: "2026-11-05", dueDate: "2026-11-01" })).toBe(
      "Choose a due date on or after the start date.",
    );
    expect(
      await msg({ startDate: "2026-11-05", dueDate: "2026-11-05", startTime: "10:00", dueTime: "09:00" }),
    ).toBe("Choose a due time after the start time.");
    expect(await msg({ repeat: "yearly" })).toBe("Choose how often the task repeats.");
    expect(await msg({ startDate: "2026-02-30" })).toBe("Enter a valid start date and due date.");
  });

  test("a project you cannot see is ignored; moving a parent moves its subtasks", async () => {
    const staff = await makeUser("telecaller");
    const other = await makeUser("telecaller");
    const mine = await makeProject(staff, [], "Mine");
    const theirs = await makeProject(other, [], "Theirs");
    const id = await makeTask(staff, { title: "P" });
    const sub = await makeTask(staff, { title: "S", parentId: id });
    await client(staff).json("PATCH", `/api/tasks/${id}`, { projectId: theirs });
    expect((await row(id)).projectId).toBeNull();
    await client(staff).json("PATCH", `/api/tasks/${id}`, { projectId: mine });
    expect((await row(id)).projectId).toBe(mine);
    expect((await row(sub)).projectId).toBe(mine);
    expect(await events(id)).toEqual(["moved this task to project Mine"]);
  });
});

// ---------- 9-12 time ----------

describe("time tracking (Flask tests 9-12)", () => {
  test("one running timer per person; starting another stops the first", async () => {
    const m = await makeUser("manager");
    const first = await makeTask(m, { title: "First" });
    const second = await makeTask(m, { title: "Second" });
    const c = client(m);
    await c.json("POST", `/api/tasks/${first}/timer/start`);
    const started = await c.json("POST", `/api/tasks/${second}/timer/start`);
    expect(started.running.taskId).toBe(second);
    const running = await db.select().from(workTaskTime).where(sql`${workTaskTime.endedAt} IS NULL`);
    expect(running.map((r) => r.taskId)).toEqual([second]);
    expect((await c.json("GET", "/api/tasks/timer")).running).toMatchObject({
      taskId: second,
      title: "Second",
    });
    expect((await events(first))[0]).toMatch(/^tracked \d+s$/);
    await c.json("POST", "/api/tasks/timer/stop");
    expect((await c.json("GET", "/api/tasks/timer")).running).toBeNull();
    expect(await db.select().from(workTaskTime)).toHaveLength(2);
  });

  test("the estimate accepts plain language and rejects junk", async () => {
    const m = await makeUser("manager");
    const id = await makeTask(m);
    const c = client(m);
    await c.json("PATCH", `/api/tasks/${id}`, { estimate: "2h 30m" });
    expect((await row(id)).estimateMinutes).toBe(150);
    await c.json("PATCH", `/api/tasks/${id}`, { estimate: "1.5" });
    expect((await row(id)).estimateMinutes).toBe(90);
    expect((await c.patch(`/api/tasks/${id}`, { estimate: "soon" })).status).toBe(400);
    expect((await row(id)).estimateMinutes).toBe(90);
  });

  test("manual time refuses a future day; the report is scoped for managers and staff", async () => {
    const manager = await makeUser("manager", "Report Manager");
    const staff = await makeUser("telecaller", "Report Staff");
    const [company] = await db
      .insert(companies)
      .values({ name: "Zenith Clinics", status: "Customer" })
      .returning();
    const project = await makeProject(manager, [staff], "Zenith SEO", { companyId: company!.id });
    const task = await makeTask(manager, { title: "Keyword plan", projectId: project, estimateMinutes: 60 }, [
      staff,
    ]);
    const hidden = await makeTask(manager, {
      title: "Board pack",
      projectId: await makeProject(manager, [], "Private project"),
    });
    const loose = await makeTask(manager, { title: "Loose" });
    const today = todayIst();
    const s = client(staff);
    const m = client(manager);
    await s.json("POST", `/api/tasks/${task}/time`, { duration: "1h 15m", day: today });
    await m.json("POST", `/api/tasks/${task}/time`, { duration: "45m", day: today });
    await m.json("POST", `/api/tasks/${hidden}/time`, { duration: "3h", day: today });
    await m.json("POST", `/api/tasks/${loose}/time`, { duration: "10m", day: today });
    expect((await s.post(`/api/tasks/${task}/time`, { duration: "2h", day: "2999-01-01" })).status).toBe(400);
    expect((await s.post(`/api/tasks/${task}/time`, { duration: "lots", day: today })).status).toBe(400);
    const seconds = (await db.select().from(workTaskTime).where(eq(workTaskTime.taskId, task)))
      .map((r) => r.seconds)
      .sort();
    expect(seconds).toEqual([2700, 4500]);
    expect((await events(task)).filter((e) => e.startsWith("logged"))).toHaveLength(2);

    const report = await m.json("GET", "/api/tasks/time-report?period=week");
    expect(report.totalSeconds).toBe(2700 + 4500 + 3 * 3600 + 600);
    expect(report.people.map((p: { name: string }) => p.name).sort()).toEqual([
      "Report Manager",
      "Report Staff",
    ]);
    expect(report.projects.map((p: { name: string }) => p.name)).toEqual([
      "Private project",
      "Zenith SEO",
      "No project",
    ]);
    const clients = Object.fromEntries(
      report.clients.map((x: { name: string; seconds: number }) => [x.name, x.seconds]),
    );
    expect(clients).toEqual({ Internal: 3 * 3600, "Zenith Clinics": 7200, "No project": 600 });
    expect(report.tasks.find((t: { title: string }) => t.title === "Keyword plan").over).toBe(true);
    expect(report.projects[0].share).toBe(100);

    const mine = await s.json("GET", "/api/tasks/time-report?period=week");
    expect(mine.totalSeconds).toBe(4500);
    expect(mine.ownOnly).toBe(true);
    expect(mine.tasks.map((t: { title: string }) => t.title)).toEqual(["Keyword plan"]);
    // A person filter staff may not use changes nothing.
    expect(
      (await s.json("GET", `/api/tasks/time-report?period=week&assignee=${manager.id}`)).totalSeconds,
    ).toBe(4500);
    expect(
      (await m.json("GET", `/api/tasks/time-report?period=week&assignee=${staff.id}`)).totalSeconds,
    ).toBe(4500);
    expect((await m.json("GET", `/api/tasks/time-report?period=week&project=${project}`)).totalSeconds).toBe(
      7200,
    );
  });

  test("deleting time: finished entries only, by a manager or the owner", async () => {
    const owner = await makeUser("telecaller");
    const other = await makeUser("telecaller");
    const id = await makeTask(owner);
    await client(owner).json("POST", `/api/tasks/${id}/time`, { duration: "30m" });
    const [entry] = await db.select().from(workTaskTime);
    expect((await client(other).delete(`/api/tasks/time/${entry!.id}`)).status).toBe(403);
    await client(owner).json("POST", `/api/tasks/${id}/timer/start`);
    const live = (await db.select().from(workTaskTime).where(sql`${workTaskTime.endedAt} IS NULL`))[0]!;
    expect((await client(owner).delete(`/api/tasks/time/${live.id}`)).status).toBe(403);
    await client(owner).json("DELETE", `/api/tasks/time/${entry!.id}`);
    expect((await events(id)).at(-1)).toBe("removed a time entry of 30m");
  });

  test("periods", () => {
    expect(periodRange("week", "2026-11-26")).toEqual(["2026-11-23", "2026-11-29"]);
    expect(periodRange("last_week", "2026-11-26")).toEqual(["2026-11-16", "2026-11-22"]);
    expect(periodRange("month", "2026-11-26")).toEqual(["2026-11-01", "2026-11-26"]);
    expect(periodRange("last_month", "2026-03-10")).toEqual(["2026-02-01", "2026-02-28"]);
  });
});

// ---------- 14-19 Gantt ----------

type T = Parameters<typeof ganttLayout>[0][number];
const g = (id: number, f: Partial<T> = {}): T => ({
  id,
  status: "To Do",
  closedAs: null,
  startDate: null,
  dueDate: null,
  startTime: null,
  dueTime: null,
  project: null,
  subtasks: [],
  ...f,
});

describe("Gantt layout (Flask tests 14-19)", () => {
  const today = "2026-11-26";
  const nowMs = wallMs(today, "10:20");

  test("every scale places a dated task; whole-day range rules", () => {
    const dated = g(1, { startDate: today, dueDate: addDays(today, 4) });
    for (const scale of ["day", "week", "month", "quarter"] as const) {
      const layout = ganttLayout([dated], { scale, showClosed: true, group: false, today, nowMs });
      const r = layout.rows[0]!;
      expect(r.kind === "task" && r.bar !== null).toBe(true);
    }
    const week = ganttLayout([dated], { scale: "week", showClosed: true, group: false, today, nowMs });
    expect(new Date(wallMs(week.firstDay)).getUTCDay()).toBe(0); // starts on a Sunday
    expect(week.units % 7).toBe(0); // ends on a Saturday
    expect(week.firstDay <= addDays(today, -14)).toBe(true);
    const bar = (week.rows[0] as { bar: { start: number; n: number; has: string } }).bar;
    expect(bar.n).toBe(5);
    expect(bar.has).toBe("both");
    expect(week.todayOffset).toBe(bar.start);
    // One stray date cannot stretch the timeline beyond a year back.
    const stray = ganttLayout([g(2, { dueDate: "2001-01-01" })], {
      scale: "month",
      showClosed: true,
      group: false,
      today,
      nowMs,
    });
    expect(stray.firstDay >= addDays(today, -372)).toBe(true);
    expect((stray.rows[0] as { bar: unknown }).bar).toBeNull();
  });

  test("the day scale opens on today - 3 in 15-minute steps", () => {
    const layout = ganttLayout(
      [g(1, { startDate: today, startTime: "14:15", dueDate: today, dueTime: "15:00" })],
      {
        scale: "day",
        showClosed: true,
        group: false,
        today,
        nowMs,
      },
    );
    expect(layout.firstDay).toBe(addDays(today, -3));
    expect(layout.units).toBe(14 * 96);
    expect(layout.paged).toBe(false);
    const bar = (layout.rows[0] as { bar: { start: number; n: number } }).bar;
    expect(bar).toMatchObject({ start: 3 * 96 + 57, n: 3 });
    expect(layout.todayOffset).toBeCloseTo(328.83, 2); // 10:20 on day 4 → step 329.33, minus half a step
  });

  test("_task_moments rules", () => {
    const H = 3_600_000;
    expect(taskMoments(g(1))).toBeNull();
    expect(taskMoments(g(1, { startDate: today }))).toEqual([wallMs(today), wallMs(today) + 24 * H]);
    expect(taskMoments(g(1, { startDate: today, startTime: "09:00" }))).toEqual([
      wallMs(today, "09:00"),
      wallMs(today, "10:00"),
    ]);
    expect(taskMoments(g(1, { dueDate: today, dueTime: "09:00" }))).toEqual([
      wallMs(today, "08:00"),
      wallMs(today, "09:00"),
    ]);
    expect(taskMoments(g(1, { dueDate: today }))).toEqual([wallMs(today), wallMs(today) + 24 * H]);
    expect(
      taskMoments(g(1, { startDate: today, startTime: "09:00", dueDate: today, dueTime: "09:05" }))![1],
    ).toBe(wallMs(today, "09:15"));
  });

  test("dragging days keeps times and refuses due before start (API)", async () => {
    const m = await makeUser("manager");
    const id = await makeTask(m, {
      startDate: "2026-11-26",
      startTime: "09:00",
      dueDate: "2026-11-27",
      dueTime: "17:00",
    });
    const c = client(m);
    await c.json("POST", `/api/tasks/${id}/dates`, { startDate: "2026-12-01", dueDate: "2026-12-02" });
    let r = await row(id);
    expect([r.startDate, r.startTime, r.dueDate, r.dueTime]).toEqual([
      "2026-12-01",
      "09:00",
      "2026-12-02",
      "17:00",
    ]);
    expect(
      (await c.post(`/api/tasks/${id}/dates`, { startDate: "2026-12-05", dueDate: "2026-12-02" })).status,
    ).toBe(400);
    // Squeezed onto one day where the old times no longer fit: times dropped.
    await db.update(workTasks).set({ startTime: "17:00", dueTime: "09:00" }).where(eq(workTasks.id, id));
    await c.json("POST", `/api/tasks/${id}/dates`, { startDate: "2026-12-03", dueDate: "2026-12-03" });
    r = await row(id);
    expect([r.startTime, r.dueTime]).toEqual([null, null]);
    await c.json("POST", `/api/tasks/${id}/dates`, { startDate: "", dueDate: "" });
    expect((await events(id)).at(-1)).toBe("took this task off the schedule");
    expect((await events(id))[0]).toBe("scheduled this task for 1 Dec 9:00 AM to 2 Dec 5:00 PM");
  });

  test("the day scale saves times in quarter hours; whole days are stored without times", async () => {
    const m = await makeUser("manager");
    const id = await makeTask(m);
    const c = client(m);
    await c.json("POST", `/api/tasks/${id}/dates`, {
      startAt: "2026-11-26T14:15",
      endAt: "2026-11-26T15:00",
    });
    let r = await row(id);
    expect([r.startDate, r.startTime, r.dueDate, r.dueTime]).toEqual([
      "2026-11-26",
      "14:15",
      "2026-11-26",
      "15:00",
    ]);
    await c.json("POST", `/api/tasks/${id}/dates`, {
      startAt: "2026-11-26T00:00",
      endAt: "2026-11-27T00:00",
    });
    r = await row(id);
    expect([r.startDate, r.startTime, r.dueDate, r.dueTime]).toEqual([
      "2026-11-26",
      null,
      "2026-11-26",
      null,
    ]);
    expect(
      (await c.post(`/api/tasks/${id}/dates`, { startAt: "2026-11-26T10:00", endAt: "2026-11-26T09:00" }))
        .status,
    ).toBe(400);
    // The client payload helper produces the same shapes.
    const day = ganttLayout([], { scale: "day", showClosed: true, group: false, today, nowMs });
    expect(ganttSavePayload(day, 3 * 96 + 57, 3, "move", "both")).toEqual({
      startAt: "2026-11-26T14:15",
      endAt: "2026-11-26T15:00",
    });
    const week = ganttLayout([], { scale: "week", showClosed: true, group: false, today, nowMs });
    const at = week.todayOffset!;
    expect(ganttSavePayload(week, at, 2, "move", "due")).toEqual({ startDate: "", dueDate: "2026-11-27" });
    expect(ganttSavePayload(week, at, 2, "end", "due")).toEqual({
      startDate: "2026-11-26",
      dueDate: "2026-11-27",
    });
  });

  test("grouping by project adds headings, No project last, and can be turned off", () => {
    const top = [
      g(1, { startDate: today, dueDate: addDays(today, 2), project: { id: 9, name: "Grouped Project" } }),
      g(2, { startDate: today, dueDate: today, subtasks: [g(3, { dueDate: today })] }),
    ];
    for (const scale of ["day", "month"] as const) {
      const layout = ganttLayout(top, { scale, showClosed: true, group: true, today, nowMs });
      const groups = layout.rows.filter((r) => r.kind === "group").map((r) => (r as { name: string }).name);
      expect(groups).toEqual(["Grouped Project", "No project"]);
      const noProject = layout.rows.find((r) => r.kind === "group" && r.name === "No project") as {
        count: number;
      };
      expect(noProject.count).toBe(2); // the subtask travels with its parent
    }
    expect(
      ganttLayout(top, { scale: "day", showClosed: true, group: false, today, nowMs }).rows.some(
        (r) => r.kind === "group",
      ),
    ).toBe(false);
  });

  test("the day scale can be paged away from today: no marker, no bars", () => {
    const top = [g(1, { startDate: today, dueDate: today })];
    const far = ganttLayout(top, {
      scale: "day",
      showClosed: true,
      group: false,
      today,
      nowMs,
      dayStart: addDays(today, 60),
    });
    expect(far.todayOffset).toBeNull();
    expect(far.paged).toBe(true);
    expect(far.rows.every((r) => r.kind !== "task" || r.bar === null)).toBe(true);
    const near = ganttLayout(top, { scale: "day", showClosed: true, group: false, today, nowMs });
    expect(near.todayOffset).not.toBeNull();
  });

  test("closed tasks are hidden when asked", () => {
    const top = [g(1, { status: "Complete", closedAs: "won", dueDate: today }), g(2, { dueDate: today })];
    const layout = ganttLayout(top, { scale: "month", showClosed: false, group: false, today, nowMs });
    expect(layout.rows.map((r) => (r.kind === "task" ? r.task.id : 0))).toEqual([2]);
  });
});

// ---------- 20-23 notifications and repeats ----------

describe("notifications and repeats (Flask tests 20-23)", () => {
  test("a comment notifies the others on the task, not the commenter", async () => {
    const manager = await makeUser("manager", "Notify Manager");
    const staff = await makeUser("telecaller");
    const id = await makeTask(manager, { title: "Discuss scope" }, [staff]);
    await client(manager).json("POST", `/api/tasks/${id}/comments`, { body: "Please check the brief" });
    const notes = await db.select().from(notifications);
    expect(notes.map((n) => [n.userId, n.kind, n.title])).toEqual([
      [staff.id, "task_comment", "Notify Manager commented on Discuss scope"],
    ]);
    // Opening the task marks it read.
    const detail = await client(staff).json("GET", `/api/tasks/${id}`);
    expect(detail.events.at(-1)).toMatchObject({ kind: "comment", body: "Please check the brief" });
    // Loading the task (as hover-preloading does) leaves the notification unread…
    expect((await db.select().from(notifications))[0]!.readAt).toBeNull();
    // …and showing it (the task panel calls /seen) marks it read.
    await client(staff).json("POST", `/api/tasks/${id}/seen`);
    expect((await db.select().from(notifications))[0]!.readAt).not.toBeNull();
  });

  test("due reminders fire once; none for old or completed tasks", async () => {
    const manager = await makeUser("manager");
    const person = await makeUser("telecaller");
    const today = todayIst();
    await makeTask(manager, { title: "tomorrow", dueDate: addDays(today, 1) }, [person]);
    await makeTask(manager, { title: "today", dueDate: today }, [person]);
    await makeTask(manager, { title: "late", dueDate: addDays(today, -1) }, [person]);
    await makeTask(manager, { title: "ancient", dueDate: addDays(today, -40) }, [person]);
    await makeTask(manager, { title: "done", dueDate: today, status: "Complete" }, [person]);
    await checkDueTasks(person.id);
    await checkDueTasks(person.id, true);
    const kinds = (await db.select().from(notifications)).map((n) => n.kind).sort();
    expect(kinds).toEqual(["task_due", "task_due_soon", "task_overdue"]);
  });

  test("completing a weekly task opens the next one once", async () => {
    const user = await makeUser("manager");
    const helper = await makeUser("telecaller");
    const today = todayIst();
    const id = await makeTask(
      user,
      { title: "Weekly report", startDate: addDays(today, -1), dueDate: today, estimateMinutes: 60 },
      [helper],
    );
    await db.insert(workTaskTags).values({ taskId: id, tag: "report" });
    const c = client(user);
    await c.json("PATCH", `/api/tasks/${id}`, { repeat: "weekly" });
    await c.json("POST", `/api/tasks/${id}/status`, { status: "Complete" });
    const copies = await db
      .select()
      .from(workTasks)
      .where(sql`${workTasks.title} = 'Weekly report' AND ${workTasks.id} <> ${id}`);
    expect(copies).toHaveLength(1);
    const copy = copies[0]!;
    expect([copy.status, copy.repeat, copy.estimateMinutes, copy.startDate, copy.dueDate]).toEqual([
      "To Do",
      "weekly",
      60,
      addDays(today, 6),
      addDays(today, 7),
    ]);
    expect(
      (await db.select().from(workTaskAssignees).where(eq(workTaskAssignees.taskId, copy.id))).map(
        (r) => r.userId,
      ),
    ).toEqual([helper.id]);
    expect(
      (await db.select().from(workTaskTags).where(eq(workTaskTags.taskId, copy.id))).map((r) => r.tag),
    ).toEqual(["report"]);
    expect(await events(copy.id)).toEqual(["created this task, which repeats every week"]);
    expect((await events(id)).at(-1)).toMatch(/^opened the next one for \d{1,2} [A-Z][a-z]{2}$/);
    expect((await db.select().from(notifications).where(eq(notifications.userId, helper.id))).length).toBe(1);
    await c.json("POST", `/api/tasks/${id}/status`, { status: "To Do" });
    await c.json("POST", `/api/tasks/${id}/status`, { status: "Complete" });
    expect(await db.select().from(workTasks).where(eq(workTasks.title, "Weekly report"))).toHaveLength(2);
    expect((await row(id)).completedAt).not.toBeNull();
  });

  test("v2: repeat and complete in one save spawns the next copy (C12)", async () => {
    const user = await makeUser("manager");
    const id = await makeTask(user, { title: "Daily", dueDate: todayIst() });
    await client(user).json("PATCH", `/api/tasks/${id}`, { repeat: "daily", status: "Complete" });
    expect(await db.select().from(workTasks).where(eq(workTasks.title, "Daily"))).toHaveLength(2);
    expect((await row(id)).nextTaskId).not.toBeNull();
  });

  test("monthly repeat clamps to short months", () => {
    expect(nextRepeatDate("2027-01-31", "monthly")).toBe("2027-02-28");
    expect(nextRepeatDate("2026-12-15", "monthly")).toBe("2027-01-15");
    expect(nextRepeatDate("2028-01-31", "monthly")).toBe("2028-02-29");
    // A task with no dates is due on the next occurrence after today.
    expect(nextOccurrence({ startDate: null, dueDate: null, repeat: "daily" }, "2026-11-26")).toEqual({
      startDate: null,
      dueDate: "2026-11-27",
    });
    expect(
      nextOccurrence({ startDate: "2026-10-01", dueDate: null, repeat: "monthly" }, "2026-11-26"),
    ).toEqual({
      startDate: "2026-12-01",
      dueDate: null,
    });
  });
});

// ---------- 24 links ----------

describe("links (Flask test 24)", () => {
  test("links refuse javascript: and are re-added after removal", async () => {
    const m = await makeUser("manager");
    const id = await makeTask(m);
    const c = client(m);
    await c.json("POST", `/api/tasks/${id}/links`, { url: "example.com/page, javascript:alert(1)" });
    let links = await db.select().from(workTaskLinks).where(eq(workTaskLinks.taskId, id));
    expect(links.map((l) => l.url)).toEqual(["https://example.com/page"]);
    expect((await c.post(`/api/tasks/${id}/links`, { url: "javascript:alert(1)" })).status).toBe(400);
    expect((await c.post(`/api/tasks/${id}/links`, { url: "localhost" })).status).toBe(400);
    await c.json("PATCH", `/api/tasks/${id}`, { description: "see https://ignored.example.com" });
    expect(await db.select().from(workTaskLinks).where(eq(workTaskLinks.taskId, id))).toHaveLength(1);
    await c.json("DELETE", `/api/tasks/links/${links[0]!.id}`);
    expect((await c.json("GET", `/api/tasks/${id}`)).links).toEqual([]);
    await c.json("POST", `/api/tasks/${id}/links`, { url: "https://example.com/page" });
    links = await db.select().from(workTaskLinks).where(eq(workTaskLinks.taskId, id));
    expect(links).toHaveLength(1);
    expect(links[0]!.removedAt).toBeNull();
    expect(await events(id)).toEqual([
      "added link example.com/page",
      "updated the description",
      "removed link example.com/page",
      "added link https://example.com/page",
    ]);
  });

  test("linkified comments trim trailing punctuation", () => {
    expect(linkifyParts("see www.example.com/a. and https://x.io)")).toEqual([
      "see ",
      { text: "www.example.com/a", href: "https://www.example.com/a" },
      ". and ",
      { text: "https://x.io", href: "https://x.io" },
      ")",
    ]);
  });
});

// ---------- 25-28 files ----------

const stored = async (task: number) =>
  (await db.select().from(workTaskFiles).where(eq(workTaskFiles.taskId, task)).orderBy(workTaskFiles.id)).map(
    (f) => f.storedName,
  );
const onDisk = (name: string) => storage.exists(fileKey(name));

describe("attachments in folders (Flask tests 25-28)", () => {
  test("a file is saved under its project and task, with a (2) suffix, and downloads", async () => {
    const m = await makeUser("manager");
    const project = await makeProject(m, [], "Folders: Alpha?");
    const id = await makeTask(m, { title: "Design / review", projectId: project });
    const c = client(m);
    await c.json("POST", `/api/tasks/${id}/files`, fileForm(["brief.txt", "hello"]));
    const res = await c.json(
      "POST",
      `/api/tasks/${id}/files`,
      fileForm(["brief.txt", "second"], ["evil.exe", "x"], ["empty.txt", ""]),
    );
    expect(res.saved).toBe(1);
    expect(res.problems).toEqual([
      "evil.exe: this file type is not supported.",
      "empty.txt: the file is empty.",
    ]);
    expect(await stored(id)).toEqual([
      "Folders Alpha/Design review/brief.txt",
      "Folders Alpha/Design review/brief (2).txt",
    ]);
    expect((await stored(id)).every(onDisk)).toBe(true);
    const files = await db
      .select()
      .from(workTaskFiles)
      .where(eq(workTaskFiles.taskId, id))
      .orderBy(workTaskFiles.id);
    const download = await c.get(`/api/tasks/files/${files[1]!.id}?download`);
    expect(download.status).toBe(200);
    expect(await download.text()).toBe("second");
    expect(download.headers.get("x-content-type-options")).toBe("nosniff");
    expect(download.headers.get("cache-control")).toBe("private, max-age=3600");
    expect(download.headers.get("content-disposition")).toContain("attachment");
    expect(await events(id)).toEqual(["attached brief.txt", "attached brief.txt"]);
    // An outsider cannot fetch it.
    const outsider = await makeUser("telecaller");
    expect((await client(outsider).get(`/api/tasks/files/${files[1]!.id}`)).status).toBe(404);
  });

  test("images and PDFs open inline unless ?download", async () => {
    const m = await makeUser("manager");
    const id = await makeTask(m, { title: "Shots" });
    await client(m).json("POST", `/api/tasks/${id}/files`, fileForm(["Pic.PNG", "png"]));
    const [f] = await db.select().from(workTaskFiles);
    const res = await client(m).get(`/api/tasks/files/${f!.id}`);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("content-disposition")).toStartWith("inline");
  });

  test("a task without a project, and a subtask", async () => {
    const m = await makeUser("manager");
    const parent = await makeTask(m, { title: "Loose parent" });
    const child = await makeTask(m, { title: "Child step", parentId: parent });
    await client(m).json("POST", `/api/tasks/${parent}/files`, fileForm(["a.txt", "a"]));
    await client(m).json("POST", `/api/tasks/${child}/files`, fileForm(["b.txt", "b"]));
    expect(await stored(parent)).toEqual(["No project/Loose parent/a.txt"]);
    expect(await stored(child)).toEqual(["No project/Loose parent/Child step/b.txt"]);
  });

  test("folders follow a rename and a move to another project", async () => {
    const m = await makeUser("manager");
    const first = await makeProject(m, [], "Move From");
    const second = await makeProject(m, [], "Move To");
    const id = await makeTask(m, { title: "Old title", projectId: first });
    const sub = await makeTask(m, { title: "Kid", parentId: id, projectId: first });
    await client(m).json("POST", `/api/tasks/${id}/files`, fileForm(["notes.txt", "n"]));
    await client(m).json("POST", `/api/tasks/${sub}/files`, fileForm(["k.txt", "k"]));
    await client(m).json("PATCH", `/api/tasks/${id}`, { title: "New title", projectId: second });
    expect(await stored(id)).toEqual(["Move To/New title/notes.txt"]);
    expect(await stored(sub)).toEqual(["Move To/New title/Kid/k.txt"]);
    expect(onDisk("Move To/New title/notes.txt")).toBe(true);
    expect(storage.exists("task_files/Move From")).toBe(false);
  });

  test("refileProjectTaskFiles follows a project rename", async () => {
    const m = await makeUser("manager");
    const project = await makeProject(m, [], "Brochure");
    const id = await makeTask(m, { title: "Front page", projectId: project });
    await client(m).json("POST", `/api/tasks/${id}/files`, fileForm(["x.pdf", "%PDF-"]));
    await db.update(projects).set({ name: "Brochure 2027" }).where(eq(projects.id, project));
    await refileProjectTaskFiles(project);
    expect(await stored(id)).toEqual(["Brochure 2027/Front page/x.pdf"]);
    expect(onDisk("Brochure 2027/Front page/x.pdf")).toBe(true);
    expect(storage.exists("task_files/Brochure")).toBe(false);
  });

  test("old flat files are moved, and deleting a task cleans up", async () => {
    const m = await makeUser("manager");
    const project = await makeProject(m, [], "Legacy Project");
    const id = await makeTask(m, { title: "Legacy task", projectId: project });
    await storage.put(fileKey("0123abcd.pdf"), new TextEncoder().encode("%PDF-"));
    await db.insert(workTaskFiles).values({
      taskId: id,
      userId: m.id,
      originalName: "Quote v2.pdf",
      storedName: "0123abcd.pdf",
      size: 5,
    });
    await fileTaskFiles();
    expect(await stored(id)).toEqual(["Legacy Project/Legacy task/Quote v2.pdf"]);
    expect(onDisk("Legacy Project/Legacy task/Quote v2.pdf")).toBe(true);
    await client(m).json("DELETE", `/api/tasks/${id}`);
    expect(storage.exists("task_files/Legacy Project")).toBe(false);
    expect((await db.select().from(activityLogs)).map((l) => l.action)).toContain("Deleted task");
  });

  test("only a manager, the uploader or the creator removes a file; only manager or creator deletes a task", async () => {
    const creator = await makeUser("telecaller");
    const other = await makeUser("telecaller");
    const id = await makeTask(creator, { title: "Shared" });
    await client(creator).json("POST", `/api/tasks/${id}/files`, fileForm(["a.txt", "a"]));
    const [f] = await db.select().from(workTaskFiles);
    expect((await client(other).delete(`/api/tasks/files/${f!.id}`)).status).toBe(403);
    expect((await client(other).delete(`/api/tasks/${id}`)).status).toBe(403);
    await client(creator).json("DELETE", `/api/tasks/files/${f!.id}`);
    expect(onDisk(f!.storedName)).toBe(false);
    expect((await events(id)).at(-1)).toBe("removed attachment a.txt");
  });

  test("folder names are safe", () => {
    expect(folderName("Folders: Alpha?", "x")).toBe("Folders Alpha");
    expect(folderName("  CON ", "Task 1")).toBe("Task 1");
    expect(folderName("a".repeat(50), "x")).toHaveLength(40);
    expect(folderName("...", "fallback")).toBe("fallback");
  });
});

// ---------- pure helpers ----------

describe("helpers", () => {
  test("tags: lowercased, collapsed, 40 chars, de-duplicated, 12 max", () => {
    expect(normalizeTags("  Big   Deal , big deal, x")).toEqual(["big deal", "x"]);
    expect(normalizeTags(Array.from({ length: 20 }, (_, i) => `t${i}`))).toHaveLength(12);
    expect(normalizeTags("y".repeat(50))[0]).toHaveLength(40);
  });

  test("scope nests subtasks and keeps parents whose subtask involves the person", () => {
    const items = [
      { id: 1, parentId: null, projectId: 5, status: "To Do", assignees: [] },
      { id: 2, parentId: 1, projectId: 5, status: "To Do", assignees: [{ id: 7 }] },
      { id: 3, parentId: 99, projectId: null, status: "To Do", assignees: [] },
    ];
    const s = scopeTasks(items, { meId: 7, assignee: "me" });
    expect(s.top.map((t) => t.id)).toEqual([1]);
    expect(s.top[0]!.subtasks.map((t) => t.id)).toEqual([2]);
    expect(s.all.map((t) => t.id)).toEqual([2]);
    expect(scopeTasks(items, { meId: 7 }).top.map((t) => t.id)).toEqual([1, 3]);
    expect(scopeTasks(items, { meId: 7, project: 5 }).top.map((t) => t.id)).toEqual([1]);
  });

  test("the feed groups by day, collapses date runs within 10 minutes and formats dates", () => {
    const at = (min: number) => new Date(Date.UTC(2026, 10, 26, 4, min)).toISOString(); // 9:30 IST + min
    const feed = groupFeed([
      {
        id: 1,
        kind: "activity",
        body: "set due date to 2026-11-27",
        userId: 1,
        userName: "A",
        createdAt: at(30),
      },
      {
        id: 2,
        kind: "activity",
        body: "set due date to 2026-11-28",
        userId: 1,
        userName: "A",
        createdAt: at(35),
      },
      { id: 3, kind: "comment", body: "ok 2026-11-28", userId: 1, userName: "A", createdAt: at(36) },
      {
        id: 4,
        kind: "activity",
        body: "set due date to 2026-11-29",
        userId: 1,
        userName: "A",
        createdAt: at(37),
      },
      {
        id: 5,
        kind: "activity",
        body: "attached 2026-11-29.pdf",
        userId: 1,
        userName: "A",
        createdAt: at(38),
      },
    ]);
    expect(feed).toHaveLength(1);
    expect(feed[0]!.label).toBe("Thursday, 26 November");
    expect(feed[0]!.events.map((e) => e.shown)).toEqual([
      "set due date to 28 Nov 2026",
      "ok 2026-11-28",
      "set due date to 29 Nov 2026",
      "attached 2026-11-29.pdf",
    ]);
    expect(feed[0]!.events[0]!.time).toBe("10:05 AM");
  });
});
