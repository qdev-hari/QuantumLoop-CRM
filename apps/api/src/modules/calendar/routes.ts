// Google Calendar connection for the signed-in person (mounted at /api/calendar).
import { count, eq } from "drizzle-orm";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import { z } from "zod";
import { safeNext } from "../../auth/routes";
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
  MEET_SCOPE,
  revoke,
  startConnect,
} from "./google";
import { seal, unseal } from "./secrets";
import { syncAll, syncUser } from "./sync";

registerJob({ name: "calendar-sync", everyMinutes: 1, run: syncAll });

const STATE_COOKIE = "crm_calendar_oauth";

type Outcome = { connected: true } | { error: string };
/** What the visit to Google was started with, kept in a signed cookie until Google sends the person back. */
type Visit = {
  state: string;
  verifier: string;
  userId: number;
  /** Also ask to create Google Meet meetings. */
  meet?: boolean;
  /** Started in a small window, which ends on /google-done and closes itself. */
  popup?: boolean;
  /** A full-page visit started somewhere other than the profile: go back there. */
  next?: string | null;
};

/** Where the person lands afterwards. A pop-up ends on a page that tells the window that opened it. */
function back(userId: number, outcome: Outcome, visit?: Pick<Visit, "meet" | "popup" | "next"> | null) {
  const q =
    "error" in outcome
      ? `calendarError=${encodeURIComponent(outcome.error)}`
      : `calendar=${visit?.meet ? "meetings" : "connected"}`;
  if (visit?.popup) return `/google-done?${q}`;
  const next = safeNext(visit?.next);
  return next ? `${next}${next.includes("?") ? "&" : "?"}${q}` : `/profile/${userId}?${q}`;
}

/** A connection Google still accepts: its token is in use, so nothing here may revoke it. */
const working = (status: string) => status === "active" || status === "error";

async function status(userId: number) {
  const [conn] = await db.select().from(calendarConnections).where(eq(calendarConnections.userId, userId));
  if (!conn) return { available: calendarAvailable(), canMeet: false, connection: null };
  const [{ n }] = (await db
    .select({ n: count() })
    .from(calendarEvents)
    .where(eq(calendarEvents.userId, userId))) as [{ n: number }];
  return {
    available: calendarAvailable(),
    /** Whether Start meeting works now, or Google's permission screen is needed first. */
    canMeet: working(conn.status) && conn.scopes.includes(MEET_SCOPE),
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

  // A visit to Google's permission screen; Google sends the person back to /callback. From the
  // profile it is a full page. Start meeting opens it in a small window (popup=1) with meet=1, which
  // asks to create Meet meetings as well; someone already connected is shown only that.
  .get(
    "/connect",
    v(
      "query",
      z.object({
        meet: z.enum(["0", "1"]).optional(),
        popup: z.enum(["0", "1"]).optional(),
        next: z.string().max(500).optional(),
      }),
    ),
    async (c) => {
      const user = c.get("user");
      const q = c.req.valid("query");
      const visit = { meet: q.meet === "1", popup: q.popup === "1", next: safeNext(q.next) };
      if (!calendarAvailable())
        return c.redirect(
          back(user.id, { error: "Google Calendar is not set up on this server yet." }, visit),
        );
      const [conn] = await db
        .select({ email: calendarConnections.googleEmail, status: calendarConnections.status })
        .from(calendarConnections)
        .where(eq(calendarConnections.userId, user.id));
      // Someone connected is steered to the account they connected; anyone else to their CRM email.
      const hint = conn && working(conn.status) ? conn.email : user.email;
      const { url, state, verifier } = await startConnect(hint, { meet: visit.meet });
      await setSignedCookie(
        c,
        STATE_COOKIE,
        JSON.stringify({ state, verifier, userId: user.id, ...visit } satisfies Visit),
        env.SESSION_SECRET,
        { ...cookieOptions(), maxAge: 600 },
      );
      return c.redirect(url);
    },
  )

  .get("/callback", async (c) => {
    const user = c.get("user");
    const raw = await getSignedCookie(c, env.SESSION_SECRET, STATE_COOKIE);
    deleteCookie(c, STATE_COOKIE, { path: "/" });
    let saved: Visit | null = null;
    try {
      saved = JSON.parse(raw || "");
    } catch {
      // handled below
    }
    const code = c.req.query("code");
    const mine = saved && saved.userId === user.id ? saved : null;
    const to = (outcome: Outcome) => c.redirect(back(user.id, outcome, mine));
    if (c.req.query("error") === "access_denied")
      return to({
        error: mine?.meet ? "Google was not given permission." : "Google Calendar was not connected.",
      });
    if (!mine || !code || c.req.query("state") !== mine.state)
      return to({ error: "Connecting Google Calendar could not be verified. Try again." });

    let grant: Awaited<ReturnType<typeof finishConnect>>;
    try {
      grant = await finishConnect(code, mine.verifier);
    } catch (err) {
      console.error("calendar connect failed", err);
      return to({ error: "Google Calendar could not be connected. Try again." });
    }
    const [prior] = await db
      .select()
      .from(calendarConnections)
      .where(eq(calendarConnections.userId, user.id));
    const sameAccount = Boolean(prior) && prior!.googleEmail === grant.email;
    const hasMeet = grant.scopes.includes(MEET_SCOPE);

    // Asking a working connection for one more permission. Whatever comes back, the calendar that
    // already works is left alone: a token is never revoked here, because revoking any token ends
    // the person's whole grant, and another account never replaces the connected one by accident.
    if (mine.meet && prior && working(prior.status)) {
      if (!sameAccount)
        return to({
          error: `Choose ${prior.googleEmail ?? "the Google account"} that is already connected, then allow meetings.`,
        });
      if (!grant.scopes.includes(CALENDAR_SCOPE) || !hasMeet)
        return to({
          error: "Tick the Google Meet permission on Google's screen so the CRM can start meetings.",
        });
      await db
        .update(calendarConnections)
        .set({
          refreshToken: await seal(grant.refreshToken),
          scopes: [CALENDAR_SCOPE, MEET_SCOPE],
          status: "active",
          lastError: null,
        })
        .where(eq(calendarConnections.userId, user.id));
      await logActivity(db, user, "Allowed Google Meet meetings", "user", user.id, grant.email ?? "");
      return to({ connected: true });
    }

    if (!grant.scopes.includes(CALENDAR_SCOPE)) {
      if (!(prior && working(prior.status) && sameAccount)) await revoke(grant.refreshToken);
      return to({
        error: "Tick the calendar permission on Google's screen so the CRM can add your events.",
      });
    }

    // Reconnecting the same Google account keeps the calendar and its events; another account
    // starts over with a new calendar.
    const keep = prior && prior.status !== "removed" && sameAccount;
    if (prior && !keep) await db.delete(calendarEvents).where(eq(calendarEvents.userId, user.id));
    const values = {
      googleEmail: grant.email,
      refreshToken: await seal(grant.refreshToken),
      calendarId: keep ? prior.calendarId : null,
      scopes: hasMeet ? [CALENDAR_SCOPE, MEET_SCOPE] : [CALENDAR_SCOPE],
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
    // The calendar is connected either way; meetings need the second tick.
    if (mine.meet && !hasMeet)
      return to({
        error:
          "Google Calendar is connected. Tick the Google Meet permission as well so the CRM can start meetings.",
      });
    return to({ connected: true });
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
