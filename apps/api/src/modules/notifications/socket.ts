import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import type { WSContext } from "hono/ws";
import { loadSession, SESSION_COOKIE } from "../../auth/sessions";
import { env } from "../../env";
import { addSocket, type LiveSocket, removeSocket, socketCount } from "../../lib/realtime";
import { onSocketOpen } from "./service";

const appHost = new URL(env.APP_URL).host;

/** GET /api/live — one WebSocket per open tab (SPEC 13.4). Client messages are ignored. */
export async function liveSocketHandler(c: Context) {
  const origin = c.req.header("origin");
  let originOk = false;
  try {
    const host = origin ? new URL(origin).host : "";
    originOk =
      host === appHost || host === new URL(c.req.url).host || host === c.req.header("x-forwarded-host");
  } catch {
    originOk = false;
  }
  const session = originOk ? await loadSession(getCookie(c, SESSION_COOKIE) ?? "") : null;
  const full = socketCount() >= env.REALTIME_MAX_SOCKETS;
  let socket: LiveSocket | null = null;

  return {
    onOpen(_evt: Event, ws: WSContext) {
      if (!session) return ws.close(1008, "Sign in required");
      if (full) return ws.close(1013, "Try again later");
      socket = { send: (d) => ws.send(d), close: (code, reason) => ws.close(code, reason) };
      addSocket(session.user.id, socket);
      onSocketOpen(session.user.id).catch((err) => console.error("live open failed", err));
    },
    onClose() {
      if (session && socket) removeSocket(session.user.id, socket);
    },
    onError() {
      if (session && socket) removeSocket(session.user.id, socket);
    },
  };
}
