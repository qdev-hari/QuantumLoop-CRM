// The Users page: people, where they work, who they report to and how they sign in. Managers see
// everyone; people with "Add and manage people" see and manage those they reach (manage.ts).
import { roleWithin } from "@crm/shared/access";
import { ROLES, type Role } from "@crm/shared/enums";
import { cleanList, STAFF_LIST_MAX, STAFF_NAME_MAX } from "@crm/shared/people";
import { and, asc, sql as dsql, eq, ne, or } from "drizzle-orm";
import { z } from "zod";
import { managerOnly, requirePermission } from "../../auth/middleware";
import { db } from "../../db/client";
import {
  branches,
  callLogs,
  caseEvents,
  caseFollowups,
  casePayments,
  cases,
  caseVisits,
  companies,
  leads,
  projects,
  sessions,
  userBranches,
  users,
} from "../../db/schema";
import { changesIn, logActivity } from "../../lib/audit";
import { router } from "../../lib/context";
import { badRequest, conflict, forbidden, found } from "../../lib/errors";
import { hashPassword } from "../../lib/passwords";
import { publishMany } from "../../lib/realtime";
import { allowedFor, within } from "../../lib/scope";
import { idParam, isEmail, str, v } from "../../lib/validate";
import { chosenRoles, presetRole, roleNamesByUser, setUserRoles } from "../roles/service";
import { hidePrivate, hrSet, managedHrBody, ownHrBody, saveStaffLists, staffLists } from "./hr";
import {
  assertFreeLogins,
  assertStillReached,
  checkBranch,
  checkReportsTo,
  manageable,
  setExtraBranches,
  TEMPORARY_DAYS,
  temporaryPassword,
} from "./manage";
import { directory } from "./profile";
import { assertSeat } from "./seats";

const publicUser = {
  id: users.id,
  name: users.name,
  role: users.role,
  email: users.email,
  phone: users.phone,
  employeeCode: users.employeeCode,
  branchId: users.branchId,
  reportsTo: users.reportsTo,
  territory: users.territory,
  department: users.department,
  designation: users.designation,
  lastLoginAt: users.lastLoginAt,
  createdAt: users.createdAt,
  avatar: users.avatarStored,
  deactivatedAt: users.deactivatedAt,
  inactiveKind: users.inactiveKind,
  linked: dsql<boolean>`${users.googleSub} IS NOT NULL AND btrim(${users.googleSub}) <> ''`,
  hasPassword: dsql<boolean>`${users.passwordHash} IS NOT NULL`,
  passwordWaiting: users.mustChangePassword,
};

const id = z.number().int().positive().nullable();
const place = {
  employeeCode: str(40).optional(),
  phone: str(30).optional(),
  branchId: id.optional(),
  reportsTo: id.optional(),
  territory: str(200).optional(),
  // Other branches they look after; managers only.
  alsoBranches: z.array(z.number().int().positive()).max(200).optional(),
  // What is recorded when they join (hr.ts).
  ...ownHrBody,
  ...managedHrBody,
};
const listBody = z.array(z.string().max(STAFF_NAME_MAX)).max(STAFF_LIST_MAX);

const onlyManagers = (me: { role: Role }, given: unknown) => {
  if (given !== undefined && me.role !== "manager")
    throw forbidden("Only managers can choose which other branches someone looks after.");
};
const badEmail = () =>
  badRequest("Enter a valid Google account email.", { email: "Enter a valid Google account email." });

export const usersRoutes = router()
  // Every role needs names for pickers, chat and avatars.
  .get("/directory", async (c) => {
    return c.json({ users: await directory() });
  })

  // The company's departments and designations, offered when adding people.
  .get("/lists", async (c) => c.json(await staffLists()))
  .put(
    "/lists",
    managerOnly,
    v("json", z.object({ departments: listBody, designations: listBody })),
    async (c) => {
      const body = c.req.valid("json");
      const lists = {
        departments: cleanList(body.departments.join("\n")),
        designations: cleanList(body.designations.join("\n")),
      };
      await db.transaction(async (tx) => {
        await saveStaffLists(tx, lists);
        await logActivity(
          tx,
          c.get("user"),
          "Company Settings Changed",
          "company_settings",
          null,
          "Departments and designations",
          `${lists.departments.length} departments, ${lists.designations.length} designations`,
        );
      });
      return c.json({ ...lists, message: "Lists saved." });
    },
  )

  .get("/", requirePermission("people.manage"), async (c) => {
    const [ids, rows, namesFor, extra] = await Promise.all([
      allowedFor(c.get("user"), "people.manage"),
      db.select(publicUser).from(users).orderBy(asc(users.role), asc(users.name)),
      roleNamesByUser(),
      db.select().from(userBranches),
    ]);
    c.header("Cache-Control", "no-store");
    return c.json({
      users: rows
        .filter((u) => within(ids, u.id))
        .map((u) => ({
          ...u,
          roles: namesFor(u.id, u.role),
          alsoBranches: extra.filter((e) => e.userId === u.id).map((e) => e.branchId),
        })),
    });
  })

  .post(
    "/",
    requirePermission("people.manage"),
    v(
      "json",
      z.object({
        name: z.string().default(""),
        email: z.string().default(""),
        role: z.string().default("telecaller"),
        // The roles to give them; when left out, the preset for `role`.
        roleIds: z.array(z.coerce.number().int().positive()).max(50).optional(),
        ...place,
        /** Give them a password to sign in with. */
        password: z.boolean().default(false),
      }),
    ),
    async (c) => {
      const me = c.get("user");
      const body = c.req.valid("json");
      onlyManagers(me, body.alsoBranches);
      const name = body.name.trim();
      const email = body.email.trim().toLowerCase();
      const { employeeCode = "", phone = "" } = body;
      if (
        !name ||
        (email ? !isEmail(email) : !body.password) ||
        !(ROLES as readonly string[]).includes(body.role)
      )
        throw badRequest("Enter a name, valid Google email and role.");
      if (body.password && !email && !employeeCode && !phone)
        throw badRequest("Enter an employee ID, phone or email for them to sign in with.");
      if (email) {
        const existing = await db
          .select({ id: users.id })
          .from(users)
          .where(or(dsql`lower(${users.email}) = ${email}`, dsql`lower(${users.username}) = ${email}`))
          .limit(1);
        if (existing.length)
          throw conflict(`Google email '${email}' is already assigned. Update the existing user instead.`);
      }
      const chosen = body.roleIds?.length
        ? await chosenRoles(body.roleIds)
        : [await presetRole(body.role as Role)];
      if (!chosen.every((r) => roleWithin(me, { ...r, level: r.level as Role })))
        throw forbidden("You can only give roles no stronger than your own.");
      const temporary = body.password ? temporaryPassword() : null;
      const passwordHash = temporary && (await hashPassword(temporary));
      const created = await db.transaction(async (tx) => {
        await assertSeat(tx);
        await assertFreeLogins(tx, { employeeCode, phone }, null);
        await checkBranch(tx, body.branchId ?? null);
        await checkReportsTo(me, tx, body.reportsTo ?? null, null);
        const joining = await hrSet(body, null, me.id, tx);
        const [row] = await tx
          .insert(users)
          .values({
            username: email || `id:${crypto.randomUUID()}`,
            name,
            role: body.role,
            email: email || null,
            employeeCode: employeeCode || null,
            phone: phone || null,
            branchId: body.branchId ?? null,
            reportsTo: body.reportsTo ?? null,
            territory: body.territory || null,
            ...joining,
            ...(passwordHash ? { passwordHash, passwordSetAt: new Date(), mustChangePassword: true } : {}),
          })
          .returning(publicUser);
        if (body.alsoBranches) await setExtraBranches(tx, row!.id, body.alsoBranches);
        await assertStillReached(me, row!.id, tx);
        const level = await setUserRoles(tx, row!.id, chosen);
        const names = chosen.map((r) => r.name).join(", ");
        const signIn = email || employeeCode || phone;
        await logActivity(tx, me, "User Created", "user", row!.id, name, `${names} · ${signIn}`);
        return { ...row!, role: level };
      });
      c.header("Cache-Control", "no-store");
      return c.json({
        user: created,
        // Shown once; only its hash is kept.
        temporaryPassword: temporary,
        message: temporary ? `${name} was added.` : `${name} can now sign in with ${email}.`,
      });
    },
  )

  .patch(
    "/:id",
    requirePermission("people.manage"),
    v("param", idParam),
    v("json", z.object({ name: str(120).optional(), email: z.string().optional(), ...place })),
    async (c) => {
      const me = c.get("user");
      const { id } = c.req.valid("param");
      const body = c.req.valid("json");
      onlyManagers(me, body.alsoBranches);
      const user = await manageable(me, id);
      const set: Partial<typeof users.$inferInsert> = {};
      if (body.name !== undefined) {
        if (!body.name) throw badRequest("Enter a name.", { name: "Enter a name." });
        set.name = body.name;
      }
      if (body.email !== undefined) {
        const email = body.email.trim().toLowerCase();
        // It may stay empty for someone who signs in with a password, but not be cleared.
        if (email ? !isEmail(email) : user.email?.trim() || !user.passwordHash) throw badEmail();
        if (email) {
          const clash = await db
            .select({ id: users.id })
            .from(users)
            .where(and(dsql`lower(${users.email}) = ${email}`, ne(users.id, id)))
            .limit(1);
          if (clash.length) throw conflict(`Google email '${email}' is already assigned to another user.`);
          set.email = email;
          if ((user.email ?? "").trim().toLowerCase() !== email) set.googleSub = null;
        }
      }
      if (body.employeeCode !== undefined) set.employeeCode = body.employeeCode || null;
      if (body.phone !== undefined) set.phone = body.phone || null;
      if (body.territory !== undefined) set.territory = body.territory || null;
      if (body.branchId !== undefined) set.branchId = body.branchId;
      if (body.reportsTo !== undefined) set.reportsTo = body.reportsTo;
      Object.assign(set, await hrSet(body, user, me.id));
      const { googleSub: _, docsCheckedAt: _at, ...shown } = set;
      const changes = changesIn(user, shown);
      await db.transaction(async (tx) => {
        if (changes) {
          const a = changes.after;
          await assertFreeLogins(
            tx,
            {
              employeeCode: "employeeCode" in a ? set.employeeCode : null,
              phone: "phone" in a ? set.phone : null,
            },
            id,
          );
          if ("branchId" in a) await checkBranch(tx, set.branchId ?? null);
          if ("reportsTo" in a) await checkReportsTo(me, tx, set.reportsTo ?? null, id);
          await tx.update(users).set(set).where(eq(users.id, id));
          const named = await readable(changes);
          const emailOnly = Object.keys(a).length === 1 && "email" in a;
          await logActivity(
            tx,
            me,
            emailOnly ? "User Email Changed" : "User Updated",
            "user",
            id,
            set.name ?? user.name,
            emailOnly ? `${user.email ?? ""} → ${set.email}` : Object.keys(a).join(", "),
            { before: hidePrivate(named.before), after: hidePrivate(named.after) },
          );
        }
        if (body.alsoBranches) {
          const rows = await tx.select().from(userBranches).where(eq(userBranches.userId, id));
          const names = await branchNames();
          const list = (ids: number[]) =>
            ids
              .map((b) => names.get(b) ?? `#${b}`)
              .sort()
              .join(", ");
          const old = list(rows.map((r) => r.branchId));
          const next = list([...new Set(body.alsoBranches)]);
          if (old !== next) {
            await setExtraBranches(tx, id, body.alsoBranches);
            await logActivity(tx, me, "User Updated", "user", id, set.name ?? user.name, "alsoBranches", {
              before: { alsoBranches: old },
              after: { alsoBranches: next },
            });
          }
        }
        await assertStillReached(me, id, tx);
      });
      publishMany([id], { type: "invalidate", keys: ["me", `profile:${id}`] });
      const emailOnly = body.email !== undefined && Object.keys(body).length === 1;
      return c.json({
        ok: true,
        message: emailOnly
          ? `Google login email updated for ${user.name}.`
          : `${set.name ?? user.name} saved.`,
      });
    },
  )

  // A temporary password, shown once to whoever asked. The person chooses their own at first sign-in.
  .post("/:id/password", requirePermission("people.manage"), v("param", idParam), async (c) => {
    const me = c.get("user");
    const user = await manageable(me, c.req.valid("param").id);
    if (user.id === me.id) throw badRequest("Change your own password on your profile.");
    if (user.deactivatedAt) throw badRequest(`${user.name} is deactivated.`);
    if (!user.email && !user.employeeCode && !user.phone)
      throw badRequest("Add an employee ID, phone or email first, so they have something to sign in with.");
    const temporary = temporaryPassword();
    const passwordHash = await hashPassword(temporary);
    await db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ passwordHash, passwordSetAt: new Date(), mustChangePassword: true })
        .where(eq(users.id, user.id));
      // Whoever was signed in as them is out.
      await tx.delete(sessions).where(eq(sessions.userId, user.id));
      await logActivity(tx, me, "Password Reset", "user", user.id, user.name, "Temporary password given");
    });
    c.header("Cache-Control", "no-store");
    return c.json({
      temporaryPassword: temporary,
      days: TEMPORARY_DAYS,
      signInWith: [user.employeeCode, user.phone, user.email].filter(Boolean) as string[],
    });
  })
  .delete("/:id/password", requirePermission("people.manage"), v("param", idParam), async (c) => {
    const me = c.get("user");
    const user = await manageable(me, c.req.valid("param").id);
    if (!user.email) throw badRequest("They have no Google email, so this is their only way to sign in.");
    await db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ passwordHash: null, passwordSetAt: null, mustChangePassword: false })
        .where(eq(users.id, user.id));
      await tx.delete(sessions).where(and(eq(sessions.userId, user.id), dsql`${sessions.days} IS NOT NULL`));
      await logActivity(tx, me, "Password Removed", "user", user.id, user.name);
    });
    return c.json({ ok: true, message: `${user.name} can now only sign in with Google.` });
  })

  .delete("/:id", managerOnly, v("param", idParam), async (c) => {
    const { id } = c.req.valid("param");
    const actor = c.get("user");
    if (id === actor.id) throw badRequest("You can't delete your own account while logged in.");
    const user = found((await db.select().from(users).where(eq(users.id, id)))[0], "User not found.");
    // Recovery records keep the names of the people in them: removing the person would blank them.
    if (await hasRecoveryRecords(id))
      throw conflict(
        `${user.name} has cases, visits or payments in their name, so they can't be removed. Deactivate them instead: they can no longer sign in, and their records keep their name.`,
      );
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

/** Named anywhere in recovery work: a case, a visit, a payment, a follow-up or a case's history. */
async function hasRecoveryRecords(id: number) {
  const [row] = await db.execute<{ named: boolean }>(dsql`SELECT
    EXISTS (SELECT 1 FROM ${cases} WHERE assignee_id = ${id} OR manager_id = ${id} OR created_by = ${id})
    OR EXISTS (SELECT 1 FROM ${caseVisits} WHERE assignee_id = ${id} OR created_by = ${id} OR corrected_by = ${id})
    OR EXISTS (SELECT 1 FROM ${casePayments} WHERE created_by = ${id} OR decided_by = ${id})
    OR EXISTS (SELECT 1 FROM ${caseFollowups} WHERE owner_id = ${id} OR created_by = ${id} OR done_by = ${id})
    OR EXISTS (SELECT 1 FROM ${caseEvents} WHERE user_id = ${id}) AS named`);
  return Boolean(row?.named);
}

async function branchNames() {
  return new Map((await db.select().from(branches)).map((b) => [b.id, b.name]));
}

/** Names instead of ids, so the log still reads well after a branch or person is renamed or gone. */
async function readable(changes: NonNullable<ReturnType<typeof changesIn>>) {
  if (!("branchId" in changes.after) && !("reportsTo" in changes.after)) return changes;
  const places = await branchNames();
  const people = new Map(
    (await db.select({ id: users.id, name: users.name }).from(users)).map((p) => [p.id, p.name]),
  );
  const show = (side: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(side).map(([k, value]) => {
        if (k === "branchId") return ["branch", places.get(value as number) ?? null];
        if (k === "reportsTo") return [k, people.get(value as number) ?? null];
        return [k, value];
      }),
    );
  return { before: show(changes.before), after: show(changes.after) };
}
