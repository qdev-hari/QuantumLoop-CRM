// Who sees a task (_can_see_task, app.py L4640; SPEC 12.3). Being assigned to one task of a project
// reveals the whole project and all its tasks (K6), via visibleProjectIds.
import { type SQL, sql } from "drizzle-orm";
import { workTaskAssignees, workTasks } from "../../db/schema";
import type { CurrentUser } from "../../lib/context";
import { visibleProjectIds } from "../projects/policy";

export function visibleTasks(user: Pick<CurrentUser, "id" | "role">): SQL {
  if (user.role === "manager") return sql`true`;
  return sql`(${workTasks.projectId} IS NULL
    OR ${workTasks.createdBy} = ${user.id}
    OR EXISTS (SELECT 1 FROM ${workTaskAssignees} WHERE ${workTaskAssignees.taskId} = ${workTasks.id} AND ${workTaskAssignees.userId} = ${user.id})
    OR ${workTasks.projectId} IN ${visibleProjectIds(user)})`;
}

/** A manager or the task's creator may delete it. */
export function canDeleteTask(user: Pick<CurrentUser, "id" | "role">, task: { createdBy: number | null }) {
  return user.role === "manager" || task.createdBy === user.id;
}
