// In-process pub/sub for live updates (PLAN 6, SPEC 13.4). One process serves every socket, so
// there is no broker: a write that changes a user's counts calls pushCounts(userId), and the hub
// sends to that user's open sockets. Nothing polls the database on a timer.
import type { LiveMessage } from "@crm/shared/realtime";
import { perTenant } from "../tenancy/context";

export type LiveSocket = { send(data: string): void; close(code?: number, reason?: string): void };

// Everything here works within the current company: user 1 of one company is not user 1 of another.
const socketsOf = perTenant(() => new Map<number, Set<LiveSocket>>());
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
  return socketsOf().has(userId);
}

export function addSocket(userId: number, ws: LiveSocket) {
  const sockets = socketsOf();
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

/**
 * addSocket, unless this person already holds `most` sockets in this company. The check and the add
 * happen together, so tabs opened in the same instant cannot all slip past the count.
 */
export function tryAddSocket(userId: number, ws: LiveSocket, most: number) {
  const set = socketsOf().get(userId);
  if (set && !set.has(ws) && set.size >= most) return false;
  addSocket(userId, ws);
  return true;
}

export function removeSocket(userId: number, ws: LiveSocket) {
  const sockets = socketsOf();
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
  return [...socketsOf().keys()];
}

/** Disconnect everyone in the current company (its account was paused). */
export function closeAllSockets() {
  for (const set of socketsOf().values()) for (const ws of [...set]) ws.close(1008, "Account paused");
}

export function publish(userId: number, message: LiveMessage) {
  const set = socketsOf().get(userId);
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
  for (const id of socketsOf().keys()) publish(id, message);
}

// ---- counts ----

type CountsProvider = (userId: number) => Promise<LiveMessage & { type: "counts" }>;
let provider: CountsProvider | null = null;
const pendingOf = perTenant(() => new Map<number, ReturnType<typeof setTimeout>>());

export function setCountsProvider(fn: CountsProvider) {
  provider = fn;
}

/** Recompute and push a user's unread counts, coalescing bursts into one query. */
export function pushCounts(...userIds: Array<number | null | undefined>) {
  const sockets = socketsOf();
  const pending = pendingOf();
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
