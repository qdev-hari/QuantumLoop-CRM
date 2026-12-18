import { AsyncLocalStorage } from "node:async_hooks";
import { db, type Tx } from "../db/client";
import { currentTenant } from "../tenancy/context";

type TxHandle = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The transaction this code is running in, and what to do once it has committed. */
type Running = { tx: TxHandle; tenantId: number; callbacks: Array<() => void> };
const running = new AsyncLocalStorage<Running>();

/**
 * Run work in one database transaction. Called inside another, it joins that one: either all of it is
 * saved or none is. If the inner part throws, only its own changes are undone, so the caller may catch
 * the error and go on. Callbacks registered with afterCommit() run only once the outermost transaction
 * has committed: used for realtime pushes and file clean-up.
 */
export async function transaction<T>(fn: (tx: TxHandle) => Promise<T>): Promise<T> {
  const tenantId = currentTenant().id;
  const outer = running.getStore();
  if (outer && outer.tenantId === tenantId) {
    const before = outer.callbacks.length;
    try {
      return await outer.tx.transaction((tx) => running.run({ ...outer, tx }, () => fn(tx)));
    } catch (err) {
      outer.callbacks.length = before; // undone, so nothing of it may be announced
      throw err;
    }
  }
  const callbacks: Array<() => void> = [];
  const result = await db.transaction((tx) => running.run({ tx, tenantId, callbacks }, () => fn(tx)));
  for (const cb of callbacks) {
    try {
      cb();
    } catch (err) {
      console.error("after-commit callback failed", err);
    }
  }
  return result;
}

/** Run now if not inside transaction(), else after it commits. Dropped if it rolls back. */
export function afterCommit(cb: () => void) {
  const now = running.getStore();
  if (now) now.callbacks.push(cb);
  else cb();
}

export type { Tx };
