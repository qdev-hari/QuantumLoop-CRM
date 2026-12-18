// Field-work session auto-end (SPEC 8.2, app.py L754): any active session whose day has reached
// 18:30 IST is closed at that 18:30 with end_source 'system_assumed'. Nothing is logged.
import { FIELD_WORK_AUTO_END } from "@crm/shared/enums";
import { istToDate, todayIst } from "@crm/shared/time";
import { and, eq } from "drizzle-orm";
import { db, type Tx } from "../../db/client";
import { fieldWorkSessions } from "../../db/schema";
import { perTenant } from "../../tenancy/context";

/** The module's clock. Tests replace `clock.now` to exercise the 18:30 rules. */
export const clock = { now: () => new Date() };

const last = perTenant(() => ({ run: 0 }));

/** The 18:30 IST instant that closes a work day. */
export function autoEndAt(workDate: string) {
  return istToDate(workDate, `${FIELD_WORK_AUTO_END}:00`);
}

export async function reconcileFieldSessions(force = false, now: Date = clock.now()) {
  // Cheap guard: at most once every 20 seconds per company.
  if (!force && Date.now() - last().run < 20_000) return;
  last().run = Date.now();
  const active = await db
    .select({ id: fieldWorkSessions.id, workDate: fieldWorkSessions.workDate })
    .from(fieldWorkSessions)
    .where(eq(fieldWorkSessions.status, "active"));
  for (const s of active) {
    const cutoff = autoEndAt(s.workDate);
    if (now.getTime() >= cutoff.getTime()) {
      await db
        .update(fieldWorkSessions)
        .set({ endedAt: cutoff, endSource: "system_assumed", status: "closed" })
        .where(and(eq(fieldWorkSessions.id, s.id), eq(fieldWorkSessions.status, "active")));
    }
  }
}

/**
 * The user's active session for today (app.py _active_field_session). A session whose 18:30 has
 * passed counts as closed even if the throttled reconcile has not run yet.
 */
export async function activeSession(tx: Tx, userId: number, now: Date = clock.now()) {
  const row = (
    await tx
      .select()
      .from(fieldWorkSessions)
      .where(
        and(
          eq(fieldWorkSessions.userId, userId),
          eq(fieldWorkSessions.workDate, todayIst(now)),
          eq(fieldWorkSessions.status, "active"),
        ),
      )
      .limit(1)
  )[0];
  if (!row) return null;
  if (now.getTime() >= autoEndAt(row.workDate).getTime()) {
    await reconcileFieldSessions(true, now);
    return null;
  }
  return row;
}
