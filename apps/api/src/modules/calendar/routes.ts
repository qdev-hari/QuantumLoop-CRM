// Google Calendar connection for the signed-in person (mounted at /api/calendar).
import { count, eq } from "drizzle-orm";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import { z } from "zod";
import { cookieOptions } from "../../auth/sessions";
import { db } from "../../db/client";
import { calendarConnections, calendarEvents } from "../../db/schema";
import { env } from "../../env";
import { registerJob } from "../../jobs";
import { logActivity } from "../../lib/audit";
import { router } from "../../lib/context";
import { badRequest } from "../../lib/errors";
import { v } from "../../lib/validate";
import {
  CALENDAR_SCOPE,
  calendarApi,
  calendarAvailable,
  finishConnect,
  accessToken as getAccessToken,
  revoke,
  startConnect,
} from "./google";
import { seal, unseal } from "./secrets";
import { syncAll, syncUser } from "./sync";

registerJob({ name: "calendar-sync", everyMinutes: 1, run: syncAll });

const STATE_COOKIE = "crm_calendar_oauth";

function back(userId: number, outcome: { connected: true } | { error: string }) {
  const q = "error" in outcome ? `calendarError=${encodeURIComponent(outcome.error)}` : "calendar=connected";
  return `/profile/${userId}?${q}`;
}

async function status(userId: number) {
  const [conn] = await db.select().from(calendarConnections).where(eq(calendarConnections.userId, userId));
  if (!conn) return { available: calendarAvailable(), connection: null };
  const [{ n }] = (await db
    .select({ n: count() })
    .from(calendarEvents)
    .where(eq(calendarEvents.userId, userId))) as [{ n: number }];
  return {
    available: calendarAvailable(),
    connection: {
      googleEmail: conn.googleEmail,
      status: conn.status,
      lastError: conn.lastError,
      lastSyncedAt: conn.lastSyncedAt,
      connectedAt: conn.connectedAt,
      events: n,
    },
  };
}

export const calendarRoutes = router()
  .get("/", async (c) => c.json(await status(c.get("user").id)))

  // A full-page visit from the profile page; Google sends the person back to /callback.
  .get("/connect", async (c) => {
    const user = c.get("user");
    if (!calendarAvailable())
      return c.redirect(back(user.id, { error: "Google Calendar is not set up on this server yet." }));
    const { url, state, verifier } = await startConnect(user.email);
    await setSignedCookie(
      c,
      STATE_COOKIE,
      JSON.stringify({ state, verifier, userId: user.id }),
      env.SESSION_SECRET,
      {
        ...cookieOptions(),
        maxAge: 600,
      },
    );
    return c.redirect(url);
  })

  .get("/callback", async (c) => {
    const user = c.get("user");
    const raw = await getSignedCookie(c, env.SESSION_SECRET, STATE_COOKIE);
    deleteCookie(c, STATE_COOKIE, { path: "/" });
    let saved: { state: string; verifier: string; userId: number } | null = null;
    try {
      saved = JSON.parse(raw || "");
    } catch {
      // handled below
    }
    const code = c.req.query("code");
    if (c.req.query("error") === "access_denied")
      return c.redirect(back(user.id, { error: "Google Calendar was not connected." }));
    if (!saved || saved.userId !== user.id || !code || c.req.query("state") !== saved.state)
      return c.redirect(
        back(user.id, { error: "Connecting Google Calendar could not be verified. Try again." }),
      );

    let grant: Awaited<ReturnType<typeof finishConnect>>;
    try {
      grant = await finishConnect(code, saved.verifier);
    } catch (err) {
      console.error("calendar connect failed", err);
      return c.redirect(back(user.id, { error: "Google Calendar could not be connected. Try again." }));
    }
    if (!grant.scopes.includes(CALENDAR_SCOPE)) {
      await revoke(grant.refreshToken);
      return c.redirect(
        back(user.id, {
          error: "Tick the calendar permission on Google's screen so the CRM can add your events.",
        }),
      );
    }

    // Reconnecting the same Google account keeps the calendar and its events; another account
    // starts over with a new calendar.
    const [prior] = await db
      .select()
      .from(calendarConnections)
      .where(eq(calendarConnections.userId, user.id));
    const keep = prior && prior.status !== "removed" && prior.googleEmail === grant.email;
    if (prior && !keep) await db.delete(calendarEvents).where(eq(calendarEvents.userId, user.id));
    const values = {
      googleEmail: grant.email,
      refreshToken: await seal(grant.refreshToken),
      calendarId: keep ? prior.calendarId : null,
      status: "active",
      lastError: null,
      connectedAt: new Date(),
    };
    await db
      .insert(calendarConnections)
      .values({ userId: user.id, ...values })
      .onConflictDoUpdate({ target: calendarConnections.userId, set: values });
    await logActivity(db, user, "Connected Google Calendar", "user", user.id, grant.email ?? "");
    // The first sync can take a while for a long list; the minute job carries on after it.
    void syncUser(user.id).catch((err) => console.error("first calendar sync failed", err));
    return c.redirect(back(user.id, { connected: true }));
  })

  .post("/sync", async (c) => {
    const userId = c.get("user").id;
    const result = await syncUser(userId);
    if (!result) throw badRequest("Connect Google Calendar first.");
    return c.json({ ...(await status(userId)), result });
  })

  // removeCalendar: also delete the "QuantumLoop CRM" calendar (and so every event on it) from Google.
  .delete("/", v("query", z.object({ removeCalendar: z.enum(["0", "1"]).optional() })), async (c) => {
    const user = c.get("user");
    const [conn] = await db.select().from(calendarConnections).where(eq(calendarConnections.userId, user.id));
    if (!conn) return c.json({ ok: true, message: "Google Calendar was not connected." });
    const token = await unseal(conn.refreshToken);
    let calendarKept = Boolean(conn.calendarId);
    if (token && conn.calendarId && c.req.valid("query").removeCalendar === "1") {
      try {
        await calendarApi(await getAccessToken(token)).deleteCalendar(conn.calendarId);
        calendarKept = false;
      } catch (err) {
        console.error("removing the Google calendar failed", err);
      }
    }
    if (token) await revoke(token);
    await db.delete(calendarConnections).where(eq(calendarConnections.userId, user.id));
    await db.delete(calendarEvents).where(eq(calendarEvents.userId, user.id));
    await logActivity(db, user, "Disconnected Google Calendar", "user", user.id, conn.googleEmail ?? "");
    return c.json({
      ok: true,
      message: calendarKept
        ? "Google Calendar disconnected. The QuantumLoop CRM calendar stays in Google; delete it there if you like."
        : "Google Calendar disconnected and the QuantumLoop CRM calendar removed.",
    });
  });
