// Reading and giving roles. The routes are in routes.ts.
import { highestLevel, PRESET_ROLES, type PresetRole, presetFor } from "@crm/shared/access";
import type { Role } from "@crm/shared/enums";
import { asc, eq, inArray, isNotNull } from "drizzle-orm";
import { db, type Tx } from "../../db/client";
import { roles, userRoles, users } from "../../db/schema";
import { badRequest } from "../../lib/errors";
import { currentTenant } from "../../tenancy/context";

export type RoleRow = typeof roles.$inferSelect;
type Reader = Pick<typeof db, "select">;

/**
 * The preset roles a company gets. The job titles in PRESET_ROLES are the first company's own; others
 * get the same three levels under neutral names, and make the rest from templates.
 */
function presets(): PresetRole[] {
  if (currentTenant().isPrimary) return PRESET_ROLES;
  return [
    {
      ...presetFor("manager"),
      name: "Administrator",
      description: "Everything, including people, roles and settings.",
    },
    { ...presetFor("telecaller"), name: "Staff", description: "Their own work." },
    { ...presetFor("field_sales"), name: "Field staff", description: "Their own work and field visits." },
  ];
}

/** Create or refresh the preset roles so they always match this release. Safe to repeat. */
export async function ensurePresetRoles() {
  for (const p of presets()) {
    await db
      .insert(roles)
      .values({ ...p, isPreset: true })
      .onConflictDoUpdate({
        target: roles.key,
        set: { name: p.name, description: p.description, level: p.level, modules: p.modules, isPreset: true },
      });
  }
}

/**
 * The roles a person holds. Someone who was never given roles explicitly (everyone from before
 * roles existed) holds the preset that matches their old single role.
 */
export async function rolesOf(reader: Reader, userId: number, legacy: Role): Promise<RoleRow[]> {
  const held = await reader
    .select({ role: roles })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(eq(userRoles.userId, userId))
    .orderBy(asc(roles.name));
  if (held.length) return held.map((h) => h.role);
  return reader.select().from(roles).where(eq(roles.key, legacy));
}

/** Replace a person's roles and keep users.role (their level) in step. */
export async function setUserRoles(tx: Tx, userId: number, chosen: RoleRow[]) {
  await tx.delete(userRoles).where(eq(userRoles.userId, userId));
  await tx.insert(userRoles).values(chosen.map((r) => ({ userId, roleId: r.id })));
  const level = highestLevel(chosen.map((r) => r.level as Role));
  await tx.update(users).set({ role: level }).where(eq(users.id, userId));
  return level;
}

/** The roles for these ids; at least one, and all must exist. */
export async function chosenRoles(roleIds: number[]) {
  const ids = [...new Set(roleIds)];
  if (!ids.length) throw badRequest("Choose at least one role.");
  const rows = await db.select().from(roles).where(inArray(roles.id, ids)).orderBy(asc(roles.name));
  if (rows.length !== ids.length) throw badRequest("One of those roles no longer exists.");
  return rows;
}

/** The preset that stands for one of the three original roles. */
export async function presetRole(level: Role) {
  const [row] = await db.select().from(roles).where(eq(roles.key, level));
  if (row) return row;
  await ensurePresetRoles();
  return (
    await db
      .select()
      .from(roles)
      .where(eq(roles.key, presetFor(level).key))
  )[0]!;
}

/** Role names per user for the users list, including the implied preset for people without rows. */
export async function roleNamesByUser() {
  const explicit = await db
    .select({ userId: userRoles.userId, id: roles.id, name: roles.name })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .orderBy(asc(roles.name));
  const presets = await db.select().from(roles).where(isNotNull(roles.key));
  const byUser = new Map<number, Array<{ id: number; name: string }>>();
  for (const r of explicit)
    byUser.set(r.userId, [...(byUser.get(r.userId) ?? []), { id: r.id, name: r.name }]);
  return (userId: number, legacy: string) =>
    byUser.get(userId) ?? presets.filter((p) => p.key === legacy).map((p) => ({ id: p.id, name: p.name }));
}
