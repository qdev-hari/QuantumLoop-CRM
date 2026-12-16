// Team Work: who is working on what right now, and what each person did on a day.
//
// "Working on" comes from the running task timer, else the status the person set today, else
// their last task activity. A day's summary is worked out from task timers (time per task and
// project) and task history (what they did), plus the note they write. Nothing here is copied:
// a corrected timer or a renamed task shows everywhere at once.
import type { ModuleKey } from "@crm/shared/access";
import { addDays, daysBetween, istToDate, todayIst } from "@crm/shared/time";
import { and, asc, sql as dsql, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { db } from "../../db/client";
import {
  attendanceDays,
  projects,
  roles,
  userRoles,
  users,
  workReports,
  workStatus,
  workTaskEvents,
  workTasks,
} from "../../db/schema";
import { accessOf } from "../../lib/access";
import type { CurrentUser, Viewer } from "../../lib/context";
import { badRequest, forbidden } from "../../lib/errors";
import { broadcast } from "../../lib/realtime";
import { type Ids, idsIn, seenIn, within } from "../../lib/scope";
import { afterCommit, transaction } from "../../lib/tx";
import { teamToday } from "../attendance/service";
import { visibleProjects } from "../projects/policy";
import { visibleTasks } from "../tasks/policy";

/** Without a timer or a fresh status, someone punched in counts as idle after this long. */
export const IDLE_MINUTES = 30;
const NOTE_MAX = 140;
const REPORT_MAX = 4000;

const changed = () => afterCommit(() => broadcast({ type: "invalidate", keys: ["team-work"] }));

/** [start, end) of an IST day. */
export function dayBounds(day: string) {
  return { start: istToDate(day), end: istToDate(addDays(day, 1)) };
}

const isDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d);

export type Member = { id: number; name: string; role: string };

/** Active people whose roles include a module, by name. */
export async function modulePeople(module: ModuleKey): Promise<Member[]> {
  const rows = await db
    .select({
      id: users.id,
      name: users.name,
      role: users.role,
      // "users"."id" in full: a lone column name here would mean the id of the role, not the person.
      held: dsql<Array<{ name: string; modules: string[] }>>`coalesce((
        SELECT json_agg(json_build_object('name', r.name, 'modules', r.modules))
        FROM ${userRoles} ur JOIN ${roles} r ON r.id = ur.role_id WHERE ur.user_id = "users"."id"
      ), '[]'::json)`,
    })
    .from(users)
    .where(isNull(users.deactivatedAt))
    .orderBy(asc(users.name));
  return rows
    .filter((r) => accessOf(r.role as CurrentUser["role"], r.held).modules.includes(module))
    .map(({ id, name, role }) => ({ id, name, role }));
}

// ---------- time from task timers ----------

export type TimeRow = {
  userId: number;
  taskId: number;
  title: string;
  projectId: number | null;
  projectName: string | null;
  seconds: number;
};

/** Seconds of task timer per person and task inside [start, end), a running timer counting to now. */
export async function timeByTask(
  start: Date,
  end: Date,
  now: Date,
  filter: { userId?: number; projectId?: number } = {},
): Promise<TimeRow[]> {
  const rows = await db.execute<{
    user_id: number;
    task_id: number;
    title: string;
    project_id: number | null;
    project_name: string | null;
    seconds: number;
  }>(sql`
    SELECT t.user_id, t.task_id, w.title, w.project_id, p.name AS project_name,
      sum(GREATEST(0, EXTRACT(EPOCH FROM (
        LEAST(coalesce(t.ended_at, ${now.toISOString()}::timestamptz), ${end.toISOString()}::timestamptz)
        - GREATEST(t.started_at, ${start.toISOString()}::timestamptz)))))::int AS seconds
    FROM work_task_time t
    JOIN ${workTasks} w ON w.id = t.task_id
    LEFT JOIN ${projects} p ON p.id = w.project_id
    WHERE t.user_id IS NOT NULL
      AND t.started_at < ${end.toISOString()}::timestamptz
      AND coalesce(t.ended_at, ${now.toISOString()}::timestamptz) > ${start.toISOString()}::timestamptz
      ${filter.userId ? sql`AND t.user_id = ${filter.userId}` : sql``}
      ${filter.projectId ? sql`AND w.project_id = ${filter.projectId}` : sql``}
    GROUP BY t.user_id, t.task_id, w.title, w.project_id, p.name
  `);
  return rows
    .map((r) => ({
      userId: r.user_id,
      taskId: r.task_id,
      title: r.title,
      projectId: r.project_id,
      projectName: r.project_name,
      seconds: Number(r.seconds),
    }))
    .filter((r) => r.seconds > 0);
}

/** Totals per project (null = tasks outside any project), largest first. */
export function byProject(rows: TimeRow[]) {
  const map = new Map<number | null, { projectId: number | null; name: string; seconds: number }>();
  for (const r of rows) {
    const key = r.projectId;
    const item = map.get(key) ?? { projectId: key, name: r.projectName ?? "No project", seconds: 0 };
    item.seconds += r.seconds;
    map.set(key, item);
  }
  return [...map.values()].sort((a, b) => b.seconds - a.seconds);
}

// ---------- the Now board ----------

export async function board(viewer: Viewer, now = new Date()) {
  const today = todayIst(now);
  const { start } = dayBounds(today);
  // Everyone's project is open to all, except where people are split into branches: there the board
  // shows whoever the person's role reaches, and at least their own branch.
  const reach = viewer.grants.see.team_work ?? "own";
  const only = viewer.branchIds.length ? await idsIn(viewer, reach === "own" ? "branch" : reach) : null;
  const people = (await modulePeople("team_work")).filter((p) => within(only, p.id));
  const ids = people.map((p) => p.id);
  if (!ids.length) return { today, people: [] };

  const [timers, statuses, lasts, attendance] = await Promise.all([
    db.execute<{
      user_id: number;
      task_id: number;
      title: string;
      project_id: number | null;
      project_name: string | null;
      started_at: Date;
    }>(sql`
      SELECT t.user_id, t.task_id, w.title, w.project_id, p.name AS project_name, t.started_at
      FROM work_task_time t JOIN ${workTasks} w ON w.id = t.task_id LEFT JOIN ${projects} p ON p.id = w.project_id
      WHERE t.ended_at IS NULL AND t.user_id IN ${ids}
    `),
    db
      .select({ s: workStatus, projectName: projects.name })
      .from(workStatus)
      .leftJoin(projects, eq(projects.id, workStatus.projectId))
      .where(and(inArray(workStatus.userId, ids), gte(workStatus.updatedAt, start))),
    // Each person's latest task activity today.
    db.execute<{
      user_id: number;
      task_id: number;
      title: string;
      project_id: number | null;
      project_name: string | null;
      body: string;
      kind: string;
      created_at: Date;
    }>(sql`
      SELECT DISTINCT ON (e.user_id) e.user_id, e.task_id, w.title, w.project_id, p.name AS project_name,
        e.body, e.kind, e.created_at
      FROM ${workTaskEvents} e JOIN ${workTasks} w ON w.id = e.task_id LEFT JOIN ${projects} p ON p.id = w.project_id
      WHERE e.user_id IN ${ids} AND e.created_at >= ${start.toISOString()}::timestamptz
      ORDER BY e.user_id, e.created_at DESC
    `),
    teamToday(now).catch(() => null),
  ]);

  // Task titles are shown only where the viewer can see the task; the project name always is.
  const taskIds = [...new Set([...timers.map((t) => t.task_id), ...lasts.map((l) => l.task_id)])];
  const visible = new Set(
    taskIds.length
      ? (
          await db
            .select({ id: workTasks.id })
            .from(workTasks)
            .where(and(inArray(workTasks.id, taskIds), visibleTasks(viewer)))
        ).map((r) => r.id)
      : [],
  );
  const task = (id: number, title: string) => ({ id, title: visible.has(id) ? title : null });

  const timerBy = new Map(timers.map((t) => [t.user_id, t]));
  const statusBy = new Map(statuses.map((s) => [s.s.userId, s]));
  const lastBy = new Map(lasts.map((l) => [l.user_id, l]));
  const attendanceBy = new Map((attendance?.people ?? []).map((p) => [p.id, p]));

  return {
    today,
    people: people.map((p) => {
      const timer = timerBy.get(p.id);
      const status = statusBy.get(p.id);
      const last = lastBy.get(p.id);
      const att = attendanceBy.get(p.id);
      let working: {
        source: "timer" | "status" | "last" | "none";
        project: { id: number; name: string } | null;
        task: { id: number; title: string | null } | null;
        note: string;
        since: Date | null;
        activity: string | null;
      };
      if (timer)
        working = {
          source: "timer",
          project: timer.project_id ? { id: timer.project_id, name: timer.project_name ?? "" } : null,
          task: task(timer.task_id, timer.title),
          note: status?.s.note ?? "",
          since: new Date(timer.started_at),
          activity: null,
        };
      else if (status)
        working = {
          source: "status",
          project: status.s.projectId ? { id: status.s.projectId, name: status.projectName ?? "" } : null,
          task: null,
          note: status.s.note,
          since: status.s.updatedAt,
          activity: null,
        };
      else if (last)
        working = {
          source: "last",
          project: last.project_id ? { id: last.project_id, name: last.project_name ?? "" } : null,
          task: task(last.task_id, last.title),
          note: "",
          since: new Date(last.created_at),
          activity: last.kind === "comment" ? "commented" : last.body.slice(0, 120),
        };
      else working = { source: "none", project: null, task: null, note: "", since: null, activity: null };
      const punchedIn = Boolean(att?.record && !att.record.punchOutAt);
      const idle =
        punchedIn &&
        working.source !== "timer" &&
        (!working.since || now.getTime() - working.since.getTime() > IDLE_MINUTES * 60_000);
      return {
        id: p.id,
        name: p.name,
        attendance: att ? { status: att.status, punchedIn, mode: att.record?.mode ?? null } : null,
        working,
        idle,
      };
    }),
  };
}

/** Projects the person may put in their status: those they can see that are not finished. */
export async function statusProjects(viewer: Viewer) {
  return db
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(and(visibleProjects(viewer), sql`${projects.status} NOT IN ('Completed', 'Cancelled')`))
    .orderBy(asc(projects.name));
}

export async function setStatus(viewer: Viewer, input: { projectId: number | null; note: string }) {
  const note = input.note.trim().slice(0, NOTE_MAX);
  if (!note && !input.projectId) throw badRequest("Choose a project or say what you are working on.");
  if (input.projectId) {
    const [ok] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, input.projectId), visibleProjects(viewer)));
    if (!ok) throw badRequest("Choose a project you are part of.");
  }
  await transaction(async (tx) => {
    const values = { projectId: input.projectId, note, updatedAt: new Date() };
    await tx
      .insert(workStatus)
      .values({ userId: viewer.id, ...values })
      .onConflictDoUpdate({ target: workStatus.userId, set: values });
    changed();
  });
}

export async function clearStatus(viewer: Viewer) {
  await transaction(async (tx) => {
    await tx.delete(workStatus).where(eq(workStatus.userId, viewer.id));
    changed();
  });
}

export async function myStatus(userId: number, now = new Date()) {
  const [row] = await db
    .select({ s: workStatus, projectName: projects.name })
    .from(workStatus)
    .leftJoin(projects, eq(projects.id, workStatus.projectId))
    .where(and(eq(workStatus.userId, userId), gte(workStatus.updatedAt, dayBounds(todayIst(now)).start)));
  return row
    ? {
        projectId: row.s.projectId,
        projectName: row.projectName,
        note: row.s.note,
        updatedAt: row.s.updatedAt,
      }
    : null;
}

// ---------- a person's day ----------

/** Only the person and those whose role reaches them see someone's day. */
export async function canSeeDay(viewer: Viewer, userId: number) {
  return viewer.id === userId || within(await seenIn(viewer, "team_work"), userId);
}

export async function daySummary(viewer: Viewer, userId: number, day: string, now = new Date()) {
  if (!isDay(day)) throw badRequest("Choose a day.");
  if (!(await canSeeDay(viewer, userId))) throw forbidden("Only their managers can see other people's days.");
  const { start, end } = dayBounds(day);
  const [[person], time, events, [report], [att]] = await Promise.all([
    db.select({ id: users.id, name: users.name }).from(users).where(eq(users.id, userId)),
    timeByTask(start, end, now, { userId }),
    db.execute<{
      id: number;
      task_id: number;
      title: string;
      project_name: string | null;
      kind: string;
      body: string;
      created_at: Date;
    }>(sql`
      SELECT e.id, e.task_id, w.title, p.name AS project_name, e.kind, e.body, e.created_at
      FROM ${workTaskEvents} e JOIN ${workTasks} w ON w.id = e.task_id LEFT JOIN ${projects} p ON p.id = w.project_id
      WHERE e.user_id = ${userId} AND e.created_at >= ${start.toISOString()}::timestamptz AND e.created_at < ${end.toISOString()}::timestamptz
      ORDER BY e.created_at
      LIMIT 300
    `),
    db
      .select()
      .from(workReports)
      .where(and(eq(workReports.userId, userId), eq(workReports.day, day))),
    db
      .select()
      .from(attendanceDays)
      .where(and(eq(attendanceDays.userId, userId), eq(attendanceDays.day, day))),
  ]);
  if (!person) throw badRequest("That person was not found.");
  const completed = events.filter((e) => e.kind === "activity" && / to Complete$/.test(e.body));
  return {
    person,
    day,
    today: todayIst(now),
    editable: userId === viewer.id && day === todayIst(now),
    seconds: time.reduce((n, r) => n + r.seconds, 0),
    projects: byProject(time),
    tasks: time.sort((a, b) => b.seconds - a.seconds),
    completed: completed.map((e) => ({ taskId: e.task_id, title: e.title, projectName: e.project_name })),
    events: events.map((e) => ({
      id: e.id,
      taskId: e.task_id,
      title: e.title,
      projectName: e.project_name,
      kind: e.kind,
      body: e.body,
      at: e.created_at,
    })),
    report: report
      ? { done: report.done, blockers: report.blockers, plan: report.plan, updatedAt: report.updatedAt }
      : null,
    attendance: att ? { mode: att.mode, punchInAt: att.punchInAt, punchOutAt: att.punchOutAt } : null,
  };
}

/** Today's note; editable until the end of the day. */
export async function saveReport(
  viewer: Viewer,
  input: { done: string; blockers: string; plan: string },
  now = new Date(),
) {
  const values = {
    done: input.done.trim().slice(0, REPORT_MAX),
    blockers: input.blockers.trim().slice(0, REPORT_MAX),
    plan: input.plan.trim().slice(0, REPORT_MAX),
  };
  if (!values.done && !values.blockers && !values.plan)
    throw badRequest("Write at least what you did today.");
  const day = todayIst(now);
  await transaction(async (tx) => {
    await tx
      .insert(workReports)
      .values({ userId: viewer.id, day, ...values, submittedAt: now, updatedAt: now })
      .onConflictDoUpdate({
        target: [workReports.userId, workReports.day],
        set: { ...values, updatedAt: now },
      });
    changed();
  });
  return { day };
}

// ---------- managers ----------

/** Everyone's day: time, projects, completed tasks, notes, and who has not written one. */
export async function digest(day: string, now = new Date(), only: Ids = null) {
  if (!isDay(day)) throw badRequest("Choose a day.");
  const { start, end } = dayBounds(day);
  const [everyone, allTime, reports, atts, eventCounts] = await Promise.all([
    modulePeople("team_work"),
    timeByTask(start, end, now),
    db.select().from(workReports).where(eq(workReports.day, day)),
    db.select().from(attendanceDays).where(eq(attendanceDays.day, day)),
    db.execute<{ user_id: number; events: number; completed: number }>(sql`
      SELECT user_id, count(*)::int AS events,
        count(*) FILTER (WHERE kind = 'activity' AND body LIKE '% to Complete')::int AS completed
      FROM ${workTaskEvents} WHERE created_at >= ${start.toISOString()}::timestamptz AND created_at < ${end.toISOString()}::timestamptz AND user_id IS NOT NULL
      GROUP BY user_id
    `),
  ]);
  const people = everyone.filter((p) => within(only, p.id));
  const time = allTime.filter((t) => within(only, t.userId));
  const reportBy = new Map(reports.map((r) => [r.userId, r]));
  const attBy = new Map(atts.map((a) => [a.userId, a]));
  const countBy = new Map(eventCounts.map((c) => [c.user_id, c]));
  const rows = people.map((p) => {
    const mine = time.filter((t) => t.userId === p.id);
    const report = reportBy.get(p.id);
    const att = attBy.get(p.id);
    const counts = countBy.get(p.id);
    const seconds = mine.reduce((n, r) => n + r.seconds, 0);
    return {
      id: p.id,
      name: p.name,
      worked: Boolean(att || seconds || counts?.events),
      attendance: att ? { mode: att.mode, punchInAt: att.punchInAt, punchOutAt: att.punchOutAt } : null,
      seconds,
      projects: byProject(mine),
      completed: counts?.completed ?? 0,
      events: counts?.events ?? 0,
      report: report ? { done: report.done, blockers: report.blockers, plan: report.plan } : null,
    };
  });
  return {
    day,
    seconds: time.reduce((n, r) => n + r.seconds, 0),
    projects: byProject(time),
    people: rows,
    notSubmitted: rows.filter((r) => r.worked && !r.report).map((r) => ({ id: r.id, name: r.name })),
    blockers: rows.filter((r) => r.report?.blockers).length,
  };
}

/** Hours on one project (or all) per person and per day over a range of up to 92 days. */
export async function projectReport(
  projectId: number | null,
  from: string,
  to: string,
  now = new Date(),
  only: Ids = null,
) {
  if (!isDay(from) || !isDay(to) || to < from) throw badRequest("Choose a date range.");
  if (daysBetween(from, to) > 91) throw badRequest("Choose up to three months.");
  const days: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  const perDay = await Promise.all(
    days.map(async (d) => {
      const { start, end } = dayBounds(d);
      const rows = await timeByTask(start, end, now, projectId ? { projectId } : {});
      return { day: d, rows: rows.filter((r) => within(only, r.userId)) };
    }),
  );
  const names = new Map(
    (await db.select({ id: users.id, name: users.name }).from(users)).map((u) => [u.id, u.name]),
  );
  const people = new Map<
    number,
    { id: number; name: string; seconds: number; days: Record<string, number> }
  >();
  const projectTotals = new Map<string, number>();
  for (const { day, rows } of perDay)
    for (const r of rows) {
      const p = people.get(r.userId) ?? {
        id: r.userId,
        name: names.get(r.userId) ?? "Someone",
        seconds: 0,
        days: {},
      };
      p.seconds += r.seconds;
      p.days[day] = (p.days[day] ?? 0) + r.seconds;
      people.set(r.userId, p);
      const key = r.projectName ?? "No project";
      projectTotals.set(key, (projectTotals.get(key) ?? 0) + r.seconds);
    }
  const list = [...people.values()].sort((a, b) => b.seconds - a.seconds);
  return {
    projectId,
    from,
    to,
    days,
    seconds: list.reduce((n, p) => n + p.seconds, 0),
    people: list,
    projects: [...projectTotals.entries()]
      .map(([name, seconds]) => ({ name, seconds }))
      .sort((a, b) => b.seconds - a.seconds),
  };
}

/** For the dashboard. */
export async function workSummary(viewer: Viewer, now = new Date()) {
  const b = await board(viewer, now);
  return {
    workingNow: b.people.filter((p) => p.working.source === "timer").length,
    onProject: b.people.filter(
      (p) => (p.working.source === "timer" || p.working.source === "status") && p.working.project,
    ).length,
    idle: b.people.filter((p) => p.idle).length,
  };
}
