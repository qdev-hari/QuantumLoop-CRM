// Live updates client (SPEC 13.4). WebSocket first; reconnects with backoff; falls back to
// polling /api/live/state every 5 s while visible, retrying the socket every 2 minutes.
import type { LiveCounts, LiveMessage, LiveState } from "@crm/shared/realtime";
import type { QueryClient } from "@tanstack/react-query";
import { api, call } from "./api";
import { DIRECTORY_KEY, type Directory } from "./people";

export const COUNTS_KEY = ["live", "counts"] as const;
export type Counts = LiveCounts & { chatCursor: number; noteCursor: number };

type Listener = (msg: LiveMessage) => void;
const listeners = new Set<Listener>();

/** Subscribe to every live message (chat screens, toasts). Returns an unsubscribe function. */
export function onLive(fn: Listener) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function dispatch(msg: LiveMessage) {
  for (const l of listeners) {
    try {
      l(msg);
    } catch (err) {
      console.error(err);
    }
  }
}

let started = false;
let socket: WebSocket | null = null;
let failures = 0;
let everOpened = false;
let pollTimer: number | undefined;
let retryTimer: number | undefined;
let polling = false;
let cursors = { chat: -1, note: -1 };
let userId = 0;

function cursorKey() {
  return `live-cursors-${userId}`;
}

function loadCursors() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(cursorKey()) ?? "null");
    if (saved && typeof saved.chat === "number") cursors = saved;
  } catch {
    // ignore
  }
}

function saveCursors(chat: number, note: number) {
  cursors = { chat, note };
  try {
    sessionStorage.setItem(cursorKey(), JSON.stringify(cursors));
  } catch {
    // ignore
  }
}

export function startRealtime(qc: QueryClient, uid: number) {
  if (started && uid === userId) return;
  stopRealtime();
  started = true;
  userId = uid;
  loadCursors();

  const handle = (msg: LiveMessage) => {
    if (msg.type === "counts") {
      const { type: _t, ...counts } = msg;
      qc.setQueryData(COUNTS_KEY, counts);
      saveCursors(counts.chatCursor, counts.noteCursor);
    } else if (msg.type === "invalidate") {
      for (const key of msg.keys) qc.invalidateQueries({ queryKey: key.split(":") });
      // The Team Work board is built from task timers and attendance.
      if (msg.keys.some((k) => k === "tasks" || k === "attendance"))
        qc.invalidateQueries({ queryKey: ["team-work"] });
      // The dashboard counts all of these.
      if (msg.keys.some((k) => ["cases", "tasks", "attendance", "leads", "projects", "renewals"].includes(k)))
        qc.invalidateQueries({ queryKey: ["dashboard"] });
    } else if (msg.type === "presence") {
      qc.setQueryData<Directory>(DIRECTORY_KEY, (old) =>
        old
          ? {
              users: old.users.map((u) =>
                u.id === msg.userId
                  ? { ...u, online: msg.online, lastSeenAt: msg.lastSeenAt ?? u.lastSeenAt }
                  : u,
              ),
            }
          : old,
      );
    } else if (msg.type === "notification") {
      qc.invalidateQueries({ queryKey: ["notifications"] });
    } else if (msg.type === "timer") {
      qc.invalidateQueries({ queryKey: ["timer"] });
    }
    dispatch(msg);
  };

  const connect = () => {
    window.clearTimeout(retryTimer);
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/api/live`);
    socket = ws;
    let opened = false;
    ws.onopen = () => {
      opened = true;
      everOpened = true;
      failures = 0;
      stopPolling();
    };
    ws.onmessage = (e) => {
      try {
        handle(JSON.parse(e.data) as LiveMessage);
      } catch {
        // ignore malformed
      }
    };
    ws.onclose = (e) => {
      if (socket === ws) socket = null;
      if (!started) return;
      if (e.code === 1008 || e.code === 1013) {
        startPolling(handle);
        retryTimer = window.setTimeout(connect, 120_000);
        return;
      }
      if (opened) {
        failures += 1;
        retryTimer = window.setTimeout(connect, Math.min(10_000, 2 ** failures * 1000));
        return;
      }
      failures += 1;
      if (failures >= 2 || !everOpened) {
        if (failures >= 2) startPolling(handle);
        retryTimer = window.setTimeout(connect, failures >= 2 ? 120_000 : 1500);
      } else {
        retryTimer = window.setTimeout(connect, 1500);
      }
    };
  };

  connect();
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("online", onOnline);
  function onVisible() {
    if (document.visibilityState === "visible" && !socket) connect();
  }
  function onOnline() {
    if (!socket) connect();
  }
  cleanup = () => {
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("online", onOnline);
  };
}

let cleanup: (() => void) | null = null;

function startPolling(handle: (msg: LiveMessage) => void) {
  if (polling) return;
  polling = true;
  const tick = async () => {
    if (!polling) return;
    if (document.visibilityState === "visible") {
      try {
        const state = (await call(
          api.live.state.$get({
            query: { chat_after: String(cursors.chat), note_after: String(cursors.note) },
          }),
        )) as LiveState;
        const { chats, notes, ...counts } = state;
        for (const c of chats)
          handle({
            type: "chat.message",
            senderName: c.name,
            groupName: c.groupName,
            message: {
              id: c.id,
              senderId: c.from,
              recipientId: c.group ? null : userId,
              groupId: c.group,
              body: c.body,
              attachments: [],
              sentAt: new Date().toISOString(),
              isRead: false,
              clientId: "",
            },
          });
        for (const n of notes) handle({ type: "notification", note: n });
        handle({ type: "counts", ...counts });
      } catch {
        // offline; try again next tick
      }
    }
    pollTimer = window.setTimeout(tick, 5000);
  };
  tick();
}

function stopPolling() {
  polling = false;
  window.clearTimeout(pollTimer);
}

export function stopRealtime() {
  started = false;
  stopPolling();
  window.clearTimeout(retryTimer);
  cleanup?.();
  cleanup = null;
  socket?.close();
  socket = null;
}
