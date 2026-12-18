// Audit trail writers. They take the transaction handle, so the log row commits or rolls back
// with the change it describes (PLAN 7.3). Strings must match the Flask app character for character.
import type { Tx } from "../db/client";
import { activityLogs, leadActivities, projectActivities, workTaskEvents } from "../db/schema";
import type { CurrentUser } from "./context";

// Someone from outside the company, such as platform support, has a name and no id here.
type Actor = Pick<CurrentUser, "id" | "name"> | { id: null; name: string } | null | undefined;

/** Only the fields that really change, for the log's before and after. Null when nothing does. */
export function changesIn(old: Record<string, unknown>, set: Record<string, unknown>) {
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(set)) {
    if (JSON.stringify(old[key] ?? null) === JSON.stringify(value ?? null)) continue;
    before[key] = old[key] ?? null;
    after[key] = value ?? null;
  }
  return Object.keys(after).length ? { before, after } : null;
}

export async function logActivity(
  tx: Tx,
  actor: Actor,
  action: string,
  entityType: string,
  entityId: number | null = null,
  entityLabel = "",
  details = "",
  more: { before?: Record<string, unknown>; after?: Record<string, unknown>; reason?: string | null } = {},
) {
  await tx.insert(activityLogs).values({
    ...more,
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
