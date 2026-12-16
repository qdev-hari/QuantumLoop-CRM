// Who sees a task (_can_see_task, app.py L4640; SPEC 12.3). Being assigned to one task of a project
// reveals the whole project and all its tasks (K6), via visibleProjectIds.
import { type SQL, sql } from "drizzle-orm";
import { workTaskAssignees, workTasks } from "../../db/schema";
import type { CurrentUser, Viewer } from "../../lib/context";
import { peopleIn } from "../../lib/scope";
import { visibleProjectIds } from "../projects/policy";

export function visibleTasks(user: Viewer): SQL {
  if (user.role === "manager") return sql`true`;
  const assigned = (who: SQL) =>
    sql`EXISTS (SELECT 1 FROM ${workTaskAssignees} WHERE ${workTaskAssignees.taskId} = ${workTasks.id} AND ${workTaskAssignees.userId} ${who})`;
  // Work of the people their role reaches.
  const reach = user.grants.see.tasks ?? "own";
  const people = peopleIn(user, reach);
  const theirs =
    reach === "own"
      ? sql``
      : people
        ? sql` OR ${workTasks.createdBy} IN ${people} OR ${assigned(sql`IN ${people}`)}`
        : sql` OR true`;
  // Tasks outside any project are everyone's, except where people are split into branches.
  const loose = user.branchIds.length ? sql`false` : sql`${workTasks.projectId} IS NULL`;
  return sql`(${loose}
    OR ${workTasks.createdBy} = ${user.id}
    OR ${assigned(sql`= ${user.id}`)}
    OR ${workTasks.projectId} IN ${visibleProjectIds(user)}${theirs})`;
}

/** A manager or the task's creator may delete it. */
export function canDeleteTask(user: Pick<CurrentUser, "id" | "role">, task: { createdBy: number | null }) {
  return user.role === "manager" || task.createdBy === user.id;
}
