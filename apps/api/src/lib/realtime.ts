// In-process pub/sub for live updates (PLAN 6, SPEC 13.4). One process serves every socket, so
// there is no broker: a write that changes a user's counts calls pushCounts(userId), and the hub
// sends to that user's open sockets. Nothing polls the database on a timer.
import type { LiveMessage } from "@crm/shared/realtime";

export type LiveSocket = { send(data: string): void; close(code?: number, reason?: string): void };

const sockets = new Map<number, Set<LiveSocket>>();
let total = 0;

export function socketCount() {
  return total;
}

// Presence: a user is online while at least one of their tabs holds a socket.
type PresenceListener = (userId: number, online: boolean) => void;
const presenceListeners: PresenceListener[] = [];
export function onPresenceChange(fn: PresenceListener) {
  presenceListeners.push(fn);
}
function presence(userId: number, online: boolean) {
  for (const fn of presenceListeners) {
    try {
      fn(userId, online);
    } catch (err) {
      console.error("presence listener failed", err);
    }
  }
}
export function isOnline(userId: number) {
  return sockets.has(userId);
}

export function addSocket(userId: number, ws: LiveSocket) {
  let set = sockets.get(userId);
  const first = !set;
  if (!set) {
    set = new Set();
    sockets.set(userId, set);
  }
  if (!set.has(ws)) {
    set.add(ws);
    total += 1;
  }
  if (first) presence(userId, true);
}

export function removeSocket(userId: number, ws: LiveSocket) {
  const set = sockets.get(userId);
  if (set?.delete(ws)) {
    total -= 1;
    if (!set.size) {
      sockets.delete(userId);
      presence(userId, false);
    }
  }
}

export function connectedUserIds() {
  return [...sockets.keys()];
}

export function publish(userId: number, message: LiveMessage) {
  const set = sockets.get(userId);
  if (!set) return;
  const data = JSON.stringify(message);
  for (const ws of set) {
    try {
      ws.send(data);
    } catch {
      // a closing socket; its close handler removes it
    }
  }
}

export function publishMany(userIds: Iterable<number | null | undefined>, message: LiveMessage) {
  for (const id of new Set(userIds)) if (id) publish(id, message);
}

/** Tell every connected user that some cached data changed (e.g. a task list). */
export function broadcast(message: LiveMessage) {
  for (const id of sockets.keys()) publish(id, message);
}

// ---- counts ----

type CountsProvider = (userId: number) => Promise<LiveMessage & { type: "counts" }>;
let provider: CountsProvider | null = null;
const pending = new Map<number, ReturnType<typeof setTimeout>>();

export function setCountsProvider(fn: CountsProvider) {
  provider = fn;
}

/** Recompute and push a user's unread counts, coalescing bursts into one query. */
export function pushCounts(...userIds: Array<number | null | undefined>) {
  for (const userId of new Set(userIds)) {
    if (!userId || !sockets.has(userId) || pending.has(userId)) continue;
    pending.set(
      userId,
      setTimeout(async () => {
        pending.delete(userId);
        if (!provider || !sockets.has(userId)) return;
        try {
          publish(userId, await provider(userId));
        } catch (err) {
          console.error("live counts failed", err);
        }
      }, 40),
    );
  }
}
