// Notifications, unread counts and the live state payload (app.py L5685-5911, SPEC 13.3-13.4).

import type { LiveCounts, LiveState } from "@crm/shared/realtime";
import { caseNumber } from "@crm/shared/records";
import { addDays, shortDate, todayIst } from "@crm/shared/time";
import { and, asc, sql as dsql, eq, gt, isNull, ne, or } from "drizzle-orm";
import { db, type Tx } from "../../db/client";
import {
  chatGroupMembers,
  chatGroups,
  chatMessages,
  notifications,
  personalReminders,
  users,
  workTaskAssignees,
  workTasks,
} from "../../db/schema";
import type { CurrentUser } from "../../lib/context";
import { publish, pushCounts, setCountsProvider } from "../../lib/realtime";
import { allowedFor } from "../../lib/scope";
import { afterCommit } from "../../lib/tx";
import { viewerOf } from "../../lib/viewer";
import { perTenant } from "../../tenancy/context";
import { pendingCount } from "../attendance/requests";
import { queueEmail } from "../email/queue";

export async function liveCounts(
  userId: number,
): Promise<LiveCounts & { chatCursor: number; noteCursor: number }> {
  const [row] = await db.execute<{
    chat: number;
    tasks: number;
    leads: number;
    renewals: number;
    cases: number;
    chat_cursor: number;
    note_cursor: number;
    reminders: number;
    reminder_first: Date | null;
    manager: boolean | null;
    decides: boolean;
  }>(dsql`
    SELECT
      (SELECT count(*)::int FROM ${chatMessages} WHERE recipient_id = ${userId} AND is_read = false)
        + (SELECT count(*)::int FROM ${chatGroupMembers} gm JOIN ${chatMessages} m ON m.group_id = gm.group_id
            WHERE gm.user_id = ${userId} AND m.id > gm.last_read_id AND m.sender_id <> ${userId}) AS chat,
      (SELECT count(*)::int FROM ${notifications} WHERE user_id = ${userId} AND read_at IS NULL AND lead_id IS NULL AND renewal_id IS NULL
         AND kind NOT LIKE 'attendance%' AND case_id IS NULL) AS tasks,
      (SELECT count(*)::int FROM ${notifications} WHERE user_id = ${userId} AND read_at IS NULL AND case_id IS NOT NULL) AS cases,
      (SELECT count(*)::int FROM ${notifications} WHERE user_id = ${userId} AND read_at IS NULL AND renewal_id IS NOT NULL) AS renewals,
      (SELECT count(*)::int FROM ${notifications} WHERE user_id = ${userId} AND read_at IS NULL AND lead_id IS NOT NULL) AS leads,
      (SELECT coalesce(max(id), 0)::int FROM ${chatMessages} WHERE recipient_id = ${userId}
          OR group_id IN (SELECT group_id FROM ${chatGroupMembers} WHERE user_id = ${userId})) AS chat_cursor,
      (SELECT coalesce(max(id), 0)::int FROM ${notifications} WHERE user_id = ${userId}) AS note_cursor,
      (SELECT count(*)::int FROM ${personalReminders} WHERE user_id = ${userId} AND completed = false
         AND remind_at <= now() AND (snoozed_until IS NULL OR snoozed_until <= now())) AS reminders,
      (SELECT min(remind_at) FROM ${personalReminders} WHERE user_id = ${userId} AND completed = false
         AND remind_at <= now() AND (snoozed_until IS NULL OR snoozed_until <= now())) AS reminder_first,
      -- Whether their roles let them decide attendance; whose is worked out below.
      (SELECT role = 'manager' FROM ${users} WHERE id = ${userId}) AS manager,
      EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
        WHERE ur.user_id = ${userId} AND 'attendance.approve' = ANY(r.permissions)) AS decides
  `);
  const r = row!;
  // WFH days and attendance requests waiting for this person's decision.
  let attendance = 0;
  if (r.manager) attendance = await pendingCount();
  else if (r.decides) {
    const viewer = await viewerOf(userId);
    if (viewer) attendance = await pendingCount(await allowedFor(viewer, "attendance.approve"));
  }
  const first = r.reminder_first ? todayIst(new Date(r.reminder_first)) : null;
  return {
    chat: r.chat,
    tasks: r.tasks,
    leads: r.leads,
    renewals: r.renewals,
    cases: r.cases,
    // "all" deliberately leaves out lead notifications, as in Flask (SPEC 13.3). Attendance items
    // waiting for a manager sit in Workspace, so they count.
    all: r.chat + r.tasks + r.renewals + r.cases + attendance,
    remindersDue: r.reminders,
    attendance,
    remindersUrl: r.reminders && first ? `/reminders?day=${first}` : null,
    chatCursor: r.chat_cursor,
    noteCursor: r.note_cursor,
  };
}

setCountsProvider(async (userId) => ({ type: "counts", ...(await liveCounts(userId)) }));

export async function liveState(userId: number, chatAfter: number, noteAfter: number): Promise<LiveState> {
  const counts = await liveCounts(userId);
  const chats =
    chatAfter >= 0
      ? await db
          .select({
            id: chatMessages.id,
            from: chatMessages.senderId,
            name: users.name,
            body: dsql<string>`coalesce(nullif(substr(${chatMessages.body}, 1, 140), ''), 'Sent an attachment')`,
            group: chatMessages.groupId,
            groupName: chatGroups.name,
          })
          .from(chatMessages)
          .innerJoin(users, eq(users.id, chatMessages.senderId))
          .leftJoin(chatGroups, eq(chatGroups.id, chatMessages.groupId))
          .leftJoin(
            chatGroupMembers,
            and(eq(chatGroupMembers.groupId, chatMessages.groupId), eq(chatGroupMembers.userId, userId)),
          )
          .where(
            and(
              gt(chatMessages.id, chatAfter),
              or(
                and(eq(chatMessages.recipientId, userId), eq(chatMessages.isRead, false)),
                and(
                  ne(chatMessages.senderId, userId),
                  dsql`${chatMessages.id} > ${chatGroupMembers.lastReadId}`,
                ),
              ),
            ),
          )
          .orderBy(asc(chatMessages.id))
          .limit(20)
      : [];
  const notes =
    noteAfter >= 0
      ? await db
          .select({
            id: notifications.id,
            kind: notifications.kind,
            task: notifications.taskId,
            lead: notifications.leadId,
            case: notifications.caseId,
            meeting: notifications.meetingId,
            title: notifications.title,
            body: notifications.body,
          })
          .from(notifications)
          .where(
            and(
              eq(notifications.userId, userId),
              gt(notifications.id, noteAfter),
              isNull(notifications.readAt),
            ),
          )
          .orderBy(asc(notifications.id))
          .limit(20)
      : [];
  return { ...counts, chats, notes };
}

/** Insert a notification and push it to the recipient. */
export async function notify(
  tx: Tx,
  values: {
    userId: number;
    kind: string;
    title: string;
    body?: string | null;
    taskId?: number | null;
    leadId?: number | null;
    renewalId?: number | null;
    caseId?: number | null;
    meetingId?: number | null;
    actorId?: number | null;
    dueOn?: string | null;
  },
  { push = true } = {},
) {
  const [row] = await tx
    .insert(notifications)
    .values({ ...values, body: values.body ?? null })
    .onConflictDoNothing()
    .returning();
  if (row) await queueEmail(tx, row);
  if (row && push) {
    afterCommit(() => {
      publish(row.userId, {
        type: "notification",
        note: {
          id: row.id,
          kind: row.kind,
          task: row.taskId,
          lead: row.leadId,
          renewal: row.renewalId,
          case: row.caseId,
          meeting: row.meetingId,
          title: row.title,
          body: row.body,
        },
      });
      pushCounts(row.userId);
    });
  }
  return row;
}

export async function notifyTaskAssigned(
  tx: Tx,
  actor: CurrentUser,
  userId: number,
  taskId: number,
  title: string,
) {
  if (actor.id === userId) return;
  await notify(tx, {
    userId,
    kind: "task_assigned",
    taskId,
    actorId: actor.id,
    title: `${actor.name} assigned you a task`,
    body: title,
  });
}

export async function notifyTaskComment(
  tx: Tx,
  actor: CurrentUser,
  task: { id: number; title: string; createdBy: number | null; caseId?: number | null },
  comment: string,
) {
  const assignees = await tx
    .select({ userId: workTaskAssignees.userId })
    .from(workTaskAssignees)
    .innerJoin(users, eq(users.id, workTaskAssignees.userId))
    .where(eq(workTaskAssignees.taskId, task.id));
  const people = new Set<number>(assignees.map((a) => a.userId));
  if (task.createdBy) {
    const creator = await tx.select({ id: users.id }).from(users).where(eq(users.id, task.createdBy));
    if (creator.length) people.add(task.createdBy);
  }
  people.delete(actor.id);
  for (const userId of people) {
    await notify(tx, {
      userId,
      kind: "task_comment",
      taskId: task.id,
      actorId: actor.id,
      // What is written about a borrower stays inside the app: these show on lock screens.
      title: `${actor.name} commented on ${task.caseId ? `a task on ${caseNumber(task.caseId)}` : task.title.slice(0, 60)}`,
      body: task.caseId ? "" : comment.slice(0, 140),
    });
  }
}

/** Mark a user's unread notifications about a task, lead or case as read. */
export async function markRead(
  tx: Tx,
  userId: number,
  target: { taskId?: number; leadId?: number; caseId?: number },
) {
  const cond = target.taskId
    ? eq(notifications.taskId, target.taskId)
    : target.caseId
      ? eq(notifications.caseId, target.caseId)
      : eq(notifications.leadId, target.leadId!);
  const rows = await tx
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt), cond))
    .returning({ id: notifications.id });
  if (rows.length) afterCommit(() => pushCounts(userId));
}

// ---- due-date reminders (SPEC 13.3) ----

const dueCheckedOn = perTenant(() => new Map<number, string>());

/** Remind a user about open tasks due tomorrow, today, or overdue by at most 3 days. Once per IST day. */
export async function checkDueTasks(userId: number, force = false) {
  const today = todayIst();
  if (!force && dueCheckedOn().get(userId) === today) return 0;
  dueCheckedOn().set(userId, today);
  const rows = await db
    .select({
      id: workTasks.id,
      title: workTasks.title,
      caseId: workTasks.caseId,
      dueDate: workTasks.dueDate,
    })
    .from(workTasks)
    .innerJoin(workTaskAssignees, eq(workTaskAssignees.taskId, workTasks.id))
    .where(
      and(
        eq(workTaskAssignees.userId, userId),
        isNull(workTasks.closedAs),
        dsql`${workTasks.dueDate} BETWEEN ${addDays(today, -3)} AND ${addDays(today, 1)}`,
      ),
    );
  let made = 0;
  for (const row of rows) {
    const due = row.dueDate!;
    const [kind, title] =
      due > today
        ? ["task_due_soon", "Due tomorrow"]
        : due === today
          ? ["task_due", "Due today"]
          : ["task_overdue", `Overdue since ${shortDate(due).replace(/ \d{4}$/, "")}`];
    const inserted = await notify(db, {
      userId,
      kind: kind!,
      taskId: row.id,
      title: title!,
      body: row.caseId ? `Task on ${caseNumber(row.caseId)}` : row.title,
      dueOn: due,
    });
    if (inserted) made += 1;
  }
  return made;
}

export function resetDueCheck() {
  dueCheckedOn().clear();
}

export async function onSocketOpen(userId: number) {
  await checkDueTasks(userId);
  publish(userId, { type: "counts", ...(await liveCounts(userId)) });
}

/** Unread notifications for the bell menu. */
export async function recentNotifications(userId: number) {
  return db
    .select({
      id: notifications.id,
      kind: notifications.kind,
      title: notifications.title,
      body: notifications.body,
      taskId: notifications.taskId,
      leadId: notifications.leadId,
      renewalId: notifications.renewalId,
      caseId: notifications.caseId,
      meetingId: notifications.meetingId,
      createdAt: notifications.createdAt,
      readAt: notifications.readAt,
    })
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, userId),
        or(isNull(notifications.readAt), gt(notifications.createdAt, dsql`now() - interval '7 days'`)),
      ),
    )
    .orderBy(dsql`${notifications.id} desc`)
    .limit(40);
}

export async function markAllRead(userId: number) {
  await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
  pushCounts(userId);
}
