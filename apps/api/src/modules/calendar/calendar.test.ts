import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { addDays, istToDate, todayIst } from "@crm/shared/time";
import { eq } from "drizzle-orm";
import { db } from "../../db/client";
import {
  calendarConnections,
  calendarEvents,
  leads,
  personalReminders,
  workTaskAssignees,
  workTasks,
} from "../../db/schema";
import { env } from "../../env";
import { client, makeUser, resetDb, type TestUser } from "../../test/helpers";
import { eventId } from "./events";
import { CALENDAR_SCOPE, http } from "./google";
import { seal, unseal } from "./secrets";
import { autoSync, syncAll, syncUser } from "./sync";

// ---------- a fake Google ----------

type FakeEvent = Record<string, unknown> & { status: string };
const google = {
  calendars: new Map<string, Map<string, FakeEvent>>(),
  calls: [] as string[],
  refuseRefresh: false,
  grantScope: true,
  tokens: 0,
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function fakeFetch(url: string, init?: RequestInit): Promise<Response> {
  const method = init?.method ?? "GET";
  const u = new URL(url);
  google.calls.push(`${method} ${u.pathname}`);
  if (u.hostname === "oauth2.googleapis.com" && u.pathname === "/token") {
    const form = new URLSearchParams(String(init?.body));
    if (form.get("grant_type") === "authorization_code") {
      google.tokens += 1;
      const idToken = `x.${Buffer.from(JSON.stringify({ email: "Person@Example.test" })).toString("base64url")}.y`;
      return json({
        refresh_token: `refresh-${google.tokens}`,
        id_token: idToken,
        scope: `openid email${google.grantScope ? ` ${CALENDAR_SCOPE}` : ""}`,
      });
    }
    if (google.refuseRefresh) return json({ error: "invalid_grant" }, 400);
    return json({ access_token: `access-${form.get("refresh_token")}`, expires_in: 3600 });
  }
  if (u.pathname === "/revoke") return new Response(null, { status: 200 });

  const path = u.pathname.replace("/calendar/v3", "").split("/").map(decodeURIComponent);
  // ["", "calendars"] | ["", "calendars", id] | ["", "calendars", id, "events"] | [..., "events", eventId]
  const body = init?.body ? (JSON.parse(String(init.body)) as FakeEvent) : null;
  if (path.length === 2 && method === "POST") {
    const id = `cal-${google.calendars.size + 1}`;
    google.calendars.set(id, new Map());
    return json({ id, ...body });
  }
  const cal = google.calendars.get(path[2] ?? "");
  if (!cal) return json({ error: { status: "NOT_FOUND", message: "Not Found" } }, 404);
  if (path.length === 3 && method === "GET") return json({ id: path[2] });
  if (path.length === 3 && method === "DELETE") {
    google.calendars.delete(path[2]!);
    return new Response(null, { status: 204 });
  }
  if (path.length === 4 && method === "POST") {
    if (cal.has(String(body!.id))) return json({ error: { status: "ALREADY_EXISTS" } }, 409);
    cal.set(String(body!.id), body!);
    return json(body);
  }
  const event = cal.get(path[4] ?? "");
  if (method === "PUT") {
    cal.set(path[4]!, body!);
    return json(body);
  }
  if (!event) return json({ error: { status: "NOT_FOUND" } }, 404);
  if (method === "GET") return json(event);
  if (method === "DELETE") {
    event.status = "cancelled"; // Google keeps deleted events as cancelled
    return new Response(null, { status: 204 });
  }
  return json({ error: { message: "unexpected" } }, 500);
}

const realFetch = http.fetch;
const realEnv = { id: env.GOOGLE_CLIENT_ID, secret: env.GOOGLE_CLIENT_SECRET };
beforeAll(() => {
  http.fetch = fakeFetch;
  env.GOOGLE_CLIENT_ID = "test-client";
  env.GOOGLE_CLIENT_SECRET = "test-secret";
});
afterAll(() => {
  http.fetch = realFetch;
  env.GOOGLE_CLIENT_ID = realEnv.id;
  env.GOOGLE_CLIENT_SECRET = realEnv.secret;
});
beforeEach(async () => {
  await resetDb();
  google.calendars.clear();
  google.calls = [];
  google.refuseRefresh = false;
  google.grantScope = true;
});

// ---------- helpers ----------

async function connect(user: TestUser) {
  const start = await client(user).get("/api/calendar/connect");
  expect(start.status).toBe(302);
  const to = new URL(start.headers.get("location")!);
  expect(to.hostname).toBe("accounts.google.com");
  expect(to.searchParams.get("scope")).toContain(CALENDAR_SCOPE);
  expect(to.searchParams.get("access_type")).toBe("offline");
  const stateCookie = start.headers.get("set-cookie")!.split(";")[0]!;
  const back = await client({ ...user, cookie: `${user.cookie}; ${stateCookie}` }).get(
    `/api/calendar/callback?code=abc&state=${to.searchParams.get("state")}`,
  );
  expect(back.status).toBe(302);
  return back.headers.get("location")!;
}

let connections = 0;
async function connectedUser() {
  const user = await makeUser("manager");
  connections += 1; // a fresh token each time, so no access token is cached from another test
  await db
    .insert(calendarConnections)
    .values({ userId: user.id, refreshToken: await seal(`refresh-c${connections}`) });
  return user;
}

async function addTask(userId: number, fields: Partial<typeof workTasks.$inferInsert> = {}) {
  const [t] = await db
    .insert(workTasks)
    .values({ title: "Send proposal", dueDate: addDays(todayIst(), 2), ...fields })
    .returning();
  await db.insert(workTaskAssignees).values({ taskId: t!.id, userId });
  return t!;
}

function events(calendarId = "cal-1") {
  return [...(google.calendars.get(calendarId)?.values() ?? [])].filter((e) => e.status !== "cancelled");
}

// ---------- tests ----------

describe("connecting", () => {
  test("connect saves an encrypted token, creates the calendar and sends events", async () => {
    const user = await makeUser("manager");
    await addTask(user.id);
    const location = await connect(user);
    expect(location).toBe(`/profile/${user.id}?calendar=connected`);
    await syncUser(user.id); // the callback starts one in the background; run one to wait for it

    const [conn] = await db.select().from(calendarConnections).where(eq(calendarConnections.userId, user.id));
    expect(conn!.refreshToken).not.toContain("refresh-");
    expect(await unseal(conn!.refreshToken)).toMatch(/^refresh-\d+$/);
    expect(conn!.googleEmail).toBe("person@example.test");
    expect(conn!.calendarId).toBe("cal-1");
    expect(events().map((e) => e.summary)).toEqual(["Send proposal"]);

    const status = await client(user).json("GET", "/api/calendar");
    expect(status.connection).toMatchObject({
      status: "active",
      googleEmail: "person@example.test",
      events: 1,
    });
  });

  test("a forged state or another person's state is refused", async () => {
    const user = await makeUser("manager");
    const back = await client(user).get("/api/calendar/callback?code=abc&state=nope");
    expect(back.headers.get("location")).toContain("calendarError=");
    expect(await db.select().from(calendarConnections)).toHaveLength(0);
  });

  test("unticking the calendar permission does not connect", async () => {
    google.grantScope = false;
    const user = await makeUser("telecaller");
    expect(await connect(user)).toContain("calendarError=");
    expect(await db.select().from(calendarConnections)).toHaveLength(0);
  });

  test("not set up on the server: connect explains", async () => {
    env.GOOGLE_CLIENT_ID = "";
    try {
      const user = await makeUser("manager");
      const res = await client(user).get("/api/calendar/connect");
      expect(res.headers.get("location")).toContain("calendarError=");
      expect((await client(user).json("GET", "/api/calendar")).available).toBe(false);
    } finally {
      env.GOOGLE_CLIENT_ID = "test-client";
    }
  });
});

describe("syncing", () => {
  test("tasks, reminders and lead follow-ups; an unchanged run calls Google for nothing", async () => {
    const user = await connectedUser();
    const other = await makeUser("telecaller");
    await addTask(user.id, { title: "Mine" });
    await addTask(other.id, { title: "Not mine" });
    await addTask(user.id, { title: "No date", dueDate: null });
    await addTask(user.id, { title: "Long ago", dueDate: addDays(todayIst(), -90) });
    await db.insert(personalReminders).values({
      userId: user.id,
      title: "Pay GST",
      remindAt: istToDate(addDays(todayIst(), 1), "09:00"),
      repeatUnit: "month",
    });
    await db.insert(leads).values([
      { name: "Ravi", phone: "1", ownerId: user.id, followUpDate: addDays(todayIst(), 3) },
      {
        name: "Won already",
        phone: "2",
        ownerId: user.id,
        followUpDate: addDays(todayIst(), 3),
        stage: "Won",
      },
    ]);

    const first = await syncUser(user.id);
    expect(first).toMatchObject({ status: "active", created: 3, updated: 0, removed: 0 });
    expect(
      events()
        .map((e) => e.summary)
        .sort(),
    ).toEqual(["Follow up: Ravi", "Mine", "Pay GST"]);
    const gst = events().find((e) => e.summary === "Pay GST")!;
    expect(gst.recurrence).toEqual([expect.stringContaining("FREQ=MONTHLY")]);

    google.calls = [];
    expect(await syncUser(user.id)).toMatchObject({ created: 0, updated: 0, removed: 0 });
    expect(google.calls.filter((c) => c.includes("/calendar/v3"))).toEqual([]);
  });

  test("a task you created with nobody assigned is yours; assigning someone moves it to them", async () => {
    const user = await connectedUser();
    const other = await makeUser("telecaller");
    const [task] = await db
      .insert(workTasks)
      .values({ title: "My own task", dueDate: addDays(todayIst(), 1), createdBy: user.id })
      .returning();
    await db
      .insert(workTasks)
      .values({ title: "Someone else's", dueDate: addDays(todayIst(), 1), createdBy: other.id });
    expect(await syncUser(user.id)).toMatchObject({ created: 1 });
    expect(events().map((e) => e.summary)).toEqual(["My own task"]);

    await db.insert(workTaskAssignees).values({ taskId: task!.id, userId: other.id });
    expect(await syncUser(user.id)).toMatchObject({ removed: 1 });
    expect(events()).toHaveLength(0);
  });

  test("edits update the event; unassigning, deleting and closing remove it", async () => {
    const user = await connectedUser();
    const task = await addTask(user.id);
    const gone = await addTask(user.id, { title: "Will be deleted" });
    const [lead] = await db
      .insert(leads)
      .values({ name: "Ravi", phone: "1", ownerId: user.id, followUpDate: addDays(todayIst(), 3) })
      .returning();
    await syncUser(user.id);
    expect(events()).toHaveLength(3);

    await db
      .update(workTasks)
      .set({ title: "Send revised proposal", status: "Complete", closedAs: "won" })
      .where(eq(workTasks.id, task.id));
    await db.delete(workTasks).where(eq(workTasks.id, gone.id));
    await db.update(leads).set({ stage: "Lost" }).where(eq(leads.id, lead!.id));
    expect(await syncUser(user.id)).toMatchObject({ updated: 1, removed: 2 });
    expect(events().map((e) => e.summary)).toEqual(["✓ Send revised proposal"]);

    await db.delete(workTaskAssignees).where(eq(workTaskAssignees.taskId, task.id));
    expect(await syncUser(user.id)).toMatchObject({ removed: 1 });
    expect(events()).toHaveLength(0);
    expect(await db.select().from(calendarEvents)).toHaveLength(0);
  });

  test("an event deleted in Google stays deleted and the task is kept", async () => {
    const user = await connectedUser();
    const task = await addTask(user.id);
    await syncUser(user.id);
    google.calendars.get("cal-1")!.get(eventId("task", task.id, user.id))!.status = "cancelled";

    await db.update(workTasks).set({ title: "Renamed" }).where(eq(workTasks.id, task.id));
    await syncUser(user.id);
    expect(events()).toHaveLength(0);
    const [row] = await db.select().from(calendarEvents);
    expect(row!.detached).toBe(true);
    expect(await db.select().from(workTasks)).toHaveLength(1);

    await db.update(workTasks).set({ title: "Renamed again" }).where(eq(workTasks.id, task.id));
    await syncUser(user.id);
    expect(events()).toHaveLength(0);
  });

  test("an old item drops out of tracking without being removed from Google", async () => {
    const user = await connectedUser();
    const task = await addTask(user.id);
    await syncUser(user.id);
    await db
      .update(workTasks)
      .set({ dueDate: addDays(todayIst(), -60) })
      .where(eq(workTasks.id, task.id));
    expect(await syncUser(user.id)).toMatchObject({ removed: 0 });
    expect(events()).toHaveLength(1);
    expect(await db.select().from(calendarEvents)).toHaveLength(0);
  });

  test("Google access withdrawn: waits for the person to reconnect", async () => {
    const user = await connectedUser();
    await addTask(user.id);
    google.refuseRefresh = true;
    expect((await syncUser(user.id))!.status).toBe("reconnect");
    google.calls = [];
    await syncAll();
    expect(google.calls).toEqual([]);
  });

  test("calendar deleted in Google: stops and asks to reconnect, without recreating it", async () => {
    const user = await connectedUser();
    const task = await addTask(user.id);
    await syncUser(user.id);
    google.calendars.delete("cal-1");
    await db.update(workTasks).set({ title: "Changed" }).where(eq(workTasks.id, task.id));
    expect((await syncUser(user.id))!.status).toBe("removed");
    expect(google.calendars.size).toBe(0);
  });

  test("an insert that reached Google but was not saved here is updated, not duplicated", async () => {
    const user = await connectedUser();
    const task = await addTask(user.id);
    await syncUser(user.id);
    await db.delete(calendarEvents);
    await db.update(workTasks).set({ title: "After a crash" }).where(eq(workTasks.id, task.id));
    await syncUser(user.id);
    expect(events().map((e) => e.summary)).toEqual(["After a crash"]);
  });
});

test("disconnect removes the calendar from Google, revokes access and forgets the events", async () => {
  const user = await makeUser("manager");
  await addTask(user.id);
  await connect(user);
  await syncUser(user.id);
  const res = await client(user).json("DELETE", "/api/calendar?removeCalendar=1");
  expect(res.message).toContain("removed");
  expect(google.calendars.size).toBe(0);
  expect(google.calls).toContain("POST /revoke");
  expect(await db.select().from(calendarConnections)).toHaveLength(0);
  expect(await db.select().from(calendarEvents)).toHaveLength(0);
});

describe("syncing straight after a change", () => {
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 100 && !check(); i += 1) await Bun.sleep(20);
  };
  beforeEach(() => {
    autoSync.enabled = true;
    autoSync.delayMs = 10;
  });
  afterAll(() => {
    autoSync.enabled = false;
  });

  test("creating and editing a task through the API reaches Google without waiting for the job", async () => {
    const user = await connectedUser();
    const { task } = await client(user).json("POST", "/api/tasks", {
      title: "Quote for Kumar Textiles",
      dueDate: addDays(todayIst(), 1),
    });
    await until(() => events().length === 1);
    expect(events().map((e) => e.summary)).toEqual(["Quote for Kumar Textiles"]);

    await client(user).json("PATCH", `/api/tasks/${task.id}`, { title: "Revised quote" });
    await until(() => events()[0]?.summary === "Revised quote");
    expect(events().map((e) => e.summary)).toEqual(["Revised quote"]);
  });

  test("reading does not trigger a sync, and failed changes do not either", async () => {
    await connectedUser();
    const viewer = await makeUser("manager");
    google.calls = [];
    await client(viewer).get("/api/tasks");
    await client(viewer).post("/api/tasks", { title: "" }); // refused: no title
    await Bun.sleep(60);
    expect(google.calls).toEqual([]);
  });

  test("a sync asked for while one is running gets another pass that sees the change", async () => {
    const user = await connectedUser();
    const task = await addTask(user.id, { title: "First" });
    const first = syncUser(user.id);
    await db.update(workTasks).set({ title: "Second" }).where(eq(workTasks.id, task.id));
    const second = syncUser(user.id);
    await Promise.all([first, second]);
    expect(events().map((e) => e.summary)).toEqual(["Second"]);
  });
});
