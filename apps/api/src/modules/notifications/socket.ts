import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import type { WSContext } from "hono/ws";
import { loadSession, SESSION_COOKIE } from "../../auth/sessions";
import { env } from "../../env";
import { type LiveSocket, removeSocket, socketCount, tryAddSocket } from "../../lib/realtime";
import { currentTenant, runInTenant } from "../../tenancy/context";
import { requestHost } from "../../tenancy/middleware";
import { sameSite } from "../../tenancy/registry";
import { onSocketOpen } from "./service";

/** GET /api/live — one WebSocket per open tab (SPEC 13.4). Client messages are ignored. */
export async function liveSocketHandler(c: Context) {
  // The socket's events fire outside the request, so they are put back in its company.
  const tenant = currentTenant();
  const originOk = sameSite(c.req.header("origin") ?? "", requestHost(c));
  const session = originOk ? await loadSession(getCookie(c, SESSION_COOKIE) ?? "") : null;
  const blocked = session?.user.mustChangePassword || session?.user.support;
  const full = socketCount() >= env.REALTIME_MAX_SOCKETS;
  let socket: LiveSocket | null = null;

  const leave = () => {
    const live = socket;
    if (session && live) runInTenant(tenant, () => removeSocket(session.user.id, live));
  };

  return {
    onOpen(_evt: Event, ws: WSContext) {
      if (!session || blocked) return ws.close(1008, "Sign in required");
      if (full) return ws.close(1013, "Try again later");
      socket = { send: (d) => ws.send(d), close: (code, reason) => ws.close(code, reason) };
      const live = socket;
      runInTenant(tenant, () => {
        // The web app treats 1013 as busy: it polls for a while and tries the socket again later.
        if (!tryAddSocket(session.user.id, live, env.REALTIME_MAX_SOCKETS_PER_USER)) {
          socket = null;
          ws.close(1013, "Too many tabs");
          return;
        }
        onSocketOpen(session.user.id).catch((err) => console.error("live open failed", err));
      });
    },
    onClose: () => leave(),
    onError: () => leave(),
  };
}
