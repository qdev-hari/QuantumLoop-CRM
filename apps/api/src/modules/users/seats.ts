import { count, sql as dsql, isNull } from "drizzle-orm";
import type { Tx } from "../../db/client";
import { users } from "../../db/schema";
import { conflict } from "../../lib/errors";
import { currentTenant } from "../../tenancy/context";

/** Refuse one more active person when the company has used up its plan. Call inside the transaction. */
export async function assertSeat(tx: Tx) {
  const { maxUsers } = currentTenant();
  if (maxUsers === null) return;
  // One at a time, so two managers adding people together cannot pass the limit.
  await tx.execute(dsql`SELECT pg_advisory_xact_lock(hashtext('user-seats'))`);
  const [row] = await tx.select({ n: count() }).from(users).where(isNull(users.deactivatedAt));
  if (row!.n >= maxUsers)
    throw conflict(
      `Your plan includes ${maxUsers} active ${maxUsers === 1 ? "user" : "users"}. Deactivate someone or ask for a larger plan.`,
    );
}
