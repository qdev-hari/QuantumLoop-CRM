// Who sees a case, and who may work on it. Borrower data is shown only to the people a case is given to
// and to those whose role reaches it; everyone else gets "not found", the same as for no case at all.
import type { PermissionKey, Reach } from "@crm/shared/access";
import { and, eq, isNull, type SQL, sql } from "drizzle-orm";
import { db, type Tx } from "../../db/client";
import {
  branches,
  caseFollowups,
  cases,
  caseVisits,
  users,
  workTaskAssignees,
  workTasks,
} from "../../db/schema";
import type { CurrentUser, Viewer } from "../../lib/context";
import { badRequest, notFound } from "../../lib/errors";
import { allowedFor, peopleIn, within } from "../../lib/scope";
import { outer } from "../../lib/sqlx";
import { viewersWhere } from "../../lib/viewer";

/** Cases inside a reach, by the branch that works them, or by person where a case has no branch. */
export function casesIn(viewer: Viewer, reach: Reach | undefined): SQL {
  if (reach === "all") return sql`true`;
  if (!reach || reach === "own") return sql`false`;
  const people = peopleIn(viewer, reach)!;
  if (reach === "team") return sql`(${cases.assigneeId} IN ${people} OR ${cases.managerId} IN ${people})`;
  if (!viewer.branchIds.length) return sql`false`;
  const mine = sql.join(
    viewer.branchIds.map((id) => sql`${id}`),
    sql`, `,
  );
  const places =
    reach === "branch"
      ? sql`(${mine})`
      : sql`(SELECT b.id FROM ${branches} b WHERE b.id IN (${mine}) OR (b.region <> '' AND lower(b.region) IN (
          SELECT lower(r.region) FROM ${branches} r WHERE r.id IN (${mine}))))`;
  return sql`(${cases.branchId} IN ${places} OR (${cases.branchId} IS NULL AND ${cases.assigneeId} IN ${people}))`;
}

/** Given to them: the case itself, or a visit, follow-up or task on it that is still open. */
const givenTo = (id: number) => sql`(${cases.assigneeId} = ${id} OR ${cases.managerId} = ${id}
  OR EXISTS (SELECT 1 FROM ${caseVisits} v WHERE v.case_id = ${cases.id} AND v.assignee_id = ${id} AND v.status IN ('scheduled', 'started'))
  OR EXISTS (SELECT 1 FROM ${caseFollowups} f WHERE f.case_id = ${cases.id} AND f.owner_id = ${id} AND f.status = 'open')
  OR EXISTS (SELECT 1 FROM ${workTasks} t JOIN ${workTaskAssignees} a ON a.task_id = t.id
    WHERE t.case_id = ${cases.id} AND a.user_id = ${id} AND t.closed_as IS NULL))`;

export const visibleCases = (viewer: Viewer): SQL =>
  sql`(${givenTo(viewer.id)} OR ${casesIn(viewer, viewer.grants.see.cases)})`;

/** Whose visits and follow-ups someone sees: their own, and those on cases their role reaches. */
export const workOf = (
  viewer: Viewer,
  person: typeof caseVisits.assigneeId | typeof caseFollowups.ownerId,
): SQL => sql`(${person} = ${viewer.id} OR ${casesIn(viewer, viewer.grants.see.cases)})`;

/** Nobody works it: no assignee, or one who has left (D7). */
export const notAssigned = (): SQL =>
  sql`(${outer(cases.assigneeId)} IS NULL OR EXISTS (SELECT 1 FROM ${users} gone
    WHERE gone.id = ${outer(cases.assigneeId)} AND gone.deactivated_at IS NOT NULL))`;

export type CaseRow = typeof cases.$inferSelect;

async function oneCase(tx: Tx, id: number, where: SQL, lock: boolean): Promise<CaseRow | undefined> {
  const q = tx
    .select()
    .from(cases)
    .where(and(eq(cases.id, id), where));
  return (await (lock ? q.for("update") : q))[0];
}

export async function visibleCase(tx: Tx, viewer: Viewer, id: number, lock = false) {
  const row = await oneCase(tx, id, visibleCases(viewer), lock);
  if (!row) throw notFound("Case not found, or it's not yours to see.");
  return row;
}

/** May they do this to the case? Seeing it is not enough. */
export async function mayOnCase(tx: Tx, viewer: Viewer, id: number, permission: PermissionKey) {
  return Boolean(await oneCase(tx, id, casesIn(viewer, viewer.grants.can[permission]), false));
}

/** The case, if they hold the permission for it. Someone who only sees it is told why. */
export async function caseFor(
  tx: Tx,
  viewer: Viewer,
  id: number,
  permission: PermissionKey,
  lock = false,
): Promise<CaseRow> {
  const row = await visibleCase(tx, viewer, id, lock);
  if (!(await mayOnCase(tx, viewer, id, permission)))
    throw badRequest("Your role does not let you do that on this case. Ask its manager.");
  return row;
}

/** Working on a case (notes, files, follow-ups, payments): the people it is given to, and its managers. */
export async function mayWork(tx: Tx, viewer: Viewer, id: number) {
  return (
    Boolean(await oneCase(tx, id, givenTo(viewer.id), false)) ||
    (await mayOnCase(tx, viewer, id, "cases.manage"))
  );
}

/** Active people who can be given cases (D2), among those this person looks after. */
export async function assignable(viewer: Viewer, reader: Tx = db) {
  const only = await allowedFor(viewer, "cases.manage", reader);
  const list = await viewersWhere(undefined, reader);
  const ok = new Map(list.filter((v) => v.worksCases && within(only, v.id)).map((v) => [v.id, v] as const));
  const rows = await reader
    .select({ id: users.id, name: users.name, branchId: users.branchId })
    .from(users)
    .where(isNull(users.deactivatedAt))
    .orderBy(users.name);
  return rows
    .filter((r) => ok.has(r.id))
    .map((r) => ({ ...r, manages: Boolean(ok.get(r.id)!.grants.can["cases.manage"]) }));
}

export async function assertAssignable(tx: Tx, viewer: Viewer, id: number) {
  const person = (await assignable(viewer, tx)).find((p) => p.id === id);
  if (!person) throw badRequest("Choose an active person you look after whose role includes cases.");
  return person;
}

/** A case may only be put in a branch its editor looks after, or they could not see it again. */
export async function assertBranchAllowed(tx: Tx, me: CurrentUser, caseId: number) {
  if (!(await mayOnCase(tx, me, caseId, "cases.manage")))
    throw badRequest("Choose a branch you look after.", { branchId: "Choose a branch you look after." });
}
