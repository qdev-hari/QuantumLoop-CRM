// Roles: named sets of modules with a data-access level. Presets come with the app and cannot be
// edited; managers add custom roles and give each person one or more roles.
import {
  ACCESS_LEVELS,
  highestLevel,
  isModuleKey,
  type ModuleKey,
  PRESET_ROLES,
  presetFor,
  withRequiredModules,
} from "@crm/shared/access";
import { ROLES, type Role } from "@crm/shared/enums";
import { asc, sql as dsql, eq, inArray, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { managerOnly } from "../../auth/middleware";
import { db } from "../../db/client";
import { roles, userRoles, users } from "../../db/schema";
import { logActivity } from "../../lib/audit";
import { router } from "../../lib/context";
import { badRequest, conflict, found } from "../../lib/errors";
import { publishMany } from "../../lib/realtime";
import { afterCommit, type Tx, transaction } from "../../lib/tx";
import { idParam, str, v } from "../../lib/validate";
import { currentTenant } from "../../tenancy/context";

export const ROLE_NAME_MAX = 60;
type RoleRow = typeof roles.$inferSelect;
type Reader = Pick<typeof db, "select">;

/** Create or refresh the preset roles so they always match this release. Safe to repeat. */
export async function ensurePresetRoles() {
  for (const p of PRESET_ROLES) {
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

/** Their menus and permissions changed: have their open tabs reload who they are. */
function accessChanged(userIds: number[]) {
  if (userIds.length) afterCommit(() => publishMany(userIds, { type: "invalidate", keys: ["me"] }));
}

function roleInput(body: { name: string; description: string; level: string; modules: unknown[] }) {
  if (!body.name) throw badRequest("Enter a role name.", { name: "Enter a role name." });
  if (!(ROLES as readonly string[]).includes(body.level)) throw badRequest("Choose a data access level.");
  const unknown = body.modules.filter((m) => !isModuleKey(m));
  if (unknown.length) throw badRequest("That role includes a module this app does not have.");
  const modules = withRequiredModules(body.modules as ModuleKey[]);
  const company = currentTenant().modules;
  if (modules.some((m) => !company.includes(m)))
    throw badRequest("That role includes a module your company does not have.");
  if (!modules.length) throw badRequest("Choose at least one module.");
  if (modules.includes("field_visits") && body.level === "telecaller")
    throw badRequest('Field Sales needs the "Own records and field visits" or "Manager" data access level.');
  return { name: body.name, description: body.description, level: body.level as Role, modules };
}

async function nameTaken(name: string, exceptId?: number) {
  const rows = await db
    .select({ id: roles.id })
    .from(roles)
    .where(dsql`lower(${roles.name}) = ${name.toLowerCase()}`);
  return rows.some((r) => r.id !== exceptId);
}

const view = (r: RoleRow, userCount = 0) => ({
  id: r.id,
  name: r.name,
  description: r.description,
  level: r.level as Role,
  modules: (r.modules as ModuleKey[]).filter((m) => currentTenant().modules.includes(m)),
  preset: r.isPreset,
  userCount,
});

const roleBody = z.object({
  name: str(ROLE_NAME_MAX),
  description: str(200),
  level: z.string().default("telecaller"),
  modules: z.array(z.unknown()).max(50).default([]),
});

async function holders(reader: Reader, roleId: number, key: string | null) {
  const explicit = await reader
    .select({ userId: userRoles.userId })
    .from(userRoles)
    .where(eq(userRoles.roleId, roleId));
  const ids = explicit.map((r) => r.userId);
  // People with no explicit roles hold the preset named by their old role.
  if (key && (ROLES as readonly string[]).includes(key)) {
    const implied = await reader
      .select({ id: users.id })
      .from(users)
      .where(
        dsql`${users.role} = ${key} AND NOT EXISTS (SELECT 1 FROM ${userRoles} WHERE ${userRoles.userId} = ${users.id})`,
      );
    ids.push(...implied.map((r) => r.id));
  }
  return ids;
}

export const rolesRoutes = router()
  .use(managerOnly)

  .get("/", async (c) => {
    const read = () => db.select().from(roles).orderBy(asc(roles.isPreset), dsql`lower(${roles.name})`);
    let rows = await read();
    // The presets are written at start-up; if that was missed (a database migrated while the server
    // was already running), write them now.
    if (!rows.some((r) => r.isPreset)) {
      await ensurePresetRoles();
      rows = await read();
    }
    const list = [];
    for (const r of rows) list.push(view(r, (await holders(db, r.id, r.key)).length));
    c.header("Cache-Control", "no-store");
    return c.json({ roles: list, levels: ACCESS_LEVELS });
  })

  .post("/", v("json", roleBody), async (c) => {
    const me = c.get("user");
    const input = roleInput(c.req.valid("json"));
    if (await nameTaken(input.name)) throw conflict(`A role called "${input.name}" already exists.`);
    const row = await transaction(async (tx) => {
      const [created] = await tx.insert(roles).values(input).returning();
      await logActivity(tx, me, "Role Created", "role", created!.id, input.name, input.modules.join(", "));
      return created!;
    });
    return c.json({ role: view(row), message: `Role "${row.name}" created.` });
  })

  .patch("/:id", v("param", idParam), v("json", roleBody), async (c) => {
    const me = c.get("user");
    const { id } = c.req.valid("param");
    const role = found((await db.select().from(roles).where(eq(roles.id, id)))[0], "Role not found.");
    if (role.isPreset) throw badRequest("Preset roles cannot be changed. Duplicate it to make your own.");
    const input = roleInput(c.req.valid("json"));
    if (await nameTaken(input.name, id)) throw conflict(`A role called "${input.name}" already exists.`);
    // Modules the company does not have right now are not shown, so they are kept as they were.
    const company = currentTenant().modules as string[];
    const hidden = role.modules.filter((m) => !company.includes(m));
    const row = await transaction(async (tx) => {
      const [saved] = await tx
        .update(roles)
        .set({ ...input, modules: [...input.modules, ...hidden] })
        .where(eq(roles.id, id))
        .returning();
      // Everyone holding the role may now be on a different level.
      const ids = await holders(tx, id, null);
      for (const userId of ids) {
        const mine = await rolesOf(tx, userId, "telecaller");
        const level = highestLevel(mine.map((r) => r.level as Role));
        if (userId === me.id && level !== "manager")
          throw badRequest(
            "That would remove your own manager access. Give yourself another manager role first.",
          );
        await tx.update(users).set({ role: level }).where(eq(users.id, userId));
      }
      await logActivity(tx, me, "Role Updated", "role", id, input.name, input.modules.join(", "));
      accessChanged(ids);
      return saved!;
    });
    return c.json({ role: view(row), message: `Role "${row.name}" saved.` });
  })

  .delete("/:id", v("param", idParam), async (c) => {
    const me = c.get("user");
    const { id } = c.req.valid("param");
    const role = found((await db.select().from(roles).where(eq(roles.id, id)))[0], "Role not found.");
    if (role.isPreset) throw badRequest("Preset roles cannot be deleted.");
    const count = (await holders(db, id, null)).length;
    if (count)
      throw conflict(
        `${count} ${count === 1 ? "person has" : "people have"} this role. Give them another role first.`,
      );
    await transaction(async (tx) => {
      await tx.delete(roles).where(eq(roles.id, id));
      await logActivity(tx, me, "Role Deleted", "role", id, role.name, "");
    });
    return c.json({ ok: true, message: `Role "${role.name}" deleted.` });
  })

  // ---- a person's roles ----
  .get("/users/:id", v("param", idParam), async (c) => {
    const user = found(
      (
        await db
          .select()
          .from(users)
          .where(eq(users.id, c.req.valid("param").id))
      )[0],
      "User not found.",
    );
    const held = await rolesOf(db, user.id, user.role as Role);
    return c.json({ roleIds: held.map((r) => r.id) });
  })
  .put(
    "/users/:id",
    v("param", idParam),
    v("json", z.object({ roleIds: z.array(z.coerce.number().int().positive()).max(50) })),
    async (c) => {
      const me = c.get("user");
      const { id } = c.req.valid("param");
      const user = found((await db.select().from(users).where(eq(users.id, id)))[0], "User not found.");
      const chosen = await chosenRoles(c.req.valid("json").roleIds);
      if (id === me.id && highestLevel(chosen.map((r) => r.level as Role)) !== "manager")
        throw badRequest("You can't remove your own manager access.");
      const names = chosen.map((r) => r.name).join(", ");
      await transaction(async (tx) => {
        await setUserRoles(tx, id, chosen);
        await logActivity(tx, me, "User Roles Changed", "user", id, user.name, names);
        accessChanged([id]);
      });
      return c.json({ ok: true, message: `${user.name} now has: ${names}.` });
    },
  );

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
