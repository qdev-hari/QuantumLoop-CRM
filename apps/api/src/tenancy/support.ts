// Letting the platform's support people look at a company. Only a manager there can allow it, for a few
// hours. The visit sees what that manager sees, except chats and personal reminders, can change or download
// nothing, and is written down on both sides.
import { and, desc, eq, gt, isNotNull, isNull } from "drizzle-orm";
import { hashToken, randomToken } from "../auth/sessions";
import { db, type Tx } from "../db/client";
import { activityLogs, sessions, supportAccess, users } from "../db/schema";
import { logActivity } from "../lib/audit";
import type { CurrentUser } from "../lib/context";
import { AppError } from "../lib/errors";
import { currentTenant } from "./context";
import { control } from "./registry";
import { supportTickets } from "./schema";

export const SUPPORT_HOURS = [1, 4, 24, 72] as const;
const TICKET_MS = 60_000;

/** The permission in force now, if any. It falls away when the manager who gave it loses that role. */
export async function openGrant(reader: Tx = db) {
  const [row] = await reader
    .select({
      id: supportAccess.id,
      allowedBy: supportAccess.allowedBy,
      byName: users.name,
      expiresAt: supportAccess.expiresAt,
    })
    .from(supportAccess)
    .innerJoin(users, eq(users.id, supportAccess.allowedBy))
    .where(
      and(
        isNull(supportAccess.endedAt),
        gt(supportAccess.expiresAt, new Date()),
        eq(users.role, "manager"),
        isNull(users.deactivatedAt),
      ),
    )
    .orderBy(desc(supportAccess.id))
    .limit(1);
  return row ?? null;
}

export async function supportState() {
  const grant = await openGrant();
  const visits = await db
    .select({
      id: activityLogs.id,
      who: activityLogs.userName,
      why: activityLogs.reason,
      at: activityLogs.createdAt,
    })
    .from(activityLogs)
    .where(eq(activityLogs.action, "Support Visit"))
    .orderBy(desc(activityLogs.id))
    .limit(10);
  return { grant: grant && { byName: grant.byName, until: grant.expiresAt }, visits };
}

async function end(tx: Tx) {
  await tx.update(supportAccess).set({ endedAt: new Date() }).where(isNull(supportAccess.endedAt));
  await tx.delete(sessions).where(isNotNull(sessions.support));
}

export async function allowSupport(me: CurrentUser, hours: number) {
  await db.transaction(async (tx) => {
    await end(tx);
    await tx
      .insert(supportAccess)
      .values({ allowedBy: me.id, expiresAt: new Date(Date.now() + hours * 3_600_000) });
    await logActivity(
      tx,
      me,
      "Support Access Allowed",
      "company_settings",
      null,
      "Support access",
      `For ${hours} hour${hours === 1 ? "" : "s"}`,
    );
  });
}

export async function endSupport(me: CurrentUser) {
  await db.transaction(async (tx) => {
    await end(tx);
    await logActivity(tx, me, "Support Access Ended", "company_settings", null, "Support access");
  });
}

/** A pass for the company in context, used once within a minute. Throws unless a manager there allows it. */
export async function issueTicket(adminName: string, reason: string) {
  if (!(await openGrant()))
    throw new AppError(
      409,
      "This company has not let support in. A manager there can, under Customise, Company.",
    );
  const token = randomToken();
  await control.insert(supportTickets).values({
    id: hashToken(token),
    tenantId: currentTenant().id,
    adminName,
    reason,
    expiresAt: new Date(Date.now() + TICKET_MS),
  });
  return token;
}

/** Turns a pass into a view-only session that ends when the permission does. Null: not usable. */
export async function redeemTicket(token: string, userAgent?: string) {
  if (!token || token.length > 100) return null;
  const [ticket] = await control
    .delete(supportTickets)
    .where(and(eq(supportTickets.id, hashToken(token)), eq(supportTickets.tenantId, currentTenant().id)))
    .returning();
  if (!ticket || ticket.expiresAt < new Date()) return null;
  const grant = await openGrant();
  if (!grant) return null;
  const session = randomToken();
  await db.transaction(async (tx) => {
    await tx.insert(sessions).values({
      id: hashToken(session),
      userId: grant.allowedBy,
      expiresAt: grant.expiresAt,
      support: ticket.adminName,
      userAgent: userAgent?.slice(0, 300),
    });
    await logActivity(
      tx,
      { id: null as never, name: `Support: ${ticket.adminName}` },
      "Support Visit",
      "company_settings",
      null,
      "Support access",
      "View only",
      { reason: ticket.reason },
    );
  });
  return { token: session, expiresAt: grant.expiresAt };
}
