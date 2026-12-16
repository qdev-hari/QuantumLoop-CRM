// Whose records someone may see: their own, their team's, their branch's, their region's or everyone's.
import type { ModuleKey, PermissionKey, Reach } from "@crm/shared/access";
import { type SQL, sql } from "drizzle-orm";
import { db, type Tx } from "../db/client";
import { branches, users } from "../db/schema";
import type { Viewer } from "./context";

/** A subquery of the user ids inside a reach, always including the person. Null means everyone. */
export function peopleIn(viewer: Viewer, reach: Reach = "own"): SQL | null {
  if (reach === "all") return null;
  if (reach === "team")
    // UNION (not UNION ALL) also ends the walk if reporting lines ever form a circle.
    return sql`(WITH RECURSIVE team AS (
      SELECT id FROM ${users} WHERE id = ${viewer.id}
      UNION SELECT u.id FROM ${users} u JOIN team t ON u.reports_to = t.id
    ) SELECT id FROM team)`;
  if (reach === "own" || !viewer.branchIds.length)
    return sql`(SELECT id FROM ${users} WHERE id = ${viewer.id})`;
  const mine = sql.join(
    viewer.branchIds.map((id) => sql`${id}`),
    sql`, `,
  );
  if (reach === "branch")
    return sql`(SELECT id FROM ${users} WHERE id = ${viewer.id} OR branch_id IN (${mine}))`;
  return sql`(SELECT id FROM ${users} WHERE id = ${viewer.id} OR branch_id IN (
    SELECT b.id FROM ${branches} b WHERE b.id IN (${mine}) OR (b.region <> '' AND lower(b.region) IN (
      SELECT lower(r.region) FROM ${branches} r WHERE r.id IN (${mine})))))`;
}

/** The ids themselves, for work done in memory. Null means everyone. */
export async function idsIn(viewer: Viewer, reach: Reach | undefined, reader: Tx = db) {
  const people = peopleIn(viewer, reach);
  if (!people) return null;
  const rows = await reader.execute<{ id: number }>(people);
  return new Set(rows.map((r) => r.id));
}

export type Ids = ReadonlySet<number> | null;
export const within = (ids: Ids, id: number | null | undefined) =>
  ids === null || (id !== null && id !== undefined && ids.has(id));

/** People in both: an export covers only those someone may see and may export. */
export function both(a: Ids, b: Ids): Ids {
  if (a === null) return b;
  if (b === null) return a;
  return new Set([...a].filter((id) => b.has(id)));
}

export const seenIn = (viewer: Viewer, module: ModuleKey, reader: Tx = db) =>
  idsIn(viewer, viewer.grants.see[module], reader);
export const allowedFor = async (viewer: Viewer, permission: PermissionKey, reader: Tx = db): Promise<Ids> =>
  viewer.grants.can[permission] ? idsIn(viewer, viewer.grants.can[permission], reader) : new Set<number>();

/**
 * Whom someone may give a task to. People split into branches stay with their own branches and whoever
 * their role reaches; without branches it is anyone, as it always was.
 */
export async function assignableTo(viewer: Viewer, reader: Tx = db): Promise<Ids> {
  if (viewer.role === "manager" || !viewer.branchIds.length) return null;
  const [near, reached] = [await idsIn(viewer, "branch", reader), await seenIn(viewer, "tasks", reader)];
  return near && reached && new Set([...near, ...reached]);
}
