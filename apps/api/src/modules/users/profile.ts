// Employee profiles: picture, personal details, deactivation, the user's own sign-in sessions,
// upcoming birthdays and work anniversaries, and who is online.
import { type Appearance, cleanAppearance } from "@crm/shared/appearance";
import type { Role } from "@crm/shared/enums";
import { documentsLabel } from "@crm/shared/people";
import { closedStages } from "@crm/shared/records";
import { addDays, todayIst } from "@crm/shared/time";
import { and, asc, count, desc, eq, gt, isNull, ne, notInArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { requirePermission } from "../../auth/middleware";
import { PASSWORD_SESSION_DAYS } from "../../auth/sessions";
import { db } from "../../db/client";
import { branches, caseFollowups, cases, caseVisits, sessions, users } from "../../db/schema";
import { changesIn, logActivity } from "../../lib/audit";
import { type CurrentUser, router } from "../../lib/context";
import { AppError, badRequest, forbidden, found, notFound } from "../../lib/errors";
import { isJpeg, reencodePhoto } from "../../lib/images";
import { hashPassword, verifyPassword } from "../../lib/passwords";
import { broadcast, isOnline, onPresenceChange } from "../../lib/realtime";
import { storage } from "../../lib/storage";
import { idParam, optDate, str, v } from "../../lib/validate";
import { currentTenant } from "../../tenancy/context";
import { updateCompany } from "../customize/routes";
import { caseConfig } from "../customize/service";
import { notify } from "../notifications/service";
import { rolesOf } from "../roles/service";
import { hidePrivate, hrSet, MANAGED_HR_KEYS, managedHrBody, ownHrBody, validDate } from "./hr";
import { assertFreeLogins, canManagePerson, digitsOf, MIN_PASSWORD, manageable, tooEasy } from "./manage";
import { assertSeat } from "./seats";

export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
export const BLOOD_GROUPS = ["", "A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"] as const;
const AVATAR_ROOT = "avatars";
const avatarKey = (stored: string) => `${AVATAR_ROOT}/${stored}`;
const CELEBRATION_DAYS = 14;

type UserRow = typeof users.$inferSelect;
const boss = alias(users, "boss");

/** A manager's look is the company's. Everyone else's is only their own. */
async function saveLook(me: CurrentUser, look: Appearance | null) {
  if (me.role === "manager")
    await updateCompany({ theme: { look, mode: currentTenant().theme?.mode ?? null } });
  else await db.update(users).set({ appearance: look }).where(eq(users.id, me.id));
}

const roleNames = async (u: UserRow) => (await rolesOf(db, u.id, u.role as Role)).map((r) => r.name);

async function nameOf(id: number) {
  return (await db.select({ name: users.name }).from(users).where(eq(users.id, id)))[0]?.name ?? null;
}

async function userById(id: number) {
  return found((await db.select().from(users).where(eq(users.id, id)))[0], "Employee not found.");
}

/** What a viewer may see: colleagues get the birthday without its year and none of the HR details. */
async function profileFor(me: CurrentUser, u: UserRow, roleNames: string[]) {
  const manage = await canManagePerson(me, u);
  const full = me.id === u.id || manage;
  const [place] = await db
    .select({ branch: branches.name, region: branches.region, reportsTo: boss.name, reportsToId: boss.id })
    .from(users)
    .leftJoin(branches, eq(branches.id, users.branchId))
    .leftJoin(boss, eq(boss.id, users.reportsTo))
    .where(eq(users.id, u.id));
  return {
    id: u.id,
    name: u.name,
    role: u.role,
    roles: roleNames,
    email: u.email,
    phone: u.phone,
    avatar: u.avatarStored,
    birthday: u.dob ? u.dob.slice(5) : null, // "MM-DD"
    joinedOn: u.joinedOn,
    active: u.deactivatedAt === null,
    online: isOnline(u.id),
    lastSeenAt: u.lastSeenAt?.toISOString() ?? null,
    canEdit: full,
    canManage: manage,
    branch: place?.branch ?? null,
    region: place?.region || null,
    reportsTo: place?.reportsTo ?? null,
    territory: u.territory,
    department: u.department,
    designation: u.designation,
    hasPassword: u.passwordHash !== null,
    // Private: only the person and managers.
    private: full
      ? {
          dob: u.dob,
          employeeCode: u.employeeCode,
          bloodGroup: u.bloodGroup,
          emergencyName: u.emergencyName,
          emergencyPhone: u.emergencyPhone,
          altPhone: u.altPhone,
          homeAddress: u.homeAddress,
          employmentType: u.employmentType,
          docsChecked: u.docsChecked,
          docsOther: u.docsOther,
          documents: u.docsChecked.length
            ? {
                label: documentsLabel(u.docsChecked, u.docsOther),
                by: u.docsCheckedBy ? await nameOf(u.docsCheckedBy) : null,
                at: u.docsCheckedAt?.toISOString() ?? null,
              }
            : null,
          lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
        }
      : null,
  };
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * What someone who has just left still had in recovery: their unfinished cases now count as not
 * assigned (D7). Each manager of those cases hears once, not once per case.
 */
async function recoveryLeftWith(me: CurrentUser, id: number, name: string) {
  const closed = closedStages(await caseConfig());
  const unfinished = closed.length ? notInArray(cases.stage, closed) : undefined;
  const mine = await db
    .select({ id: cases.id, managerId: cases.managerId })
    .from(cases)
    .where(and(eq(cases.assigneeId, id), unfinished));
  const [visits] = await db
    .select({ n: count() })
    .from(caseVisits)
    .where(and(eq(caseVisits.assigneeId, id), eq(caseVisits.status, "scheduled")));
  const [followUps] = await db
    .select({ n: count() })
    .from(caseFollowups)
    .where(and(eq(caseFollowups.ownerId, id), eq(caseFollowups.status, "open")));
  const byManager = new Map<number, number>();
  for (const c of mine)
    if (c.managerId && c.managerId !== id && c.managerId !== me.id)
      byManager.set(c.managerId, (byManager.get(c.managerId) ?? 0) + 1);
  for (const [userId, n] of byManager)
    await notify(db, {
      userId,
      kind: "case_assigned",
      actorId: me.id,
      title: `${plural(n, "case")} of ${name} ${n === 1 ? "needs" : "need"} someone new`,
    });
  return { cases: mine.length, visits: visits!.n, followUps: followUps!.n };
}

/** The next time a month-day comes round, on or after `from` (29 Feb falls on 28 Feb in other years). */
function nextOccurrence(date: string, from: string) {
  const monthDay = date.slice(5);
  for (const year of [Number(from.slice(0, 4)), Number(from.slice(0, 4)) + 1]) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    const day = monthDay === "02-29" && !leap ? "02-28" : monthDay;
    const candidate = `${year}-${day}`;
    if (candidate >= from) return candidate;
  }
  return `${Number(from.slice(0, 4)) + 1}-${monthDay}`;
}

export async function celebrations() {
  const today = todayIst();
  const until = addDays(today, CELEBRATION_DAYS);
  const rows = await db
    .select({ id: users.id, name: users.name, dob: users.dob, joinedOn: users.joinedOn })
    .from(users)
    .where(isNull(users.deactivatedAt));
  const out: Array<{
    userId: number;
    name: string;
    kind: "birthday" | "anniversary";
    date: string;
    years: number | null;
  }> = [];
  for (const u of rows) {
    if (u.dob) {
      const date = nextOccurrence(u.dob, today);
      // The age is never shown: a birthday carries no year.
      if (date <= until) out.push({ userId: u.id, name: u.name, kind: "birthday", date, years: null });
    }
    if (u.joinedOn) {
      const date = nextOccurrence(u.joinedOn, today);
      const years = Number(date.slice(0, 4)) - Number(u.joinedOn.slice(0, 4));
      if (date <= until && years > 0)
        out.push({ userId: u.id, name: u.name, kind: "anniversary", date, years });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
}

// When someone's last tab closes, remember when, and tell everyone their dot changed.
onPresenceChange((userId, online) => {
  const lastSeenAt = online ? null : new Date();
  const tell = () =>
    broadcast({ type: "presence", userId, online, lastSeenAt: lastSeenAt?.toISOString() ?? null });
  if (!lastSeenAt) return tell();
  db.update(users)
    .set({ lastSeenAt })
    .where(eq(users.id, userId))
    .then(tell, (err) => console.error("last seen failed", err));
});

const profileBody = z.object({
  phone: str(30).optional(),
  dob: optDate.optional(),
  bloodGroup: str(3).optional(),
  ...ownHrBody,
  // Managers only:
  name: str(120).optional(),
  employeeCode: str(40).optional(),
  ...managedHrBody,
});

export const profileRoutes = router()
  // ---- my sign-in sessions ----
  .get("/me/sessions", async (c) => {
    const rows = await db
      .select({
        id: sessions.id,
        createdAt: sessions.createdAt,
        lastSeenAt: sessions.lastSeenAt,
        userAgent: sessions.userAgent,
      })
      .from(sessions)
      .where(and(eq(sessions.userId, c.get("user").id), gt(sessions.expiresAt, new Date())))
      .orderBy(desc(sessions.lastSeenAt));
    const current = c.get("sessionId");
    c.header("Cache-Control", "no-store");
    return c.json({
      sessions: rows.map((s) => ({
        // A short handle is enough to pick one of my own sessions; the stored id never leaves the server.
        id: s.id.slice(0, 16),
        createdAt: s.createdAt.toISOString(),
        lastSeenAt: s.lastSeenAt.toISOString(),
        userAgent: s.userAgent,
        current: s.id === current,
      })),
    });
  })
  .post("/me/sessions/sign-out-others", async (c) => {
    const me = c.get("user");
    const gone = await db
      .delete(sessions)
      .where(and(eq(sessions.userId, me.id), ne(sessions.id, c.get("sessionId"))))
      .returning({ id: sessions.id });
    if (gone.length) await logActivity(db, me, "Signed Out Other Devices", "auth", me.id, me.name);
    return c.json({ ok: true, signedOut: gone.length });
  })
  .delete(
    "/me/sessions/:handle",
    v("param", z.object({ handle: z.string().regex(/^[0-9a-f]{16}$/) })),
    async (c) => {
      const mine = await db
        .select({ id: sessions.id })
        .from(sessions)
        .where(eq(sessions.userId, c.get("user").id));
      const match = mine.find((s) => s.id.startsWith(c.req.valid("param").handle));
      if (!match) throw notFound("That session has already ended.");
      if (match.id === c.get("sessionId")) throw badRequest("Use Log out to end this session.");
      await db.delete(sessions).where(eq(sessions.id, match.id));
      return c.json({ ok: true });
    },
  )

  // ---- how I see the app ----
  .put("/me/appearance", v("json", z.record(z.string().max(20), z.unknown())), async (c) => {
    const look = cleanAppearance(c.req.valid("json")); // only choices from the lists are kept
    await saveLook(c.get("user"), look);
    return c.json({ appearance: look });
  })
  /** Back to the company's look, or for a manager the company back to the standard one. */
  .delete("/me/appearance", async (c) => {
    await saveLook(c.get("user"), null);
    return c.json({ appearance: null });
  })

  // ---- my password (for people who sign in without Google) ----
  .put(
    "/me/password",
    v("json", z.object({ current: z.string().max(200), next: z.string().max(200) })),
    async (c) => {
      const me = c.get("user");
      const { current, next } = c.req.valid("json");
      const user = await userById(me.id);
      if (!user.passwordHash) throw badRequest("You sign in with Google, so there is no password to change.");
      const wrong = (field: string, message: string) => badRequest(message, { [field]: message });
      if (!(await verifyPassword(current, user.passwordHash)))
        throw wrong("current", "That is not your current password.");
      if (next.length < MIN_PASSWORD) throw wrong("next", `Use at least ${MIN_PASSWORD} characters.`);
      if (next === current) throw wrong("next", "Choose a different password.");
      if (tooEasy(next)) throw wrong("next", "That password is too easy to guess. Mix letters and numbers.");
      const obvious = [user.employeeCode, user.email, user.phone && digitsOf(user.phone)]
        .filter((x): x is string => Boolean(x))
        .map((x) => x.toLowerCase());
      if (obvious.includes(next.trim().toLowerCase()))
        throw wrong("next", "Don't use your employee ID, phone or email as the password.");
      const passwordHash = await hashPassword(next);
      await db.transaction(async (tx) => {
        await tx
          .update(users)
          .set({ passwordHash, passwordSetAt: new Date(), mustChangePassword: false })
          .where(eq(users.id, me.id));
        // Every other device that used the old password is signed out.
        await tx
          .delete(sessions)
          .where(
            and(
              eq(sessions.userId, me.id),
              eq(sessions.days, PASSWORD_SESSION_DAYS),
              ne(sessions.id, c.get("sessionId")),
            ),
          );
        await logActivity(tx, me, "Password Changed", "auth", me.id, me.name);
      });
      return c.json({ ok: true, message: "Password changed." });
    },
  )

  .get("/celebrations", async (c) => c.json({ items: await celebrations(), today: todayIst() }))

  // ---- a profile ----
  .get("/:id", v("param", idParam), async (c) => {
    c.header("Cache-Control", "no-store");
    const user = await userById(c.req.valid("param").id);
    return c.json({ profile: await profileFor(c.get("user"), user, await roleNames(user)) });
  })
  .patch("/:id", v("param", idParam), v("json", profileBody), async (c) => {
    const me = c.get("user");
    const { id } = c.req.valid("param");
    const user = await userById(id);
    const manage = await canManagePerson(me, user);
    if (me.id !== id && !manage) throw forbidden("You can only edit your own profile.");
    const body = c.req.valid("json");
    const set: Partial<UserRow> = {};
    if (body.phone !== undefined) set.phone = body.phone || null;
    if (body.dob !== undefined) set.dob = validDate(body.dob, "date of birth");
    if (body.bloodGroup !== undefined) {
      if (!(BLOOD_GROUPS as readonly string[]).includes(body.bloodGroup))
        throw badRequest("Choose a valid blood group.");
      set.bloodGroup = body.bloodGroup || null;
    }
    const managerFields = ["name", "employeeCode", ...MANAGED_HR_KEYS].some(
      (k) => body[k as keyof typeof body] !== undefined,
    );
    if (managerFields && !manage)
      throw forbidden("Only managers can change the name, employee ID, job or joining details.");
    Object.assign(set, await hrSet(body, user, me.id));
    if (body.name !== undefined) {
      if (!body.name) throw badRequest("Enter a name.", { name: "Enter a name." });
      set.name = body.name;
    }
    if (body.employeeCode !== undefined) set.employeeCode = body.employeeCode || null;
    if (!Object.keys(set).length)
      return c.json({ profile: await profileFor(me, user, await roleNames(user)) });
    const changes = changesIn(user, set);
    const [saved] = await db.transaction(async (tx) => {
      if (changes && ("phone" in changes.after || "employeeCode" in changes.after))
        await assertFreeLogins(
          tx,
          {
            phone: "phone" in changes.after ? set.phone : null,
            employeeCode: "employeeCode" in changes.after ? set.employeeCode : null,
          },
          id,
        );
      const rows = await tx.update(users).set(set).where(eq(users.id, id)).returning();
      if (me.id !== id || set.name !== undefined)
        await logActivity(tx, me, "Profile Updated", "user", id, rows[0]!.name, Object.keys(set).join(", "), {
          // Health and family details are named in the log, never copied into it.
          before: hidePrivate(changes?.before),
          after: hidePrivate(changes?.after),
        });
      return rows;
    });
    return c.json({
      profile: await profileFor(me, saved!, await roleNames(saved!)),
      message: "Profile saved.",
    });
  })

  // ---- picture ----
  // The browser crops to a square and sends a small JPEG; the server strips metadata and re-encodes.
  .post(
    "/:id/avatar",
    bodyLimit({
      maxSize: AVATAR_MAX_BYTES + 64 * 1024,
      onError: () => {
        throw new AppError(413, "That picture is too large. Choose one under 2 MB.");
      },
    }),
    v("param", idParam),
    async (c) => {
      const me = c.get("user");
      const { id } = c.req.valid("param");
      const user = await userById(id);
      if (me.id !== id && !(await canManagePerson(me, user)))
        throw forbidden("You can only change your own picture.");
      const file = (await c.req.formData()).get("photo");
      if (!(file instanceof File) || !file.size) throw badRequest("Choose a picture.");
      if (file.size > AVATAR_MAX_BYTES) throw badRequest("That picture is too large. Choose one under 2 MB.");
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!isJpeg(bytes)) throw badRequest("That file is not a photo this app can use.");
      const encoded = await reencodePhoto(bytes);
      const stored = `${id}-${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}${encoded.ext}`;
      await storage.put(avatarKey(stored), encoded.bytes);
      await db.update(users).set({ avatarStored: stored }).where(eq(users.id, id));
      if (user.avatarStored) await storage.delete(avatarKey(user.avatarStored));
      broadcast({ type: "invalidate", keys: ["directory", `profile:${id}`] });
      return c.json({ ok: true, avatar: stored, message: "Picture updated." });
    },
  )
  .delete("/:id/avatar", v("param", idParam), async (c) => {
    const me = c.get("user");
    const { id } = c.req.valid("param");
    const user = await userById(id);
    if (me.id !== id && !(await canManagePerson(me, user)))
      throw forbidden("You can only change your own picture.");
    if (user.avatarStored) {
      await db.update(users).set({ avatarStored: null }).where(eq(users.id, id));
      await storage.delete(avatarKey(user.avatarStored));
      broadcast({ type: "invalidate", keys: ["directory", `profile:${id}`] });
    }
    return c.json({ ok: true, message: "Picture removed." });
  })
  // The file name changes with every upload, so the picture can be cached for a long time.
  .get("/:id/avatar/:file", v("param", idParam.extend({ file: z.string().max(80) })), async (c) => {
    const { id, file } = c.req.valid("param");
    const [row] = await db.select({ stored: users.avatarStored }).from(users).where(eq(users.id, id));
    if (!row?.stored || row.stored !== file || !storage.exists(avatarKey(row.stored)))
      throw notFound("Picture not found.");
    return new Response(storage.file(avatarKey(row.stored)), {
      headers: {
        "Content-Type": row.stored.endsWith(".webp") ? "image/webp" : "image/jpeg",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, max-age=31536000, immutable",
      },
    });
  })

  // ---- deactivate: the person can no longer sign in, and everything they did stays ----
  .post("/:id/deactivate", requirePermission("people.manage"), v("param", idParam), async (c) => {
    const me = c.get("user");
    const { id } = c.req.valid("param");
    // Optional, so older clients that send no body keep working.
    const body = z
      .object({ suspended: z.boolean().default(false), reason: str(500) })
      .parse(await c.req.json().catch(() => ({})));
    if (id === me.id) throw badRequest("You can't deactivate your own account.");
    const user = await manageable(me, id);
    if (user.deactivatedAt) return c.json({ ok: true, message: `${user.name} is already deactivated.` });
    await db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ deactivatedAt: new Date(), inactiveKind: body.suspended ? "suspended" : "left" })
        .where(eq(users.id, id));
      await tx.delete(sessions).where(eq(sessions.userId, id));
      await logActivity(
        tx,
        me,
        body.suspended ? "User Suspended" : "User Deactivated",
        "user",
        id,
        user.name,
        user.email ?? user.employeeCode ?? "",
        { reason: body.reason || null },
      );
    });
    broadcast({ type: "invalidate", keys: ["directory", "users", `profile:${id}`] });
    const left = currentTenant().modules.includes("cases") ? await recoveryLeftWith(me, id, user.name) : null;
    const owed = left
      ? [
          left.cases && plural(left.cases, "open case"),
          left.visits && plural(left.visits, "planned visit"),
          left.followUps && plural(left.followUps, "follow-up"),
        ].filter(Boolean)
      : [];
    return c.json({
      ok: true,
      message: owed.length
        ? `${user.name} can no longer sign in. They still have ${owed.slice(0, -1).join(", ")}${owed.length > 1 ? " and " : ""}${owed.at(-1)}. Reassign them from Cases → Not assigned.`
        : `${user.name} can no longer sign in. Their work is kept.`,
      ...(left ? { left } : {}),
    });
  })
  .post("/:id/reactivate", requirePermission("people.manage"), v("param", idParam), async (c) => {
    const me = c.get("user");
    const { id } = c.req.valid("param");
    const user = await manageable(me, id);
    if (!user.deactivatedAt) return c.json({ ok: true, message: `${user.name} is already active.` });
    await db.transaction(async (tx) => {
      await assertSeat(tx);
      await tx.update(users).set({ deactivatedAt: null, inactiveKind: null }).where(eq(users.id, id));
      await logActivity(tx, me, "User Reactivated", "user", id, user.name, user.email ?? "");
    });
    broadcast({ type: "invalidate", keys: ["directory", "users", `profile:${id}`] });
    return c.json({ ok: true, message: `${user.name} can sign in again.` });
  });

/** Active employees for pickers and avatars, with their picture and whether they are online. */
export async function directory() {
  const rows = await db
    .select({
      id: users.id,
      name: users.name,
      role: users.role,
      avatar: users.avatarStored,
      lastSeenAt: users.lastSeenAt,
    })
    .from(users)
    .where(isNull(users.deactivatedAt))
    .orderBy(asc(users.name));
  return rows.map((u) => ({
    ...u,
    lastSeenAt: u.lastSeenAt?.toISOString() ?? null,
    online: isOnline(u.id),
  }));
}
