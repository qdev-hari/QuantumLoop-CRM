// Who sees and manages a project (SPEC 10, app.py L818-836).
import { type SQL, sql } from "drizzle-orm";
import { projectMembers, projects, workTaskAssignees, workTasks } from "../../db/schema";
import type { CurrentUser } from "../../lib/context";

/** Managers see every project; others see projects they manage, belong to, or have a task on. */
export function visibleProjects(user: Pick<CurrentUser, "id" | "role">): SQL {
  if (user.role === "manager") return sql`true`;
  return sql`(${projects.projectManagerId} = ${user.id}
    OR EXISTS (SELECT 1 FROM ${projectMembers} WHERE ${projectMembers.projectId} = ${projects.id} AND ${projectMembers.userId} = ${user.id})
    OR EXISTS (SELECT 1 FROM ${workTasks} JOIN ${workTaskAssignees} ON ${workTaskAssignees.taskId} = ${workTasks.id}
               WHERE ${workTasks.projectId} = ${projects.id} AND ${workTaskAssignees.userId} = ${user.id}))`;
}

/** Same rule for a project id column outside the projects table (e.g. work_tasks.project_id). */
export function visibleProjectIds(user: Pick<CurrentUser, "id" | "role">): SQL {
  return sql`(SELECT ${projects.id} FROM ${projects} WHERE ${visibleProjects(user)})`;
}

export function canManageProject(
  user: Pick<CurrentUser, "id" | "role">,
  project: { projectManagerId: number },
) {
  return user.role === "manager" || project.projectManagerId === user.id;
}
