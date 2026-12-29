// Google OAuth (for Calendar access) and the few Calendar API calls the sync needs. All HTTP goes
// through `http.fetch`, which the tests replace with a fake Google.
import { env } from "../../env";
import { currentTenant } from "../../tenancy/context";
import { stateFor } from "../../tenancy/middleware";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const API = "https://www.googleapis.com/calendar/v3";

/** Lets the app create calendars and manage events on those calendars only; nothing else is visible. */
export const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.app.created";
/** Lets the app create Google Meet meetings and manage the ones it created; no other meeting is visible. */
export const MEET_SCOPE = "https://www.googleapis.com/auth/meetings.space.created";
const MEET_API = "https://meet.googleapis.com/v2";
export const CALENDAR_NAME = "QuantumLoop CRM";
export const TIME_ZONE = "Asia/Kolkata";

export const http = { fetch: (url: string, init?: RequestInit) => fetch(url, init) };

export function calendarAvailable() {
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}

export function calendarRedirectUri() {
  return `${env.APP_URL.replace(/\/$/, "")}/api/calendar/callback`;
}

const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

/**
 * The address of Google's permission screen. With `meet` it also asks to create Meet meetings; for
 * someone already connected that is Google's incremental authorisation, so the screen shows only
 * what is new and the grant that comes back covers the calendar as well.
 */
export async function startConnect(loginHint?: string | null, { meet = false } = {}) {
  const state = stateFor(b64url(crypto.getRandomValues(new Uint8Array(24))), currentTenant().slug);
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
  );
  const url = new URL(AUTH_URL);
  url.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: calendarRedirectUri(),
    response_type: "code",
    scope: `openid email ${CALENDAR_SCOPE}${meet ? ` ${MEET_SCOPE}` : ""}`,
    access_type: "offline",
    // consent: Google only returns a refresh token when the person is shown the consent screen.
    prompt: "consent",
    include_granted_scopes: meet ? "true" : "false",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...(loginHint ? { login_hint: loginHint } : {}),
  }).toString();
  return { url: url.toString(), state, verifier };
}

export class GoogleError extends Error {
  constructor(
    public status: number,
    message: string,
    public reason = "",
    /** Google's finer reason when it gives one, such as ACCESS_TOKEN_SCOPE_INSUFFICIENT or SERVICE_DISABLED. */
    public info = "",
  ) {
    super(message);
  }
}

async function failure(res: Response, what: string) {
  let reason = "";
  let detail = "";
  let info = "";
  try {
    const body = (await res.json()) as {
      error?: string | { message?: string; status?: string; details?: Array<{ reason?: string }> };
    };
    if (typeof body.error === "string") reason = body.error;
    else if (body.error) {
      reason = body.error.status ?? "";
      detail = body.error.message ?? "";
      info = body.error.details?.find((d) => d.reason)?.reason ?? "";
    }
  } catch {
    // not JSON
  }
  return new GoogleError(
    res.status,
    `${what} failed (${res.status}${detail ? `: ${detail}` : ""})`,
    reason,
    info,
  );
}

export type Grant = { refreshToken: string; email: string | null; scopes: string[] };

/** Exchanges the authorization code. Throws GoogleError when Google refuses it. */
export async function finishConnect(code: string, verifier: string): Promise<Grant> {
  const res = await http.fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: calendarRedirectUri(),
      grant_type: "authorization_code",
      code_verifier: verifier,
    }),
  });
  if (!res.ok) throw await failure(res, "Google sign-in");
  const body = (await res.json()) as { refresh_token?: string; id_token?: string; scope?: string };
  if (!body.refresh_token) throw new GoogleError(400, "Google did not return a refresh token.");
  let email: string | null = null;
  try {
    const payload = JSON.parse(Buffer.from(body.id_token?.split(".")[1] ?? "", "base64url").toString("utf8"));
    email = typeof payload.email === "string" ? payload.email.toLowerCase() : null;
  } catch {
    // The email is only shown to the person; the connection works without it.
  }
  return { refreshToken: body.refresh_token, email, scopes: (body.scope ?? "").split(/\s+/).filter(Boolean) };
}

const accessTokens = new Map<string, { token: string; until: number }>();

/** A short-lived access token for a refresh token, cached until a minute before it expires. */
export async function accessToken(refreshToken: string): Promise<string> {
  const hit = accessTokens.get(refreshToken);
  if (hit && hit.until > Date.now()) return hit.token;
  const res = await http.fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });
  if (!res.ok) throw await failure(res, "Refreshing Google access");
  const body = (await res.json()) as { access_token: string; expires_in?: number };
  accessTokens.set(refreshToken, {
    token: body.access_token,
    until: Date.now() + Math.max(0, (body.expires_in ?? 3600) - 60) * 1000,
  });
  return body.access_token;
}

export function forgetAccessToken(refreshToken: string) {
  accessTokens.delete(refreshToken);
}

export async function revoke(refreshToken: string) {
  forgetAccessToken(refreshToken);
  try {
    await http.fetch(`${REVOKE_URL}?${new URLSearchParams({ token: refreshToken })}`, { method: "POST" });
  } catch {
    // Revoking is a courtesy; the token is deleted here either way.
  }
}

export type MeetSpace = { name: string; url: string; code: string | null };

/**
 * Creates a Google Meet meeting space for the person whose access token this is. The link stays
 * usable for as long as it is used now and then. Throws GoogleError; a 403 whose reason is
 * ACCESS_TOKEN_SCOPE_INSUFFICIENT or PERMISSION_DENIED means the Meet permission is missing.
 */
export async function createMeetSpace(token: string): Promise<MeetSpace> {
  const res = await http.fetch(`${MEET_API}/spaces`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: "{}",
  });
  if (!res.ok) throw await failure(res, "Creating the meeting");
  const body = (await res.json()) as { name?: string; meetingUri?: string; meetingCode?: string };
  if (!body.meetingUri) throw new GoogleError(502, "Google did not return a meeting link.");
  return { name: body.name ?? "", url: body.meetingUri, code: body.meetingCode ?? null };
}

export type GoogleEvent = Record<string, unknown>;

/** Calendar API calls for one person, authorised with their access token. */
export function calendarApi(token: string) {
  const send = async (method: string, path: string, body?: unknown) =>
    http.fetch(`${API}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const enc = encodeURIComponent;
  return {
    async createCalendar(): Promise<string> {
      const res = await send("POST", "/calendars", {
        summary: CALENDAR_NAME,
        description:
          "Tasks, reminders and lead follow-ups from QuantumLoop CRM. Changes here are kept in sync.",
        timeZone: TIME_ZONE,
      });
      if (!res.ok) throw await failure(res, "Creating the calendar");
      return ((await res.json()) as { id: string }).id;
    },
    async calendarExists(calendarId: string): Promise<boolean> {
      const res = await send("GET", `/calendars/${enc(calendarId)}`);
      if (res.status === 404 || res.status === 410) return false;
      if (!res.ok) throw await failure(res, "Reading the calendar");
      return true;
    },
    async deleteCalendar(calendarId: string) {
      const res = await send("DELETE", `/calendars/${enc(calendarId)}`);
      if (!res.ok && res.status !== 404 && res.status !== 410)
        throw await failure(res, "Removing the calendar");
    },
    /** The event, or null when it no longer exists (or was deleted in Google). */
    async getEvent(calendarId: string, eventId: string): Promise<GoogleEvent | null> {
      const res = await send("GET", `/calendars/${enc(calendarId)}/events/${enc(eventId)}`);
      if (res.status === 404 || res.status === 410) return null;
      if (!res.ok) throw await failure(res, "Reading an event");
      const event = (await res.json()) as GoogleEvent;
      return event.status === "cancelled" ? null : event;
    },
    /** Creates the event; false when an event with that id exists already. */
    async insertEvent(calendarId: string, event: GoogleEvent): Promise<boolean> {
      const res = await send("POST", `/calendars/${enc(calendarId)}/events`, event);
      if (res.status === 409) return false;
      if (!res.ok) throw await failure(res, "Adding an event");
      return true;
    },
    async updateEvent(calendarId: string, eventId: string, event: GoogleEvent) {
      const res = await send("PUT", `/calendars/${enc(calendarId)}/events/${enc(eventId)}`, event);
      if (!res.ok) throw await failure(res, "Updating an event");
    },
    async deleteEvent(calendarId: string, eventId: string) {
      const res = await send("DELETE", `/calendars/${enc(calendarId)}/events/${enc(eventId)}`);
      if (!res.ok && res.status !== 404 && res.status !== 410) throw await failure(res, "Removing an event");
    },
  };
}
