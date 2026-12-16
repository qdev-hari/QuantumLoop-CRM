// Employee profiles: picture, personal details, deactivation, the user's own sign-in sessions,
// upcoming birthdays and work anniversaries, and who is online.
import type { Role } from "@crm/shared/enums";
import { addDays, todayIst } from "@crm/shared/time";
import { and, asc, desc, eq, gt, isNull, ne } from "drizzle-orm";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { managerOnly } from "../../auth/middleware";
import { db } from "../../db/client";
import { sessions, users } from "../../db/schema";
import { logActivity } from "../../lib/audit";
import { type CurrentUser, router } from "../../lib/context";
import { AppError, badRequest, forbidden, found, notFound } from "../../lib/errors";
import { isJpeg, reencodePhoto } from "../../lib/images";
import { broadcast, isOnline, onPresenceChange } from "../../lib/realtime";
import { storage } from "../../lib/storage";
import { idParam, optDate, str, v } from "../../lib/validate";
import { rolesOf } from "../roles/routes";
import { assertSeat } from "./seats";

export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
export const BLOOD_GROUPS = ["", "A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"] as const;
const AVATAR_ROOT = "avatars";
const avatarKey = (stored: string) => `${AVATAR_ROOT}/${stored}`;
const CELEBRATION_DAYS = 14;

type UserRow = typeof users.$inferSelect;

const canManage = (me: CurrentUser) => me.role === "manager";
const canEdit = (me: CurrentUser, id: number) => me.id === id || canManage(me);

const roleNames = async (u: UserRow) => (await rolesOf(db, u.id, u.role as Role)).map((r) => r.name);

async function userById(id: number) {
  return found((await db.select().from(users).where(eq(users.id, id)))[0], "Employee not found.");
}

/** What a viewer may see: colleagues get the birthday without its year and none of the HR details. */
function profileFor(me: CurrentUser, u: UserRow, roleNames: string[]) {
  const full = canEdit(me, u.id);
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
    canManage: canManage(me),
    // Private: only the person and managers.
    private: full
      ? {
          dob: u.dob,
          employeeCode: u.employeeCode,
          bloodGroup: u.bloodGroup,
          emergencyName: u.emergencyName,
          emergencyPhone: u.emergencyPhone,
          lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
        }
      : null,
  };
}

function validDate(value: string | null, label: string) {
  if (value === null) return null;
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value)
    throw badRequest(`Enter a valid ${label}.`);
  if (value > todayIst()) throw badRequest(`The ${label} cannot be in the future.`);
  if (value < "1900-01-01") throw badRequest(`Enter a valid ${label}.`);
  return value;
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
  emergencyName: str(120).optional(),
  emergencyPhone: str(30).optional(),
  // Managers only:
  name: str(120).optional(),
  joinedOn: optDate.optional(),
  employeeCode: str(40).optional(),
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

  .get("/celebrations", async (c) => c.json({ items: await celebrations(), today: todayIst() }))

  // ---- a profile ----
  .get("/:id", v("param", idParam), async (c) => {
    c.header("Cache-Control", "no-store");
    const user = await userById(c.req.valid("param").id);
    return c.json({ profile: profileFor(c.get("user"), user, await roleNames(user)) });
  })
  .patch("/:id", v("param", idParam), v("json", profileBody), async (c) => {
    const me = c.get("user");
    const { id } = c.req.valid("param");
    if (!canEdit(me, id)) throw forbidden("You can only edit your own profile.");
    const user = await userById(id);
    const body = c.req.valid("json");
    const set: Partial<UserRow> = {};
    if (body.phone !== undefined) set.phone = body.phone || null;
    if (body.dob !== undefined) set.dob = validDate(body.dob, "date of birth");
    if (body.bloodGroup !== undefined) {
      if (!(BLOOD_GROUPS as readonly string[]).includes(body.bloodGroup))
        throw badRequest("Choose a valid blood group.");
      set.bloodGroup = body.bloodGroup || null;
    }
    if (body.emergencyName !== undefined) set.emergencyName = body.emergencyName || null;
    if (body.emergencyPhone !== undefined) set.emergencyPhone = body.emergencyPhone || null;
    const managerFields =
      body.name !== undefined || body.joinedOn !== undefined || body.employeeCode !== undefined;
    if (managerFields && !canManage(me))
      throw forbidden("Only Customer Relations Managers can change the name, joining date or employee ID.");
    if (body.name !== undefined) {
      if (!body.name) throw badRequest("Enter a name.", { name: "Enter a name." });
      set.name = body.name;
    }
    if (body.joinedOn !== undefined) set.joinedOn = validDate(body.joinedOn, "date of joining");
    if (body.employeeCode !== undefined) set.employeeCode = body.employeeCode || null;
    if (!Object.keys(set).length) return c.json({ profile: profileFor(me, user, await roleNames(user)) });
    const [saved] = await db.transaction(async (tx) => {
      const rows = await tx.update(users).set(set).where(eq(users.id, id)).returning();
      if (me.id !== id || set.name !== undefined)
        await logActivity(tx, me, "Profile Updated", "user", id, rows[0]!.name, Object.keys(set).join(", "));
      return rows;
    });
    return c.json({ profile: profileFor(me, saved!, await roleNames(saved!)), message: "Profile saved." });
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
      if (!canEdit(me, id)) throw forbidden("You can only change your own picture.");
      const user = await userById(id);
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
    if (!canEdit(me, id)) throw forbidden("You can only change your own picture.");
    const user = await userById(id);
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
  .post("/:id/deactivate", managerOnly, v("param", idParam), async (c) => {
    const me = c.get("user");
    const { id } = c.req.valid("param");
    if (id === me.id) throw badRequest("You can't deactivate your own account.");
    const user = await userById(id);
    if (user.deactivatedAt) return c.json({ ok: true, message: `${user.name} is already deactivated.` });
    await db.transaction(async (tx) => {
      await tx.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, id));
      await tx.delete(sessions).where(eq(sessions.userId, id));
      await logActivity(tx, me, "User Deactivated", "user", id, user.name, user.email ?? "");
    });
    broadcast({ type: "invalidate", keys: ["directory", "users", `profile:${id}`] });
    return c.json({ ok: true, message: `${user.name} can no longer sign in. Their work is kept.` });
  })
  .post("/:id/reactivate", managerOnly, v("param", idParam), async (c) => {
    const me = c.get("user");
    const { id } = c.req.valid("param");
    const user = await userById(id);
    if (!user.deactivatedAt) return c.json({ ok: true, message: `${user.name} is already active.` });
    await db.transaction(async (tx) => {
      await assertSeat(tx);
      await tx.update(users).set({ deactivatedAt: null }).where(eq(users.id, id));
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
