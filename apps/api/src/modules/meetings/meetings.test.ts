import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { db } from "../../db/client";
import {
  activityLogs,
  calendarConnections,
  calendarEvents,
  chatGroupMembers,
  chatGroups,
  chatMessages,
  emailOutbox,
  emailSettings,
  emailTemplates,
  meetingPeople,
  meetings,
  notifications,
  users,
} from "../../db/schema";
import { env } from "../../env";
import { client, makeUser, resetDb, type TestUser } from "../../test/helpers";
import { CALENDAR_SCOPE, http, MEET_SCOPE } from "../calendar/google";
import { seal, unseal } from "../calendar/secrets";
import { syncUser } from "../calendar/sync";
import { clock, sendMeetingReminders } from "./service";

// ---------- a fake Google ----------

type FakeEvent = Record<string, unknown> & { status: string };
const google = {
  /** What the person ticked on the permission screen. */
  grant: [CALENDAR_SCOPE, MEET_SCOPE] as string[],
  account: "Person@Example.test",
  tokens: 0,
  spaces: 0,
  revoked: [] as string[],
  /** Answer for the next request to create a meeting. */
  meet: "ok" as "ok" | "scope" | "disabled" | "down" | "expired",
  calendars: new Map<string, Map<string, FakeEvent>>(),
  calls: [] as string[],
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function fakeFetch(url: string, init?: RequestInit): Promise<Response> {
  const method = init?.method ?? "GET";
  const u = new URL(url);
  google.calls.push(`${method} ${u.hostname}${u.pathname}`);
  if (u.hostname === "oauth2.googleapis.com" && u.pathname === "/token") {
    const form = new URLSearchParams(String(init?.body));
    if (form.get("grant_type") === "authorization_code") {
      google.tokens += 1;
      const idToken = `x.${Buffer.from(JSON.stringify({ email: google.account })).toString("base64url")}.y`;
      return json({
        refresh_token: `refresh-${google.tokens}`,
        id_token: idToken,
        scope: ["openid", "email", ...google.grant].join(" "),
      });
    }
    return json({
      access_token: `access-${form.get("refresh_token")}-${google.calls.length}`,
      expires_in: 3600,
    });
  }
  if (u.pathname === "/revoke") {
    google.revoked.push(u.searchParams.get("token") ?? "");
    return new Response(null, { status: 200 });
  }
  if (u.hostname === "meet.googleapis.com") {
    if (google.meet === "scope")
      return json(
        {
          error: {
            code: 403,
            message: "Request had insufficient authentication scopes.",
            status: "PERMISSION_DENIED",
            details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }],
          },
        },
        403,
      );
    if (google.meet === "disabled")
      return json(
        {
          error: {
            code: 403,
            message: "API not enabled",
            status: "PERMISSION_DENIED",
            details: [{ reason: "SERVICE_DISABLED" }],
          },
        },
        403,
      );
    if (google.meet === "down")
      return json({ error: { code: 503, message: "Unavailable", status: "UNAVAILABLE" } }, 503);
    if (google.meet === "expired") {
      google.meet = "ok"; // the second go, with a fresh access token, works
      return json({ error: { code: 401, message: "Invalid Credentials", status: "UNAUTHENTICATED" } }, 401);
    }
    google.spaces += 1;
    return json({
      name: `spaces/s${google.spaces}`,
      meetingUri: `https://meet.google.com/abc-defg-${String(google.spaces).padStart(3, "0")}`,
      meetingCode: `abc-defg-${String(google.spaces).padStart(3, "0")}`,
    });
  }

  // The calendar: just enough for the sync.
  const path = u.pathname.replace("/calendar/v3", "").split("/").map(decodeURIComponent);
  const body = init?.body ? (JSON.parse(String(init.body)) as FakeEvent) : null;
  if (path.length === 2 && method === "POST") {
    const id = `cal-${google.calendars.size + 1}`;
    google.calendars.set(id, new Map());
    return json({ id });
  }
  const cal = google.calendars.get(path[2] ?? "");
  if (!cal) return json({ error: { status: "NOT_FOUND" } }, 404);
  if (path.length === 3) return json({ id: path[2] });
  if (path.length === 4 && method === "POST") {
    if (cal.has(String(body!.id))) return json({ error: { status: "ALREADY_EXISTS" } }, 409);
    cal.set(String(body!.id), body!);
    return json(body);
  }
  if (method === "PUT") {
    cal.set(path[4]!, body!);
    return json(body);
  }
  const event = cal.get(path[4] ?? "");
  if (!event) return json({ error: { status: "NOT_FOUND" } }, 404);
  if (method === "DELETE") {
    event.status = "cancelled";
    return new Response(null, { status: 204 });
  }
  return json(event);
}

const real = {
  fetch: http.fetch,
  id: env.GOOGLE_CLIENT_ID,
  secret: env.GOOGLE_CLIENT_SECRET,
  now: clock.now,
};
beforeAll(() => {
  http.fetch = fakeFetch;
  env.GOOGLE_CLIENT_ID = "test-client";
  env.GOOGLE_CLIENT_SECRET = "test-secret";
});
afterAll(() => {
  http.fetch = real.fetch;
  env.GOOGLE_CLIENT_ID = real.id;
  env.GOOGLE_CLIENT_SECRET = real.secret;
  clock.now = real.now;
});

/** 30 Dec 2026, 10:00 in India. */
const NOW = new Date("2026-12-30T04:30:00Z");
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

let boss: TestUser;
let asha: TestUser;
let ravi: TestUser;
let outsider: TestUser;
beforeEach(async () => {
  await resetDb();
  Object.assign(google, {
    grant: [CALENDAR_SCOPE, MEET_SCOPE],
    account: "Person@Example.test",
    spaces: 0,
    revoked: [],
    meet: "ok",
    calls: [],
  });
  google.calendars.clear();
  clock.now = () => NOW;
  boss = await makeUser("manager", "Meera Nair");
  asha = await makeUser("telecaller", "Asha Rao");
  ravi = await makeUser("field_sales", "Ravi Kumar");
  outsider = await makeUser("telecaller", "Omar Khan");
});

// ---------- helpers ----------

let made = 0;
/** A working Google connection, written straight to the database. */
async function connected(user: TestUser, scopes = [CALENDAR_SCOPE, MEET_SCOPE]) {
  made += 1; // a fresh token each time, so no access token is cached from another test
  await db.insert(calendarConnections).values({
    userId: user.id,
    googleEmail: "person@example.test",
    refreshToken: await seal(`refresh-m${made}`),
    calendarId: null,
    scopes,
  });
}
const connection = async (user: TestUser) =>
  (await db.select().from(calendarConnections).where(eq(calendarConnections.userId, user.id)))[0];
/** What a visit to Google could change about a connection. */
const access = async (user: TestUser) => {
  const c = await connection(user);
  return c && { token: c.refreshToken, scopes: c.scopes, email: c.googleEmail, status: c.status };
};

/** Goes to Google's screen and comes back, as the pop-up does. Returns where it ended. */
async function allow(user: TestUser, query = "meet=1&popup=1") {
  const first = !(await connection(user));
  const start = await client(user).get(`/api/calendar/connect?${query}`);
  expect(start.status).toBe(302);
  const to = new URL(start.headers.get("location")!);
  const stateCookie = start.headers.get("set-cookie")!.split(";")[0]!;
  const back = await client({ ...user, cookie: `${user.cookie}; ${stateCookie}` }).get(
    `/api/calendar/callback?code=abc&state=${to.searchParams.get("state")}`,
  );
  expect(back.status).toBe(302);
  if (first) await syncUser(user.id); // a first connect starts one in the background; wait for it
  return { asked: to, landed: back.headers.get("location")! };
}

const schedule = (by: TestUser, over: Record<string, unknown> = {}) =>
  client(by).post("/api/meetings", {
    title: "Weekly review",
    people: [asha.id, ravi.id],
    date: "2026-12-30",
    time: "15:00",
    duration: 45,
    ...over,
  });
const notes = (user: TestUser) =>
  db.select().from(notifications).where(eq(notifications.userId, user.id)).orderBy(notifications.id);
const kinds = async (user: TestUser) => (await notes(user)).map((n) => n.kind);
const events = (calendarId = "cal-1") =>
  [...(google.calendars.get(calendarId)?.values() ?? [])].filter((e) => e.status !== "cancelled");

// ---------- the permission ----------

describe("allowing meetings", () => {
  test("the pop-up asks a connected person only for the extra permission and keeps their calendar", async () => {
    await connected(boss, [CALENDAR_SCOPE]);
    await db
      .update(calendarConnections)
      .set({ calendarId: "cal-kept" })
      .where(eq(calendarConnections.userId, boss.id));
    await db
      .insert(calendarEvents)
      .values({ userId: boss.id, kind: "task", itemId: 1, googleEventId: "e1", contentHash: "h" });
    expect((await client(boss).json("GET", "/api/calendar")).canMeet).toBe(false);

    const { asked, landed } = await allow(boss);
    expect(asked.searchParams.get("scope")).toBe(`openid email ${CALENDAR_SCOPE} ${MEET_SCOPE}`);
    expect(asked.searchParams.get("include_granted_scopes")).toBe("true");
    expect(asked.searchParams.get("login_hint")).toBe("person@example.test");
    expect(landed).toBe("/google-done?calendar=connected");

    const conn = await connection(boss);
    expect(conn!.calendarId).toBe("cal-kept");
    expect(conn!.scopes).toEqual([CALENDAR_SCOPE, MEET_SCOPE]);
    expect(await unseal(conn!.refreshToken)).toMatch(/^refresh-\d+$/);
    expect(await db.select().from(calendarEvents)).toHaveLength(1);
    expect(google.revoked).toEqual([]);
    expect((await client(boss).json("GET", "/api/calendar")).canMeet).toBe(true);
  });

  test("leaving the Meet box unticked changes nothing and revokes nothing", async () => {
    await connected(boss, [CALENDAR_SCOPE]);
    const before = await access(boss);
    google.grant = [CALENDAR_SCOPE];
    const { landed } = await allow(boss);
    expect(decodeURIComponent(landed)).toContain("Tick the Google Meet permission");
    expect(await access(boss)).toEqual(before!);
    expect(google.revoked).toEqual([]);
  });

  test("another Google account does not replace the connected one", async () => {
    await connected(boss, [CALENDAR_SCOPE]);
    const before = await access(boss);
    google.account = "someone-else@example.test";
    const { landed } = await allow(boss);
    expect(decodeURIComponent(landed)).toContain("Choose person@example.test");
    expect(await access(boss)).toEqual(before!);
    expect(google.revoked).toEqual([]);
  });

  test("someone never connected gets the calendar and meetings in one go", async () => {
    const { landed } = await allow(asha);
    expect(landed).toBe("/google-done?calendar=connected");
    expect((await connection(asha))!.scopes).toEqual([CALENDAR_SCOPE, MEET_SCOPE]);
    expect((await client(asha).json("GET", "/api/calendar")).canMeet).toBe(true);
  });

  test("never connected and only the calendar ticked: connected, and told what is missing", async () => {
    google.grant = [CALENDAR_SCOPE];
    const { landed } = await allow(asha);
    expect(decodeURIComponent(landed)).toContain("Tick the Google Meet permission as well");
    expect((await connection(asha))!.scopes).toEqual([CALENDAR_SCOPE]);
  });

  test("a blocked pop-up goes back to the page it came from, and only to a path on this site", async () => {
    const { landed } = await allow(boss, `meet=1&next=${encodeURIComponent("/reminders?day=2026-12-30")}`);
    expect(landed).toBe("/reminders?day=2026-12-30&calendar=connected");
    const { landed: elsewhere } = await allow(boss, `meet=1&next=${encodeURIComponent("//evil.example")}`);
    expect(elsewhere).toBe(`/profile/${boss.id}?calendar=connected`);
  });

  test("the profile's plain connect still asks for the calendar only", async () => {
    google.grant = [CALENDAR_SCOPE]; // Google gives what was asked for
    const { asked, landed } = await allow(boss, "");
    expect(asked.searchParams.get("scope")).toBe(`openid email ${CALENDAR_SCOPE}`);
    expect(landed).toBe(`/profile/${boss.id}?calendar=connected`);
    expect((await connection(boss))!.scopes).toEqual([CALENDAR_SCOPE]);
  });
});

// ---------- starting and scheduling ----------

describe("starting a meeting", () => {
  test("without the permission nothing is saved and the screen is told what to ask Google for", async () => {
    const never = await schedule(boss);
    expect(never.status).toBe(409);
    expect((await never.json()).error).toMatchObject({ google: "connect" });

    await connected(boss, [CALENDAR_SCOPE]);
    const calendarOnly = await schedule(boss);
    expect(calendarOnly.status).toBe(409);
    expect((await calendarOnly.json()).error).toMatchObject({ google: "meet" });
    expect(await db.select().from(meetings)).toHaveLength(0);
    expect(google.spaces).toBe(0);
  });

  test("start now: a link, everyone invited is told, and nobody gets a five-minute notice", async () => {
    await connected(boss);
    const res = await client(boss).json("POST", "/api/meetings", { now: true, people: [asha.id, ravi.id] });
    expect(res.meeting).toMatchObject({
      title: "Meeting",
      meetUrl: "https://meet.google.com/abc-defg-001",
      instant: true,
      mine: true,
      status: "live",
      date: "2026-12-30",
      time: "10:00",
      endTime: "10:30",
    });
    expect(res.meeting.people.map((p: { name: string }) => p.name)).toEqual([
      "Asha Rao",
      "Meera Nair",
      "Ravi Kumar",
    ]);
    expect(await kinds(asha)).toEqual(["meeting_started"]);
    expect((await notes(asha))[0]).toMatchObject({ title: "Meera Nair started a meeting", body: "Meeting" });
    expect(await kinds(boss)).toEqual([]);
    expect(await sendMeetingReminders(at(0))).toBe(0);
    const log = await db.select().from(activityLogs).where(eq(activityLogs.entityType, "meeting"));
    expect(log.map((l) => l.action)).toEqual(["Started a meeting"]);
  });

  test("scheduled: the invitation says when, and the meeting is on each person's list", async () => {
    await connected(boss);
    const res = await (await schedule(boss)).json();
    expect(res.meeting).toMatchObject({
      status: "upcoming",
      time: "15:00",
      endTime: "15:45",
      instant: false,
    });
    expect((await notes(asha))[0]).toMatchObject({
      kind: "meeting_invite",
      title: "Meera Nair invited you to a meeting",
      body: "Weekly review · 30 Dec 2026, 15:00 IST",
      meetingId: res.meeting.id,
    });
    for (const who of [boss, asha, ravi]) {
      const list = await client(who).json("GET", "/api/meetings?month=2026-12");
      expect(list.items.map((m: { title: string }) => m.title)).toEqual(["Weekly review"]);
      expect(list.items[0].mine).toBe(who.id === boss.id);
    }
    expect((await client(boss).json("GET", "/api/meetings?month=2027-01")).items).toEqual([]);
  });

  test("what was typed is checked before Google is asked", async () => {
    await connected(boss);
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ time: "09:00" }, "already passed"],
      [{ date: "2026-02-31" }, "Choose a date and a time"],
      [{ date: "2028-06-01" }, "within a year"],
      [{ duration: 2 }, "from 5 minutes to 8 hours"],
      [{ duration: 600 }, "from 5 minutes to 8 hours"],
      [{ title: "x".repeat(201) }, "under 200"],
      [{ people: [asha.id, 99999] }, "no longer works here"],
    ];
    for (const [over, message] of cases) {
      const res = await schedule(boss, over);
      expect(res.status).toBe(400);
      expect((await res.json()).error.message).toContain(message);
    }
    await db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, ravi.id));
    expect((await schedule(boss)).status).toBe(400);
    expect(google.spaces).toBe(0);
    expect(await db.select().from(meetings)).toHaveLength(0);
  });

  test("Google's answers: a permission taken back asks again, anything else says so plainly", async () => {
    await connected(boss);
    google.meet = "scope";
    const taken = await schedule(boss);
    expect(taken.status).toBe(409);
    expect((await taken.json()).error.google).toBe("meet");
    expect((await connection(boss))!.scopes).toEqual([CALENDAR_SCOPE]);

    await db
      .update(calendarConnections)
      .set({ scopes: [CALENDAR_SCOPE, MEET_SCOPE] })
      .where(eq(calendarConnections.userId, boss.id));
    google.meet = "disabled";
    const off = await schedule(boss);
    expect(off.status).toBe(400);
    expect((await off.json()).error.message).toContain("not switched on");
    expect((await connection(boss))!.scopes).toEqual([CALENDAR_SCOPE, MEET_SCOPE]);

    google.meet = "down";
    expect((await (await schedule(boss)).json()).error.message).toContain("Try again in a moment");

    google.meet = "expired";
    expect((await schedule(boss)).status).toBe(200);
    expect(await db.select().from(meetings)).toHaveLength(1);
  });
});

// ---------- who may see and change ----------

describe("a meeting belongs to its people", () => {
  test("nobody outside it can read, join, change or cancel it; an invited person can read and join", async () => {
    await connected(boss);
    const { meeting } = await (await schedule(boss)).json();
    for (const [method, path] of [
      ["get", `/api/meetings/${meeting.id}`],
      ["get", `/api/meetings/${meeting.id}/join`],
      ["patch", `/api/meetings/${meeting.id}`],
      ["post", `/api/meetings/${meeting.id}/cancel`],
    ] as const)
      expect((await client(outsider)[method](path)).status).toBe(404);
    expect((await client(outsider).json("GET", "/api/meetings?month=2026-12")).items).toEqual([]);

    expect((await client(asha).json("GET", `/api/meetings/${meeting.id}`)).meeting.mine).toBe(false);
    const join = await client(asha).get(`/api/meetings/${meeting.id}/join`);
    expect(join.status).toBe(302);
    expect(join.headers.get("location")).toBe(meeting.meetUrl);
    expect((await client(asha).patch(`/api/meetings/${meeting.id}`, { title: "Mine now" })).status).toBe(403);
    expect((await client(asha).post(`/api/meetings/${meeting.id}/cancel`)).status).toBe(403);
  });

  test("opening or joining a meeting reads its notices", async () => {
    await connected(boss);
    const { meeting } = await (await schedule(boss)).json();
    expect((await notes(asha))[0]!.readAt).toBeNull();
    await client(asha).get(`/api/meetings/${meeting.id}/join`);
    expect((await notes(asha))[0]!.readAt).not.toBeNull();
    await client(ravi).json("GET", `/api/meetings/${meeting.id}`);
    expect((await notes(ravi))[0]!.readAt).not.toBeNull();
  });

  test("moving it tells the people who stay, invites the new and tells the removed", async () => {
    await connected(boss);
    const { meeting } = await (await schedule(boss)).json();
    const res = await client(boss).json("PATCH", `/api/meetings/${meeting.id}`, {
      title: "Weekly review",
      date: "2026-12-31",
      time: "11:30",
      people: [asha.id, outsider.id],
    });
    expect(res.meeting).toMatchObject({ date: "2026-12-31", time: "11:30", meetUrl: meeting.meetUrl });
    expect(res.day).toBe("2026-12-31");
    expect(await kinds(asha)).toEqual(["meeting_invite", "meeting_changed"]);
    expect((await notes(asha))[1]).toMatchObject({
      title: "Meera Nair moved a meeting",
      body: "Weekly review · now 31 Dec 2026, 11:30 IST",
    });
    expect(await kinds(outsider)).toEqual(["meeting_invite"]);
    const gone = (await notes(ravi))[1]!;
    expect(gone).toMatchObject({
      kind: "meeting_changed",
      title: "Meera Nair took you off a meeting",
      meetingId: null,
    });
    expect((await client(ravi).get(`/api/meetings/${meeting.id}`)).status).toBe(404);
    expect(google.spaces).toBe(1); // the link is never made again
  });

  test("renaming it tells nobody, and an old meeting can still be renamed", async () => {
    await connected(boss);
    const { meeting } = await (await schedule(boss)).json();
    clock.now = () => at(60 * 24 * 3);
    const res = await client(boss).json("PATCH", `/api/meetings/${meeting.id}`, {
      title: "Weekly review (notes attached)",
      date: "2026-12-30",
      time: "15:00",
    });
    expect(res.meeting).toMatchObject({ title: "Weekly review (notes attached)", status: "ended" });
    expect(await kinds(asha)).toEqual(["meeting_invite"]);
    expect(
      (await client(boss).patch(`/api/meetings/${meeting.id}`, { date: "2026-12-30", time: "16:00" })).status,
    ).toBe(400);
  });

  test("cancelling tells the others, takes it off every list and refuses a join", async () => {
    await connected(boss);
    const { meeting } = await (await schedule(boss)).json();
    await client(boss).json("POST", `/api/meetings/${meeting.id}/cancel`);
    await client(boss).json("POST", `/api/meetings/${meeting.id}/cancel`); // again: nothing more happens
    expect(await kinds(asha)).toEqual(["meeting_invite", "meeting_changed"]);
    expect((await notes(asha))[1]!.title).toBe("Meera Nair cancelled a meeting");
    expect((await client(asha).json("GET", "/api/meetings?month=2026-12")).items).toEqual([]);
    expect((await client(asha).json("GET", `/api/meetings/${meeting.id}`)).meeting.status).toBe("cancelled");
    expect((await client(asha).get(`/api/meetings/${meeting.id}/join`)).status).toBe(400);
    expect((await client(boss).patch(`/api/meetings/${meeting.id}`, { title: "Back" })).status).toBe(400);
    expect(await sendMeetingReminders(at(296))).toBe(0);
  });
});

// ---------- five minutes before ----------

describe("five minutes before", () => {
  test("everyone in it is told once, the maker included, and not earlier", async () => {
    await connected(boss);
    await schedule(boss); // 15:00, five hours from now
    expect(await sendMeetingReminders(at(294))).toBe(0); // 14:54
    expect(await sendMeetingReminders(at(295.5))).toBe(3); // 14:55:30
    expect(await sendMeetingReminders(at(296.5))).toBe(0);
    for (const who of [boss, asha, ravi]) {
      const last = (await notes(who)).at(-1)!;
      expect(last).toMatchObject({
        kind: "meeting_soon",
        title: "Meeting in 5 minutes",
        body: "Weekly review · 15:00 IST",
      });
    }
    expect(await kinds(asha)).toEqual(["meeting_invite", "meeting_soon"]);
  });

  test("a meeting that is moved is announced again for its new time", async () => {
    await connected(boss);
    const { meeting } = await (await schedule(boss)).json();
    await sendMeetingReminders(at(296));
    clock.now = () => at(297);
    await client(boss).json("PATCH", `/api/meetings/${meeting.id}`, { date: "2026-12-30", time: "17:00" });
    expect(await sendMeetingReminders(at(300))).toBe(0);
    expect(await sendMeetingReminders(at(416))).toBe(3);
  });

  test("planned for a few minutes from now: the invitation is the notice", async () => {
    await connected(boss);
    await schedule(boss, { time: "10:03" });
    expect(await kinds(asha)).toEqual(["meeting_invite"]);
    expect(await sendMeetingReminders(at(1))).toBe(0);
  });

  test("someone who left, or a meeting long started, gets nothing", async () => {
    await connected(boss);
    await schedule(boss);
    await db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, ravi.id));
    expect(await sendMeetingReminders(at(296))).toBe(2);
    await db.update(meetingPeople).set({ remindedAt: null });
    expect(await sendMeetingReminders(at(330))).toBe(0); // half an hour in
  });
});

// ---------- emails, calendar, chat ----------

describe("emails", () => {
  const outbox = () => db.select().from(emailOutbox).orderBy(emailOutbox.id);
  test("each notice is an email while emails are on, with Join going to Google Meet", async () => {
    await db.insert(emailSettings).values({ enabled: true });
    await connected(boss);
    const { meeting } = await (await schedule(boss)).json();
    await sendMeetingReminders(at(296));
    const sent = await outbox();
    expect(sent.map((e) => e.kind).sort()).toEqual([
      "meeting_invite",
      "meeting_invite",
      "meeting_soon",
      "meeting_soon",
      "meeting_soon",
    ]);
    const invite = sent.find((e) => e.kind === "meeting_invite" && e.userId === asha.id)!;
    expect(invite.values).toMatchObject({
      item: "Weekly review",
      when: "30 Dec 2026, 15:00 IST",
      meet_link: meeting.meetUrl,
      actor_name: "Meera Nair",
    });
    expect(invite.values.link).toEndWith(`/reminders?day=2026-12-30&meeting=${meeting.id}`);
    expect(sent.find((e) => e.kind === "meeting_soon")!.values.link).toBe(meeting.meetUrl);
  });

  test("a manager can switch one of them off, and nothing is sent while emails are off", async () => {
    await connected(boss);
    await schedule(boss);
    expect(await outbox()).toHaveLength(0);
    await db.insert(emailSettings).values({ enabled: true });
    await db.insert(emailTemplates).values({ kind: "meeting_invite", enabled: false });
    await schedule(boss, { title: "Second" });
    expect(await outbox()).toHaveLength(0);
  });
});

describe("Google Calendar", () => {
  test("the meeting is in the calendar of each connected person, and leaves it when cancelled", async () => {
    await connected(boss);
    await connected(asha, [CALENDAR_SCOPE]);
    const { meeting } = await (await schedule(boss, { notes: "Bring the numbers" })).json();
    await syncUser(boss.id);
    await syncUser(asha.id);
    const [mine] = events("cal-1");
    expect(mine).toMatchObject({
      summary: "Weekly review",
      location: meeting.meetUrl,
      start: { dateTime: "2026-12-30T15:00:00", timeZone: "Asia/Kolkata" },
      end: { dateTime: "2026-12-30T15:45:00", timeZone: "Asia/Kolkata" },
      reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 5 }] },
    });
    expect(String(mine!.description)).toContain(`Join with Google Meet: ${meeting.meetUrl}`);
    expect(String(mine!.description)).toContain("Bring the numbers");
    expect(String(mine!.description)).not.toContain("Set up by");
    expect(String(events("cal-2")[0]!.description)).toContain("Set up by Meera Nair");

    await client(boss).json("POST", `/api/meetings/${meeting.id}/cancel`);
    await syncUser(boss.id);
    await syncUser(asha.id);
    expect(events("cal-1")).toEqual([]);
    expect(events("cal-2")).toEqual([]);
  });
});

describe("from a conversation", () => {
  test("one person: the meeting is with them and the link is posted there, once", async () => {
    await connected(boss);
    const res = await client(boss).json("POST", "/api/meetings", {
      now: true,
      chat: { kind: "user", id: asha.id },
    });
    expect(res.meeting.title).toBe("Meeting with Asha Rao");
    expect(res.meeting.people.map((p: { id: number }) => p.id).sort()).toEqual([boss.id, asha.id].sort());
    const posted = await db.select().from(chatMessages);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ senderId: boss.id, recipientId: asha.id, groupId: null });
    expect(posted[0]!.body).toBe(`I started a meeting: Meeting with Asha Rao\nJoin: ${res.meeting.meetUrl}`);
    expect(await kinds(asha)).toEqual(["meeting_started"]);
  });

  test("a group: its members who still work here, and only a member can start it", async () => {
    await connected(boss);
    await connected(outsider);
    const [group] = await db
      .insert(chatGroups)
      .values({ name: "Sales team", createdBy: boss.id })
      .returning();
    await db
      .insert(chatGroupMembers)
      .values(
        [boss, asha, ravi].map((u) => ({ groupId: group!.id, userId: u.id, isAdmin: u.id === boss.id })),
      );
    await db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, ravi.id));

    const stranger = await client(outsider).post("/api/meetings", {
      now: true,
      chat: { kind: "group", id: group!.id },
    });
    expect(stranger.status).toBe(404);

    const res = await client(boss).json("POST", "/api/meetings", {
      chat: { kind: "group", id: group!.id },
      date: "2026-12-31",
      time: "09:30",
    });
    expect(res.meeting.title).toBe("Sales team");
    expect(res.meeting.people.map((p: { name: string }) => p.name)).toEqual(["Asha Rao", "Meera Nair"]);
    const [posted] = await db
      .select()
      .from(chatMessages)
      .where(and(eq(chatMessages.groupId, group!.id), eq(chatMessages.senderId, boss.id)));
    expect(posted!.body).toBe(
      `I scheduled a meeting: Sales team\n31 Dec 2026, 09:30 IST\nJoin: ${res.meeting.meetUrl}`,
    );
  });
});
