import { AsyncLocalStorage } from "node:async_hooks";
import { db, type Tx } from "../db/client";

const pending = new AsyncLocalStorage<Array<() => void>>();

type TxHandle = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Run work in one database transaction. Callbacks registered with afterCommit() inside it run only
 * once the transaction has committed — used for realtime pushes and file clean-up.
 */
export async function transaction<T>(fn: (tx: TxHandle) => Promise<T>): Promise<T> {
  const outer = pending.getStore();
  if (outer) return db.transaction(fn); // nested: the outermost transaction flushes
  const callbacks: Array<() => void> = [];
  const result = await pending.run(callbacks, () => db.transaction(fn));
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
  const list = pending.getStore();
  if (list) list.push(cb);
  else cb();
}

export type { Tx };
