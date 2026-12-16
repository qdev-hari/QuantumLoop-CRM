import { beforeEach, describe, expect, test } from "bun:test";
import { addDays, istToDate, todayIst } from "@crm/shared/time";
import { and, eq } from "drizzle-orm";
import { db } from "../../db/client";
import {
  attendanceDays,
  notifications,
  projects,
  workReports,
  workTaskAssignees,
  workTaskEvents,
  workTasks,
  workTaskTime,
} from "../../db/schema";
import { client, makeUser, resetDb, type TestUser } from "../../test/helpers";
import { sendDigest, sendReminders } from "./jobs";
import { board, daySummary, digest } from "./service";

beforeEach(resetDb);

const at = (day: string, time: string) => istToDate(day, time);

async function project(name: string, manager: TestUser) {
  const [p] = await db.insert(projects).values({ name, projectManagerId: manager.id }).returning();
  return p!;
}

async function task(title: string, projectId: number | null, assignee?: TestUser) {
  const [t] = await db.insert(workTasks).values({ title, projectId }).returning();
  if (assignee) await db.insert(workTaskAssignees).values({ taskId: t!.id, userId: assignee.id });
  return t!;
}

async function timer(user: TestUser, taskId: number, start: Date, end: Date | null) {
  await db.insert(workTaskTime).values({
    taskId,
    userId: user.id,
    startedAt: start,
    endedAt: end,
    seconds: end ? Math.round((end.getTime() - start.getTime()) / 1000) : 0,
  });
}

async function event(user: TestUser, taskId: number, body: string, createdAt: Date, kind = "activity") {
  await db.insert(workTaskEvents).values({ taskId, userId: user.id, body, kind, createdAt });
}

describe("the Now board", () => {
  test("a running timer shows the project to everyone and the task only to those who can see it", async () => {
    const boss = await makeUser("manager");
    const asha = await makeUser("telecaller", "Asha");
    const bala = await makeUser("telecaller", "Bala");
    const site = await project("Kumar Textiles website", boss);
    const t = await task("Homepage design", site.id, asha);
    await timer(asha, t.id, new Date(Date.now() - 20 * 60_000), null);

    const seen = await client(bala).json("GET", "/api/team-work/board");
    const card = seen.people.find((p: { id: number }) => p.id === asha.id);
    expect(card.working).toMatchObject({
      source: "timer",
      project: { name: "Kumar Textiles website" },
      task: { id: t.id, title: null },
    });
    const managerView = await client(boss).json("GET", "/api/team-work/board");
    expect(managerView.people.find((p: { id: number }) => p.id === asha.id).working.task.title).toBe(
      "Homepage design",
    );
    // The person themself sees it too (they are assigned).
    const own = await client(asha).json("GET", "/api/team-work/board");
    expect(own.people.find((p: { id: number }) => p.id === asha.id).working.task.title).toBe(
      "Homepage design",
    );
  });

  test("without a timer: today's status, else the last activity; clearing works", async () => {
    const boss = await makeUser("manager");
    const asha = await makeUser("telecaller");
    const site = await project("Website", boss);
    const t = await task("Logo", site.id, asha);
    await event(asha, t.id, "changed status from In Progress to Complete", new Date(Date.now() - 5 * 60_000));
    let b = await board(boss);
    expect(b.people.find((p) => p.id === asha.id)!.working).toMatchObject({
      source: "last",
      activity: "changed status from In Progress to Complete",
    });

    await client(asha).json("PUT", "/api/team-work/status", {
      projectId: site.id,
      note: "Client call about content",
    });
    b = await board(boss);
    expect(b.people.find((p) => p.id === asha.id)!.working).toMatchObject({
      source: "status",
      project: { name: "Website" },
      note: "Client call about content",
    });
    await client(asha).json("DELETE", "/api/team-work/status");
    b = await board(boss);
    expect(b.people.find((p) => p.id === asha.id)!.working.source).toBe("last");
  });

  test("a status needs a project you are part of, or a note", async () => {
    const boss = await makeUser("manager");
    const asha = await makeUser("telecaller");
    const secret = await project("Private", boss);
    expect((await client(asha).put("/api/team-work/status", { projectId: secret.id, note: "" })).status).toBe(
      400,
    );
    expect((await client(asha).put("/api/team-work/status", { note: "  " })).status).toBe(400);
    await client(asha).json("PUT", "/api/team-work/status", { note: "Training" });
    const { status, projects: choices } = await client(asha).json("GET", "/api/team-work/status");
    expect(status.note).toBe("Training");
    expect(choices).toHaveLength(0);
  });
});

describe("a person's day", () => {
  test("time is cut at midnight; completed tasks and history are listed; the note is saved", async () => {
    const boss = await makeUser("manager");
    const asha = await makeUser("telecaller");
    const site = await project("Website", boss);
    const t = await task("Homepage", site.id, asha);
    const loose = await task("Admin work", null, asha);
    const day = todayIst();
    const yesterday = addDays(day, -1);
    await timer(asha, t.id, at(yesterday, "23:00"), at(day, "01:00")); // 1h counts today
    await timer(asha, loose.id, at(day, "02:00"), at(day, "02:30"));
    await event(asha, t.id, "changed status from In Progress to Complete", at(day, "01:00"));
    await event(asha, t.id, "Shared with the client", at(day, "01:05"), "comment");

    const d = await client(asha).json("GET", `/api/team-work/day?date=${day}`);
    expect(d.seconds).toBe(5400);
    expect(d.projects).toEqual([
      { projectId: site.id, name: "Website", seconds: 3600 },
      { projectId: null, name: "No project", seconds: 1800 },
    ]);
    expect(d.completed.map((c: { title: string }) => c.title)).toEqual(["Homepage"]);
    expect(d.events).toHaveLength(2);
    expect(d.editable).toBe(true);

    expect((await client(asha).put("/api/team-work/day/report", { done: "", blockers: "" })).status).toBe(
      400,
    );
    await client(asha).json("PUT", "/api/team-work/day/report", {
      done: "Finished the homepage",
      plan: "About page",
    });
    await client(asha).json("PUT", "/api/team-work/day/report", { done: "Finished the homepage and logo" });
    const again = await daySummary(asha, asha.id, day);
    expect(again.report).toMatchObject({ done: "Finished the homepage and logo", plan: "" });
    expect(await db.select().from(workReports)).toHaveLength(1);
  });

  test("only the person and managers see a day", async () => {
    const boss = await makeUser("manager");
    const asha = await makeUser("telecaller");
    const bala = await makeUser("telecaller");
    expect((await client(bala).get(`/api/team-work/day?userId=${asha.id}`)).status).toBe(403);
    expect((await client(boss).get(`/api/team-work/day?userId=${asha.id}`)).status).toBe(200);
    expect((await client(bala).get("/api/team-work/digest")).status).toBe(403);
  });
});

describe("managers", () => {
  // A Monday, so the default working days include it.
  const day = "2026-12-14";

  async function workedDay() {
    const boss = await makeUser("manager");
    const asha = await makeUser("telecaller", "Asha");
    const bala = await makeUser("telecaller", "Bala");
    const idle = await makeUser("telecaller", "Idle");
    const site = await project("Website", boss);
    const t = await task("Homepage", site.id, asha);
    const u = await task("Banner", site.id, bala);
    await timer(asha, t.id, at(day, "10:00"), at(day, "12:00"));
    await timer(bala, u.id, at(day, "11:00"), at(day, "12:30"));
    await db
      .insert(workReports)
      .values({ userId: asha.id, day, done: "Homepage", blockers: "Waiting for photos" });
    await db.insert(attendanceDays).values({
      userId: bala.id,
      day,
      mode: "office",
      punchInAt: at(day, "09:30"),
      punchOutAt: at(day, "18:00"),
    });
    return { boss, asha, bala, idle, site };
  }

  test("digest: hours per person and project, notes, and who has not written one", async () => {
    const { asha, bala, idle, site } = await workedDay();
    const d = await digest(day, at(day, "21:00"));
    expect(d.seconds).toBe(2 * 3600 + 1.5 * 3600);
    expect(d.projects).toEqual([{ projectId: site.id, name: "Website", seconds: 12600 }]);
    expect(d.people.find((p) => p.id === asha.id)!.report!.blockers).toBe("Waiting for photos");
    expect(d.notSubmitted.map((p) => p.id)).toEqual([bala.id]);
    expect(d.people.find((p) => p.id === idle.id)!.worked).toBe(false);
    expect(d.blockers).toBe(1);
  });

  test("project hours over a range, and the Excel export", async () => {
    const { boss, asha, site } = await workedDay();
    const r = await client(boss).json(
      "GET",
      `/api/team-work/projects?projectId=${site.id}&from=${day}&to=${day}`,
    );
    expect(r.seconds).toBe(12600);
    expect(r.people[0]).toMatchObject({ id: asha.id, seconds: 7200, days: { [day]: 7200 } });
    expect((await client(boss).get(`/api/team-work/projects?from=${day}&to=2027-06-01`)).status).toBe(400);

    const res = await client(boss).get(`/api/team-work/hours.xlsx?from=${day}&to=${day}`);
    expect(res.headers.get("content-type")).toContain("spreadsheetml");
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await res.arrayBuffer());
    const ws = wb.worksheets[0]!;
    expect(ws.getRow(1).values).toContain("Website");
    const asharow = ws.getRows(2, 3)!.find((row) => row.getCell(1).value === "Asha")!;
    expect(asharow.getCell(2).value).toBe(2);
  }, 30_000); // the first import of the Excel library can be slow

  test("the evening reminder and the managers' digest are sent once, on time", async () => {
    const { boss, bala } = await workedDay();
    expect(await sendReminders(at(day, "18:00"))).toBe(0);
    expect(await sendReminders(at(day, "18:35"))).toBe(1);
    expect(await sendReminders(at(day, "19:00"))).toBe(0);
    const [reminder] = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, bala.id), eq(notifications.kind, "teamwork_reminder")));
    expect(reminder!.title).toBe("Write today's work summary");

    expect(await sendDigest(at(day, "19:59"))).toBe(0);
    expect(await sendDigest(at(day, "20:01"))).toBe(1);
    expect(await sendDigest(at(day, "21:00"))).toBe(0);
    const [note] = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, boss.id), eq(notifications.kind, "teamwork_digest")));
    expect(note!.title).toBe("Today: 1 of 2 summaries in · 3.5h logged · 1 blocker");
  });

  test("dashboard summary: who is timing work, and who is on a project", async () => {
    const boss = await makeUser("manager");
    const asha = await makeUser("telecaller");
    const site = await project("Website", boss);
    const t = await task("Homepage", site.id, asha);
    await timer(asha, t.id, new Date(Date.now() - 60_000), null);
    const s = await client(boss).json("GET", "/api/team-work/summary");
    expect(s).toMatchObject({ workingNow: 1, onProject: 1 });
    expect((await client(asha).get("/api/team-work/summary")).status).toBe(403);
  });
});
