// Task business rules (app.py L4596-4730, L5085-5685).

import { seesOthers } from "@crm/shared/access";
import {
  type ClosedAs,
  caseNumber,
  closedAs as endOf,
  findStage,
  firstStage,
  moveProblem,
  stageLabel,
} from "@crm/shared/records";
import { durationLabel, todayIst } from "@crm/shared/time";
import { and, asc, eq, inArray, isNotNull, isNull, type SQL, sql } from "drizzle-orm";
import { db, type Tx } from "../../db/client";
import {
  projects,
  users,
  workTaskAssignees,
  workTaskEvents,
  workTaskFiles,
  workTasks,
  workTaskTags,
  workTaskTime,
} from "../../db/schema";
import { logProjectEvent, logTaskEvent } from "../../lib/audit";
import type { CurrentUser } from "../../lib/context";
import { badRequest, notFound } from "../../lib/errors";
import { broadcast, publish } from "../../lib/realtime";
import { afterCommit } from "../../lib/tx";
import { taskConfig } from "../customize/service";
import { notifyTaskAssigned } from "../notifications/service";
import { momentLabel, nextOccurrence, REPEAT_LABELS } from "./logic";
import { visibleTasks } from "./policy";
import { checkStatus, strictTasks, taskRules, tellStatus } from "./rules";

export type TaskRow = typeof workTasks.$inferSelect;

/** The task if this user may see it; otherwise 404, the same answer as for a missing task. */
export async function getVisibleTask(tx: Tx, user: CurrentUser, id: number): Promise<TaskRow> {
  const [row] = await tx
    .select()
    .from(workTasks)
    .where(and(eq(workTasks.id, id), visibleTasks(user)))
    .limit(1);
  if (!row) throw notFound("Task not found, or it's not visible to your account.");
  return row;
}

/** Tasks as the views show them: assignees, tags, subtask ids, counts and tracked time. */
export async function taskItems(where: SQL | undefined) {
  const rows = await db
    .select({
      id: workTasks.id,
      parentId: workTasks.parentId,
      projectId: workTasks.projectId,
      projectName: projects.name,
      title: workTasks.title,
      hasDescription: sql<boolean>`coalesce(${workTasks.description}, '') <> ''`,
      status: workTasks.status,
      priority: workTasks.priority,
      startDate: workTasks.startDate,
      dueDate: workTasks.dueDate,
      startTime: workTasks.startTime,
      dueTime: workTasks.dueTime,
      estimateMinutes: workTasks.estimateMinutes,
      repeat: workTasks.repeat,
      createdBy: workTasks.createdBy,
      createdAt: workTasks.createdAt,
      updatedAt: workTasks.updatedAt,
      completedAt: workTasks.completedAt,
      caseId: workTasks.caseId,
      movedFrom: workTasks.movedFrom,
      moveReason: workTasks.moveReason,
      closeReason: workTasks.closeReason,
      closedAs: workTasks.closedAs,
      custom: workTasks.custom,
    })
    .from(workTasks)
    .leftJoin(projects, eq(projects.id, workTasks.projectId))
    .where(where)
    .orderBy(asc(workTasks.id));
  const strict = await strictTasks();
  const ids = rows.map((r) => r.id);
  const people = new Map<number, Array<{ id: number; name: string }>>();
  const tags = new Map<number, string[]>();
  const subs = new Map<number, number[]>();
  const counts = new Map<number, { comments: number; files: number }>();
  const tracked = new Map<number, { seconds: number; running: boolean }>();
  if (ids.length) {
    const [a, t, s, c, f, tm] = await Promise.all([
      db
        .select({ taskId: workTaskAssignees.taskId, id: users.id, name: users.name })
        .from(workTaskAssignees)
        .innerJoin(users, eq(users.id, workTaskAssignees.userId))
        .where(inArray(workTaskAssignees.taskId, ids))
        .orderBy(asc(users.name)),
      db.select().from(workTaskTags).where(inArray(workTaskTags.taskId, ids)).orderBy(asc(workTaskTags.tag)),
      db
        .select({ id: workTasks.id, parentId: workTasks.parentId })
        .from(workTasks)
        .where(inArray(workTasks.parentId, ids))
        .orderBy(asc(workTasks.id)),
      db
        .select({ taskId: workTaskEvents.taskId, n: sql<number>`count(*)::int` })
        .from(workTaskEvents)
        .where(and(inArray(workTaskEvents.taskId, ids), eq(workTaskEvents.kind, "comment")))
        .groupBy(workTaskEvents.taskId),
      db
        .select({ taskId: workTaskFiles.taskId, n: sql<number>`count(*)::int` })
        .from(workTaskFiles)
        .where(inArray(workTaskFiles.taskId, ids))
        .groupBy(workTaskFiles.taskId),
      db
        .select({
          taskId: workTaskTime.taskId,
          seconds: sql<number>`coalesce(sum(${workTaskTime.seconds}) FILTER (WHERE ${workTaskTime.endedAt} IS NOT NULL), 0)::int`,
          running: sql<boolean>`bool_or(${workTaskTime.endedAt} IS NULL AND ${workTaskTime.userId} IS NOT NULL)`,
        })
        .from(workTaskTime)
        .where(inArray(workTaskTime.taskId, ids))
        .groupBy(workTaskTime.taskId),
    ]);
    for (const r of a) people.set(r.taskId, [...(people.get(r.taskId) ?? []), { id: r.id, name: r.name }]);
    for (const r of t) tags.set(r.taskId, [...(tags.get(r.taskId) ?? []), r.tag]);
    for (const r of s) subs.set(r.parentId!, [...(subs.get(r.parentId!) ?? []), r.id]);
    for (const r of c) counts.set(r.taskId, { comments: r.n, files: 0 });
    for (const r of f) counts.set(r.taskId, { comments: counts.get(r.taskId)?.comments ?? 0, files: r.n });
    for (const r of tm) tracked.set(r.taskId, { seconds: r.seconds, running: !!r.running });
  }
  return rows.map(({ projectName, ...r }) => ({
    ...r,
    caseNumber: r.caseId ? caseNumber(r.caseId) : null,
    /** Moving, reassigning and cancelling it take a reason (rules.ts). */
    controlled: strict || r.caseId !== null,
    project: r.projectId && projectName !== null ? { id: r.projectId, name: projectName } : null,
    assignees: people.get(r.id) ?? [],
    tags: tags.get(r.id) ?? [],
    subtaskIds: subs.get(r.id) ?? [],
    comments: counts.get(r.id)?.comments ?? 0,
    files: counts.get(r.id)?.files ?? 0,
    trackedSeconds: tracked.get(r.id)?.seconds ?? 0,
    timerRunning: tracked.get(r.id)?.running ?? false,
  }));
}

export type TaskItem = Awaited<ReturnType<typeof taskItems>>[number];

/** Mirror a task change into its project's activity feed (_note_on_project). */
export async function noteOnProject(
  tx: Tx,
  actor: CurrentUser,
  projectId: number | null,
  event: string,
  detail: string,
) {
  if (!projectId) return;
  await logProjectEvent(tx, actor, projectId, event, detail);
  await tx.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, projectId));
}

/** A file belongs to the one record it was put on. */
const withoutFiles = (custom: TaskRow["custom"]) =>
  Object.fromEntries(
    Object.entries(custom).filter(([, v]) => v === null || typeof v !== "object" || Array.isArray(v)),
  );

/** _spawn_next_task: open the next occurrence of a completed repeating task, once. */
export async function spawnNextTask(tx: Tx, actor: CurrentUser, task: TaskRow) {
  if (!task.repeat || task.nextTaskId) return null;
  const next = nextOccurrence(
    { startDate: task.startDate, dueDate: task.dueDate, repeat: task.repeat },
    todayIst(),
  );
  const [created] = await tx
    .insert(workTasks)
    .values({
      parentId: task.parentId,
      projectId: task.projectId,
      caseId: task.caseId,
      title: task.title,
      description: task.description,
      status: firstStage(await taskConfig(tx)),
      custom: withoutFiles(task.custom),
      priority: task.priority,
      startDate: next.startDate,
      startTime: task.startTime,
      dueDate: next.dueDate,
      dueTime: task.dueTime,
      estimateMinutes: task.estimateMinutes,
      repeat: task.repeat,
      createdBy: task.createdBy,
    })
    .returning({ id: workTasks.id });
  const newId = created!.id;
  const tags = await tx
    .select({ tag: workTaskTags.tag })
    .from(workTaskTags)
    .where(eq(workTaskTags.taskId, task.id));
  if (tags.length) await tx.insert(workTaskTags).values(tags.map((t) => ({ taskId: newId, tag: t.tag })));
  const people = await tx
    .select({ userId: workTaskAssignees.userId })
    .from(workTaskAssignees)
    .where(eq(workTaskAssignees.taskId, task.id));
  for (const p of people) {
    await tx.insert(workTaskAssignees).values({ taskId: newId, userId: p.userId });
    await notifyTaskAssigned(tx, actor, p.userId, newId, task.title);
  }
  await tx.update(workTasks).set({ nextTaskId: newId }).where(eq(workTasks.id, task.id));
  const label = (REPEAT_LABELS[task.repeat] ?? "").toLowerCase();
  await logTaskEvent(tx, actor, newId, `created this task, which repeats ${label}`);
  await logTaskEvent(
    tx,
    actor,
    task.id,
    `opened the next one for ${momentLabel(next.dueDate ?? next.startDate)}`,
  );
  return newId;
}

/** _set_task_status. `task` must hold the saved values (C12), so a repeat set in the same save counts. */
export async function setTaskStatus(tx: Tx, actor: CurrentUser, task: TaskRow, status: string, reason = "") {
  if (status === task.status) return false;
  const config = await taskConfig(tx);
  const target = findStage(config, status);
  if (!target) throw badRequest("Choose a valid status.");
  const closedAs: ClosedAs | null = endOf(config, status);
  const rules = await taskRules(tx, actor, task);
  checkStatus(rules, task.closedAs, closedAs, reason);
  const problem = moveProblem(config, task.status, status, {
    manager: actor.role === "manager",
    oversees: (rules.controlled && rules.manage) || seesOthers(actor.grants, "tasks"),
  });
  if (problem) throw badRequest(problem);
  const now = new Date();
  const before = stageLabel(config, task.status);
  await tx
    .update(workTasks)
    .set({
      status,
      updatedAt: now,
      closedAs,
      completedAt: closedAs ? now : null,
      closeReason: closedAs && reason ? reason : null,
    })
    .where(eq(workTasks.id, task.id));
  await logTaskEvent(
    tx,
    actor,
    task.id,
    `changed status from ${before} to ${target.label}${reason ? `: ${reason}` : ""}`,
  );
  await tellStatus(tx, actor, task, { closedAs, label: target.label, before }, rules, reason);
  await noteOnProject(
    tx,
    actor,
    task.projectId,
    "Task status updated",
    `${task.title}: ${before} → ${target.label}`,
  );
  // A repeating task comes round again even when it could not be done. Cancelling one ends it.
  if (closedAs === "won" || closedAs === "lost") await spawnNextTask(tx, actor, task);
  return true;
}

// ---------- timers ----------

export type RunningTimer = { id: number; taskId: number; title: string; startedAt: string } | null;

export async function runningTimer(tx: Tx, userId: number): Promise<RunningTimer> {
  const [row] = await tx
    .select({
      id: workTaskTime.id,
      taskId: workTaskTime.taskId,
      title: workTasks.title,
      startedAt: workTaskTime.startedAt,
    })
    .from(workTaskTime)
    .innerJoin(workTasks, eq(workTasks.id, workTaskTime.taskId))
    .where(and(eq(workTaskTime.userId, userId), isNull(workTaskTime.endedAt)))
    .limit(1);
  return row ? { ...row, startedAt: row.startedAt.toISOString() } : null;
}

/** Stop the person's running timer, writing "tracked {label}" on its task. */
export async function stopRunningTimer(tx: Tx, actor: CurrentUser) {
  const timer = await runningTimer(tx, actor.id);
  if (!timer) return null;
  const ended = new Date();
  const seconds = Math.max(0, Math.floor((ended.getTime() - new Date(timer.startedAt).getTime()) / 1000));
  await tx.update(workTaskTime).set({ endedAt: ended, seconds }).where(eq(workTaskTime.id, timer.id));
  await logTaskEvent(tx, actor, timer.taskId, `tracked ${durationLabel(seconds)}`);
  return timer;
}

export function publishTimer(userId: number, running: RunningTimer) {
  afterCommit(() => publish(userId, { type: "timer", running }));
}

/** Tell every open client that the task list (and these tasks' details) changed. */
export function publishTaskChange(...taskIds: Array<number | null | undefined>) {
  // "projects" refreshes project pages, whose task counts and time totals come from tasks.
  const keys = [
    "tasks",
    "projects",
    ...new Set(taskIds.filter((id): id is number => !!id).map((id) => `task:${id}`)),
  ];
  afterCommit(() => broadcast({ type: "invalidate", keys }));
}

/** All-time finished seconds per task (the "over estimate" flag uses these). */
export async function finishedSecondsByTask() {
  const rows = await db
    .select({ taskId: workTaskTime.taskId, seconds: sql<number>`sum(${workTaskTime.seconds})::int` })
    .from(workTaskTime)
    .where(isNotNull(workTaskTime.endedAt))
    .groupBy(workTaskTime.taskId);
  return new Map(rows.map((r) => [r.taskId, r.seconds]));
}
