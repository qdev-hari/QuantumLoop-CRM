// Who may reassign, move, cancel and reopen a task, and who hears about it.
//
// A task is "controlled" when it is linked to a case, or when the company switched strict task rules on.
// Moving, reassigning, cancelling or reopening one is for whoever looks after it, with a reason that stays
// in its history. Any other task is as free as it always was.
import { CLOSED_TASKS, isClosedTask } from "@crm/shared/enums";
import { caseNumber } from "@crm/shared/records";
import { longDate } from "@crm/shared/time";
import { and, eq, inArray, notInArray } from "drizzle-orm";
import { db, type Tx } from "../../db/client";
import { taskSettings, users, workTaskAssignees, type workTasks } from "../../db/schema";
import { logActivity, logTaskEvent } from "../../lib/audit";
import type { CurrentUser } from "../../lib/context";
import { badRequest, forbidden } from "../../lib/errors";
import { allowedFor, assignableTo, within } from "../../lib/scope";
import { assertAssignable, caseFor, mayOnCase } from "../cases/policy";
import { changed as casesChanged, record } from "../cases/service";
import { notify, notifyTaskAssigned } from "../notifications/service";

type TaskRow = typeof workTasks.$inferSelect;

export async function strictTasks(reader: Tx = db) {
  const [row] = await reader.select().from(taskSettings).where(eq(taskSettings.id, 1));
  return row?.strict ?? false;
}

export async function assigneesOf(tx: Tx, taskId: number) {
  const rows = await tx
    .select({ id: users.id, name: users.name })
    .from(workTaskAssignees)
    .innerJoin(users, eq(users.id, workTaskAssignees.userId))
    .where(eq(workTaskAssignees.taskId, taskId))
    .orderBy(users.name);
  return rows;
}

export type TaskRules = { controlled: boolean; manage: boolean; mine: boolean };

export async function taskRules(tx: Tx, me: CurrentUser, task: TaskRow): Promise<TaskRules> {
  const controlled = task.caseId !== null || (await strictTasks(tx));
  const people = (await assigneesOf(tx, task.id)).map((p) => p.id);
  const mine = people.includes(me.id);
  if (me.role === "manager" || task.createdBy === me.id) return { controlled, manage: true, mine };
  if (task.caseId && (await mayOnCase(tx, me, task.caseId, "cases.manage")))
    return { controlled, manage: true, mine };
  const reach = await allowedFor(me, "tasks.manage", tx);
  const manage = [...people, task.createdBy].some((id) => id !== me.id && within(reach, id));
  return { controlled, manage, mine };
}

export function needManage(rules: TaskRules, what: string) {
  if (rules.controlled && !rules.manage)
    throw forbidden(`Only a manager or the person who created this task can ${what}.`);
}
export function needReason(needed: boolean, reason: string, message: string) {
  if (needed && !reason) throw badRequest(message, { reason: message });
}
/** On a controlled task, only the people it is given to and those who look after it change anything. */
export function needPart(rules: TaskRules) {
  if (rules.controlled && !rules.manage && !rules.mine)
    throw forbidden("This task is given to someone else.");
}

/** Notifications show on lock screens, so a task on a case is named by the case's number only. */
export const taskLabel = (t: Pick<TaskRow, "title" | "caseId">) =>
  t.caseId ? `Task on ${caseNumber(t.caseId)}` : t.title;

export async function tellTask(
  tx: Tx,
  me: CurrentUser,
  to: Iterable<number | null>,
  task: Pick<TaskRow, "id" | "title" | "caseId">,
  title: string,
  detail = "",
) {
  for (const userId of new Set(to))
    if (userId && userId !== me.id)
      await notify(tx, {
        userId,
        kind: "task_changed",
        taskId: task.id,
        actorId: me.id,
        title,
        body: [taskLabel(task), detail].filter(Boolean).join(". "),
      });
}

/** The case's history and the activity log, for tasks where who changed what matters. */
export async function noteTask(
  tx: Tx,
  me: CurrentUser,
  task: Pick<TaskRow, "id" | "title" | "caseId">,
  event: string,
  detail: string,
  more: NonNullable<Parameters<typeof logActivity>[7]> = {},
) {
  if (task.caseId) {
    await record(tx, me, task.caseId, event, [task.title, detail].filter(Boolean).join(": "), more);
    casesChanged();
  } else await logActivity(tx, me, event, "task", task.id, task.title, detail, more);
}

const listed = (names: string[]) => names.join(", ") || "nobody";

/** Give the task to exactly these people. */
export async function setAssignees(
  tx: Tx,
  me: CurrentUser,
  task: TaskRow,
  wantedIds: number[],
  rules: TaskRules,
  reason: string,
) {
  const before = await assigneesOf(tx, task.id);
  const had = new Set(before.map((p) => p.id));
  const after = wantedIds.length
    ? await tx
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(inArray(users.id, wantedIds))
        .orderBy(users.id)
    : [];
  const wanted = new Set(after.map((p) => p.id));
  const added = after.filter((p) => !had.has(p.id));
  const removed = before.filter((p) => !wanted.has(p.id));
  if (!added.length && !removed.length) return;
  needManage(rules, "change who it is given to");
  needReason(rules.controlled && removed.length > 0, reason, "Say why it is being given to someone else.");

  const reachable = await assignableTo(me, tx);
  const far = added.filter((p) => !within(reachable, p.id)).map((p) => p.name);
  if (far.length) throw badRequest(`${far.join(", ")} is in another branch. Choose someone from yours.`);
  // A task on a case opens that case to whoever gets it, so it takes the same permission as a visit.
  if (task.caseId)
    for (const p of added)
      if (p.id !== me.id) {
        await caseFor(tx, me, task.caseId, "cases.manage");
        await assertAssignable(tx, me, p.id);
      }

  const due = task.dueDate ? `Due ${longDate(task.dueDate)}` : "";
  for (const p of added) {
    await tx.insert(workTaskAssignees).values({ taskId: task.id, userId: p.id });
    await logTaskEvent(tx, me, task.id, `assigned this task to ${p.name}`);
    await notifyTaskAssigned(
      tx,
      me,
      p.id,
      task.id,
      rules.controlled ? [taskLabel(task), due, reason].filter(Boolean).join(". ") : task.title,
    );
  }
  if (removed.length)
    await tx.delete(workTaskAssignees).where(
      and(
        eq(workTaskAssignees.taskId, task.id),
        inArray(
          workTaskAssignees.userId,
          removed.map((p) => p.id),
        ),
      ),
    );
  for (const p of removed)
    await logTaskEvent(tx, me, task.id, `unassigned ${p.name}${reason ? `: ${reason}` : ""}`);
  if (!isClosedTask(task.status))
    await tellTask(
      tx,
      me,
      removed.map((p) => p.id),
      task,
      after.length
        ? `A task of yours went to ${listed(after.map((p) => p.name))}`
        : "You were taken off a task",
      [due, reason].filter(Boolean).join(". "),
    );
  if (rules.controlled) {
    const [from, to] = [listed(before.map((p) => p.name)), listed(after.map((p) => p.name))];
    await noteTask(
      tx,
      me,
      task,
      removed.length ? "Task Reassigned" : "Task Assigned",
      removed.length ? `${from} → ${to}` : to,
      { before: { assignees: from }, after: { assignees: to }, reason: reason || null },
    );
  }
}

const when = (t: { startDate: string | null; dueDate: string | null; dueTime: string | null }) =>
  t.dueDate
    ? `due ${longDate(t.dueDate)}${t.dueTime ? ` ${t.dueTime}` : ""}`
    : t.startDate
      ? `starts ${longDate(t.startDate)}`
      : "no date";
type Dates = Pick<TaskRow, "startDate" | "startTime" | "dueDate" | "dueTime">;

/**
 * Checks a change of dates, and tells people about it. Returns what to save with it, or null when nothing
 * moved.
 */
export async function moveDates(
  tx: Tx,
  me: CurrentUser,
  task: TaskRow,
  next: Dates,
  rules: TaskRules,
  reason: string,
) {
  const same = (["startDate", "startTime", "dueDate", "dueTime"] as const).every((k) => task[k] === next[k]);
  if (same) return null;
  needManage(rules, "change its dates");
  const had = Boolean(task.startDate || task.dueDate);
  needReason(rules.controlled && had, reason, "Say why the date is changing.");
  if (reason) await logTaskEvent(tx, me, task.id, `gave the reason: ${reason}`);
  if (had && rules.controlled) {
    await tellTask(
      tx,
      me,
      (await assigneesOf(tx, task.id)).map((p) => p.id),
      task,
      "A task of yours was moved",
      [`Now ${when(next)}`, reason].filter(Boolean).join(". "),
    );
    await noteTask(tx, me, task, "Task Rescheduled", `${when(task)} → ${when(next)}`, {
      before: { when: when(task) },
      after: { when: when(next) },
      reason: reason || null,
    });
  }
  return task.dueDate && next.dueDate !== task.dueDate
    ? { movedFrom: task.dueDate, moveReason: reason || null }
    : {};
}

/** Whether this status may be set, and why not. */
export function checkStatus(rules: TaskRules, from: string, to: string, reason: string) {
  needPart(rules);
  if (isClosedTask(from)) needManage(rules, "reopen or change it once it is finished");
  if (to === "Cancelled") needManage(rules, "cancel it");
  needReason(to === "Cancelled", reason, "Say why it is being cancelled.");
  needReason(to === "Unsuccessful", reason, "Say why it could not be done.");
  needReason(rules.controlled && isClosedTask(from) && !isClosedTask(to), reason, "Say why it is reopened.");
}

const STATUS_EVENTS: Record<string, [event: string, title: string]> = {
  Complete: ["Task Completed", "A task was completed"],
  Unsuccessful: ["Task Unsuccessful", "A task could not be done"],
  Cancelled: ["Task Cancelled", "A task was cancelled"],
};

/** After a status was saved: the people it concerns, and the history. */
export async function tellStatus(
  tx: Tx,
  me: CurrentUser,
  task: TaskRow,
  to: string,
  rules: TaskRules,
  reason: string,
) {
  const reopened = isClosedTask(task.status) && !isClosedTask(to);
  const known = reopened ? (["Task Reopened", "A task was reopened"] as const) : STATUS_EVENTS[to];
  if (!known) {
    if (task.caseId) await noteTask(tx, me, task, "Task Updated", `${task.status} → ${to}`);
    return;
  }
  const [event, title] = known;
  if (to === "Cancelled" || reopened || (rules.controlled && to !== "Complete"))
    await tellTask(
      tx,
      me,
      [...(await assigneesOf(tx, task.id)).map((p) => p.id), task.createdBy],
      task,
      title,
      reason,
    );
  if (rules.controlled || reason)
    await noteTask(tx, me, task, event, `${task.status} → ${to}`, {
      before: { status: task.status },
      after: { status: to },
      reason: reason || null,
    });
}

export const openTasks = (column: typeof workTasks.status) => notInArray(column, [...CLOSED_TASKS]);
