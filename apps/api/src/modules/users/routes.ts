import { ROLES, type Role } from "@crm/shared/enums";
import { and, asc, sql as dsql, eq, ne, or } from "drizzle-orm";
import { z } from "zod";
import { managerOnly } from "../../auth/middleware";
import { db } from "../../db/client";
import { callLogs, companies, leads, projects, users } from "../../db/schema";
import { logActivity } from "../../lib/audit";
import { router } from "../../lib/context";
import { badRequest, conflict, found } from "../../lib/errors";
import { idParam, isEmail, v } from "../../lib/validate";
import { chosenRoles, presetRole, roleNamesByUser, setUserRoles } from "../roles/routes";
import { directory } from "./profile";
import { assertSeat } from "./seats";

const publicUser = {
  id: users.id,
  name: users.name,
  role: users.role,
  email: users.email,
  lastLoginAt: users.lastLoginAt,
  createdAt: users.createdAt,
  avatar: users.avatarStored,
  deactivatedAt: users.deactivatedAt,
  linked: dsql<boolean>`${users.googleSub} IS NOT NULL AND btrim(${users.googleSub}) <> ''`,
};

export const usersRoutes = router()
  // Every role needs names for pickers, chat and avatars.
  .get("/directory", async (c) => {
    return c.json({ users: await directory() });
  })

  .get("/", managerOnly, async (c) => {
    const rows = await db.select(publicUser).from(users).orderBy(asc(users.role), asc(users.name));
    const namesFor = await roleNamesByUser();
    return c.json({ users: rows.map((u) => ({ ...u, roles: namesFor(u.id, u.role) })) });
  })

  .post(
    "/",
    managerOnly,
    v(
      "json",
      z.object({
        name: z.string().default(""),
        email: z.string().default(""),
        role: z.string().default("telecaller"),
        // The roles to give them; when left out, the preset for `role`.
        roleIds: z.array(z.coerce.number().int().positive()).max(50).optional(),
      }),
    ),
    async (c) => {
      const body = c.req.valid("json");
      const name = body.name.trim();
      const email = body.email.trim().toLowerCase();
      if (!name || !isEmail(email) || !(ROLES as readonly string[]).includes(body.role))
        throw badRequest("Enter a name, valid Google email and role.");
      const existing = await db
        .select({ id: users.id })
        .from(users)
        .where(or(dsql`lower(${users.email}) = ${email}`, dsql`lower(${users.username}) = ${email}`))
        .limit(1);
      if (existing.length)
        throw conflict(`Google email '${email}' is already assigned. Update the existing user instead.`);
      const actor = c.get("user");
      const chosen = body.roleIds?.length
        ? await chosenRoles(body.roleIds)
        : [await presetRole(body.role as Role)];
      const created = await db.transaction(async (tx) => {
        await assertSeat(tx);
        const [row] = await tx
          .insert(users)
          .values({ username: email, name, role: body.role, email })
          .returning(publicUser);
        const level = await setUserRoles(tx, row!.id, chosen);
        const names = chosen.map((r) => r.name).join(", ");
        await logActivity(tx, actor, "User Created", "user", row!.id, name, `${names} · ${email}`);
        return { ...row!, role: level };
      });
      return c.json({ user: created, message: `${name} can now sign in with ${email}.` });
    },
  )

  .patch(
    "/:id",
    managerOnly,
    v("param", idParam),
    v("json", z.object({ email: z.string().default("") })),
    async (c) => {
      const { id } = c.req.valid("param");
      const email = c.req.valid("json").email.trim().toLowerCase();
      const user = found((await db.select().from(users).where(eq(users.id, id)))[0], "User not found.");
      if (!isEmail(email)) throw badRequest("Enter a valid Google account email.");
      const clash = await db
        .select({ id: users.id })
        .from(users)
        .where(and(dsql`lower(${users.email}) = ${email}`, ne(users.id, id)))
        .limit(1);
      if (clash.length) throw conflict(`Google email '${email}' is already assigned to another user.`);
      const unlink = (user.email ?? "").trim().toLowerCase() !== email;
      const actor = c.get("user");
      await db.transaction(async (tx) => {
        await tx
          .update(users)
          .set({ email, ...(unlink ? { googleSub: null } : {}) })
          .where(eq(users.id, id));
        if (unlink)
          await logActivity(
            tx,
            actor,
            "User Email Changed",
            "user",
            id,
            user.name,
            `${user.email ?? ""} → ${email}`,
          );
      });
      return c.json({ ok: true, message: `Google login email updated for ${user.name}.` });
    },
  )

  .delete("/:id", managerOnly, v("param", idParam), async (c) => {
    const { id } = c.req.valid("param");
    const actor = c.get("user");
    if (id === actor.id) throw badRequest("You can't delete your own account while logged in.");
    const user = found((await db.select().from(users).where(eq(users.id, id)))[0], "User not found.");
    await db.transaction(async (tx) => {
      await tx.update(leads).set({ ownerId: null }).where(eq(leads.ownerId, id));
      await tx
        .update(projects)
        .set({ projectManagerId: actor.id, updatedAt: new Date() })
        .where(eq(projects.projectManagerId, id));
      await tx.update(companies).set({ accountOwnerId: null }).where(eq(companies.accountOwnerId, id));
      await tx.update(callLogs).set({ userId: null }).where(eq(callLogs.userId, id));
      await tx.delete(users).where(eq(users.id, id));
      await logActivity(tx, actor, "User Deleted", "user", id, user.name, user.email ?? "");
    });
    return c.json({ ok: true, message: "User removed. Their leads are kept, now unassigned." });
  });
