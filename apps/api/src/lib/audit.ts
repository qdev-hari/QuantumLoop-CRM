// Audit trail writers. They take the transaction handle, so the log row commits or rolls back
// with the change it describes (PLAN 7.3). Strings must match the Flask app character for character.
import type { Tx } from "../db/client";
import { activityLogs, leadActivities, projectActivities, workTaskEvents } from "../db/schema";
import type { CurrentUser } from "./context";

type Actor = Pick<CurrentUser, "id" | "name"> | null | undefined;

export async function logActivity(
  tx: Tx,
  actor: Actor,
  action: string,
  entityType: string,
  entityId: number | null = null,
  entityLabel = "",
  details = "",
) {
  await tx.insert(activityLogs).values({
    userId: actor?.id ?? null,
    userName: actor?.name ?? "System",
    action,
    entityType,
    entityId,
    entityLabel,
    details,
  });
}

export async function logLeadEvent(tx: Tx, actor: Actor, leadId: number, event: string, detail = "") {
  await tx.insert(leadActivities).values({
    leadId,
    event,
    detail,
    userId: actor?.id ?? null,
    userName: actor?.name ?? "System",
  });
}

export async function logProjectEvent(tx: Tx, actor: Actor, projectId: number, event: string, detail = "") {
  await tx.insert(projectActivities).values({ projectId, userId: actor?.id ?? null, event, detail });
}

export async function logTaskEvent(
  tx: Tx,
  actor: Actor,
  taskId: number,
  body: string,
  kind: "activity" | "comment" = "activity",
  createdAt?: Date,
) {
  await tx.insert(workTaskEvents).values({
    taskId,
    userId: actor?.id ?? null,
    kind,
    body,
    ...(createdAt ? { createdAt } : {}),
  });
}
