import type { ModuleKey } from "@crm/shared/access";
import { and, sql as dsql, eq, gt, isNull } from "drizzle-orm";
import { db, type Tx } from "../db/client";
import { roles, sessions, userBranches, userRoles, users } from "../db/schema";
import { env } from "../env";
import { accessOf, type HeldRole, heldGrants, heldWorksCases } from "../lib/access";
import type { CurrentUser } from "../lib/context";

export const SESSION_COOKIE = "crm_session";
const REFRESH_AFTER_MS = 60 * 60 * 1000; // extend the session at most once an hour, to avoid a write per request

/** Password sign-ins are for shared and field phones, so they end sooner. */
export const PASSWORD_SESSION_DAYS = 30;

const PRIVATE = new Set<ModuleKey>(["chat", "reminders"]);

function lifetimeMs(days: number | null = null) {
  return (days ?? env.LOGIN_SESSION_DAYS) * 86_400_000;
}

export function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Buffer.from(bytes).toString("base64url");
}

export function hashToken(token: string) {
  return new Bun.CryptoHasher("sha256").update(token).digest("hex");
}

export async function createSession(
  tx: Tx,
  userId: number,
  userAgent?: string | null,
  days: number | null = null,
) {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + lifetimeMs(days));
  await tx
    .insert(sessions)
    .values({ id: hashToken(token), userId, expiresAt, days, userAgent: userAgent?.slice(0, 300) });
  return { token, expiresAt };
}

export async function loadSession(
  token: string,
): Promise<{ id: string; user: CurrentUser; refreshed: boolean; expiresAt: Date } | null> {
  if (!token || token.length > 100) return null;
  const id = hashToken(token);
  const row = await db
    .select({
      id: sessions.id,
      lastSeenAt: sessions.lastSeenAt,
      userId: users.id,
      name: users.name,
      role: users.role,
      email: users.email,
      days: sessions.days,
      support: sessions.support,
      expiresAt: sessions.expiresAt,
      mustChangePassword: users.mustChangePassword,
      branchIds: dsql<number[]>`coalesce((
        SELECT json_agg(b.id ORDER BY b.mine DESC, b.id) FROM (
          SELECT ${users.branchId} AS id, 1 AS mine WHERE ${users.branchId} IS NOT NULL
          UNION ALL SELECT ub.branch_id, 0 FROM ${userBranches} ub
            WHERE ub.user_id = ${users.id} AND ub.branch_id IS DISTINCT FROM ${users.branchId}
        ) b
      ), '[]'::json)`,
      held: dsql<HeldRole[]>`coalesce((
        SELECT json_agg(json_build_object('name', r.name, 'modules', r.modules, 'level', r.level,
          'reach', r.reach, 'permissions', r.permissions) ORDER BY r.name)
        FROM ${userRoles} ur JOIN ${roles} r ON r.id = ur.role_id WHERE ur.user_id = ${users.id}
      ), '[]'::json)`,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    // A deactivated account has no valid session, whatever its cookie says.
    .where(and(eq(sessions.id, id), gt(sessions.expiresAt, new Date()), isNull(users.deactivatedAt)))
    .limit(1)
    .then((r) => r[0]);
  if (!row) return null;
  let refreshed = false;
  const expiresAt = row.support ? row.expiresAt : new Date(Date.now() + lifetimeMs(row.days));
  if (!row.support && Date.now() - row.lastSeenAt.getTime() > REFRESH_AFTER_MS) {
    await db.update(sessions).set({ lastSeenAt: new Date(), expiresAt }).where(eq(sessions.id, id));
    refreshed = true;
  }
  const access = accessOf(row.role as CurrentUser["role"], row.held);
  return {
    id: row.id,
    user: {
      id: row.userId,
      name: row.name,
      role: row.role as CurrentUser["role"],
      email: row.email,
      ...access,
      // Support sees the company's records, not the conversations of the person who let them in.
      modules: row.support ? access.modules.filter((m) => !PRIVATE.has(m)) : access.modules,
      support: row.support,
      supportUntil: row.support ? row.expiresAt.toISOString() : null,
      grants: heldGrants(row.role as CurrentUser["role"], row.held),
      worksCases: heldWorksCases(row.role as CurrentUser["role"], row.held),
      branchIds: row.branchIds,
      mustChangePassword: row.mustChangePassword,
    },
    refreshed,
    expiresAt,
  };
}

export async function deleteSession(id: string) {
  await db.delete(sessions).where(eq(sessions.id, id));
}

export async function pruneExpiredSessions() {
  await db.delete(sessions).where(dsql`${sessions.expiresAt} < now()`);
}

// Browsers cap cookie lifetime at 400 days. The server-side session can last longer
// (LOGIN_SESSION_DAYS); the cookie is re-issued whenever the session is extended.
const COOKIE_MAX_MS = 399 * 86_400_000;

export function cookieOptions(expires?: Date) {
  const capped = expires ? new Date(Math.min(expires.getTime(), Date.now() + COOKIE_MAX_MS)) : undefined;
  return {
    httpOnly: true,
    secure: env.SESSION_COOKIE_SECURE,
    sameSite: "Lax" as const,
    path: "/",
    ...(capped ? { expires: capped } : {}),
  };
}
