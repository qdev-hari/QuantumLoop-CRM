// Loads what decides a person's view (roles, reach, branches) outside their own request.
import { and, eq, isNull, type SQL, sql } from "drizzle-orm";
import { db, type Tx } from "../db/client";
import { roles, userBranches, userRoles, users } from "../db/schema";
import { type HeldRole, heldGrants, heldWorksCases } from "./access";
import type { CurrentUser, Viewer } from "./context";

export async function viewersWhere(where: SQL | undefined, reader: Tx = db): Promise<Viewer[]> {
  const rows = await reader
    .select({
      id: users.id,
      role: users.role,
      held: sql<HeldRole[]>`coalesce((SELECT json_agg(json_build_object('name', r.name, 'modules', r.modules,
        'level', r.level, 'reach', r.reach, 'permissions', r.permissions))
        FROM ${userRoles} ur JOIN ${roles} r ON r.id = ur.role_id WHERE ur.user_id = "users"."id"), '[]'::json)`,
      branchIds: sql<number[]>`coalesce((SELECT json_agg(b.id) FROM (
        SELECT "users"."branch_id" AS id WHERE "users"."branch_id" IS NOT NULL
        UNION SELECT ub.branch_id FROM ${userBranches} ub WHERE ub.user_id = "users"."id") b), '[]'::json)`,
    })
    .from(users)
    .where(and(isNull(users.deactivatedAt), where));
  return rows.map((r) => {
    const role = r.role as CurrentUser["role"];
    return {
      id: r.id,
      role,
      branchIds: r.branchIds,
      grants: heldGrants(role, r.held),
      worksCases: heldWorksCases(role, r.held),
    };
  });
}

export const viewerOf = async (id: number) => (await viewersWhere(eq(users.id, id)))[0] ?? null;
