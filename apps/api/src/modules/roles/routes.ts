// Roles: named sets of modules with a data-access level. Presets come with the app and cannot be
// edited; managers add custom roles and give each person one or more roles.
import {
  ACCESS_LEVELS,
  highestLevel,
  isModuleKey,
  isPermission,
  type ModuleKey,
  PERMISSIONS,
  REACHES,
  type Reach,
  roleWithin,
  withRequiredModules,
} from "@crm/shared/access";
import { ROLES, type Role } from "@crm/shared/enums";
import { asc, sql as dsql, eq } from "drizzle-orm";
import { z } from "zod";
import { managerOnly, requirePermission } from "../../auth/middleware";
import { db } from "../../db/client";
import { roles, userRoles, users } from "../../db/schema";
import { changesIn, logActivity } from "../../lib/audit";
import { router } from "../../lib/context";
import { badRequest, conflict, forbidden, found } from "../../lib/errors";
import { publishMany } from "../../lib/realtime";
import { afterCommit, transaction } from "../../lib/tx";
import { idParam, str, v } from "../../lib/validate";
import { currentTenant } from "../../tenancy/context";
import { manageable } from "../users/manage";
import { chosenRoles, ensurePresetRoles, type RoleRow, rolesOf, setUserRoles } from "./service";

export const ROLE_NAME_MAX = 60;
type Reader = Pick<typeof db, "select">;

/** Their menus and permissions changed: have their open tabs reload who they are. */
function accessChanged(userIds: number[]) {
  if (userIds.length) afterCommit(() => publishMany(userIds, { type: "invalidate", keys: ["me"] }));
}

function roleInput(body: z.infer<typeof roleBody>) {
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
  const base = { name: body.name, description: body.description, level: body.level as Role, modules };
  if (base.level === "manager") return { ...base, reach: "all" as Reach, permissions: [] };
  if (!(REACHES as readonly string[]).includes(body.reach))
    throw badRequest("Choose whose records it opens.");
  const reach = body.reach as Reach;
  // A role that reaches nobody else has nothing to be allowed, and a permission needs its module.
  const permissions = PERMISSIONS.filter(
    (p) => reach !== "own" && body.permissions.includes(p.key) && (!p.module || modules.includes(p.module)),
  ).map((p) => p.key);
  return { ...base, reach, permissions };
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
  reach: (r.level === "manager" ? "all" : r.reach) as Reach,
  permissions: r.level === "manager" ? PERMISSIONS.map((p) => p.key) : r.permissions.filter(isPermission),
  preset: r.isPreset,
  userCount,
});

const roleBody = z.object({
  name: str(ROLE_NAME_MAX),
  description: str(200),
  level: z.string().default("telecaller"),
  modules: z.array(z.unknown()).max(50).default([]),
  reach: z.string().default("own"),
  permissions: z.array(z.string()).max(50).default([]),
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
  // Managers see every role. People who manage others see the ones they may give.
  .get("/", requirePermission("people.manage"), async (c) => {
    const me = c.get("user");
    const read = () => db.select().from(roles).orderBy(asc(roles.isPreset), dsql`lower(${roles.name})`);
    let rows = await read();
    // The presets are written at start-up; if that was missed (a database migrated while the server
    // was already running), write them now.
    if (!rows.some((r) => r.isPreset)) {
      await ensurePresetRoles();
      rows = await read();
    }
    const list = [];
    for (const r of rows)
      if (roleWithin(me, { ...r, level: r.level as Role }))
        list.push(view(r, (await holders(db, r.id, r.key)).length));
    c.header("Cache-Control", "no-store");
    return c.json({ roles: list, levels: ACCESS_LEVELS });
  })

  .post("/", managerOnly, v("json", roleBody), async (c) => {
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

  .patch("/:id", managerOnly, v("param", idParam), v("json", roleBody), async (c) => {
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
      await logActivity(
        tx,
        me,
        "Role Updated",
        "role",
        id,
        input.name,
        input.modules.join(", "),
        changesIn(role, input) ?? {},
      );
      accessChanged(ids);
      return saved!;
    });
    return c.json({ role: view(row), message: `Role "${row.name}" saved.` });
  })

  .delete("/:id", managerOnly, v("param", idParam), async (c) => {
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
  .get("/users/:id", requirePermission("people.manage"), v("param", idParam), async (c) => {
    const user = await manageable(c.get("user"), c.req.valid("param").id);
    const held = await rolesOf(db, user.id, user.role as Role);
    return c.json({ roleIds: held.map((r) => r.id) });
  })
  .put(
    "/users/:id",
    requirePermission("people.manage"),
    v("param", idParam),
    v("json", z.object({ roleIds: z.array(z.coerce.number().int().positive()).max(50) })),
    async (c) => {
      const me = c.get("user");
      const { id } = c.req.valid("param");
      const user = await manageable(me, id);
      const before = (await rolesOf(db, id, user.role as Role)).map((r) => r.name).join(", ");
      const chosen = await chosenRoles(c.req.valid("json").roleIds);
      if (id === me.id && highestLevel(chosen.map((r) => r.level as Role)) !== "manager")
        throw badRequest("You can't remove your own manager access.");
      if (!chosen.every((r) => roleWithin(me, { ...r, level: r.level as Role })))
        throw forbidden("You can only give roles no stronger than your own.");
      const names = chosen.map((r) => r.name).join(", ");
      await transaction(async (tx) => {
        await setUserRoles(tx, id, chosen);
        await logActivity(tx, me, "User Roles Changed", "user", id, user.name, names, {
          before: { roles: before },
          after: { roles: names },
        });
        accessChanged([id]);
      });
      return c.json({ ok: true, message: `${user.name} now has: ${names}.` });
    },
  );
