import { beforeEach, describe, expect, test } from "bun:test";
import { addDays, todayIst } from "@crm/shared/time";
import { eq } from "drizzle-orm";
import { db } from "../../db/client";
import { personalReminders } from "../../db/schema";
import { client, makeUser, resetDb } from "../../test/helpers";
import { fromWall } from "./recurrence";
import { usersWithNewlyDue } from "./service";

beforeEach(resetDb);

type Item = {
  id: number;
  key: string;
  remindAt: string;
  status: string;
  due: boolean;
  snoozed: boolean;
  upcoming: boolean;
  completed: boolean;
  repeat: string;
};

const base = {
  title: "Call Ravi",
  time: "09:00",
  notes: "",
  repeat: "",
  unit: "week",
  every: 1,
  days: [] as number[],
  until: "",
};

async function monthItems(user: Awaited<ReturnType<typeof makeUser>>, day: string): Promise<Item[]> {
  return (await client(user).json("GET", `/api/reminders?day=${day}`)).items;
}

describe("reminders CRUD and month view", () => {
  test("create, list with upcoming repeats, edit clears snooze", async () => {
    const u = await makeUser("telecaller");
    const today = todayIst();
    const created = await client(u).json("POST", "/api/reminders", {
      ...base,
      date: addDays(today, 1),
      repeat: "daily",
    });
    expect(created.reminder.repeat).toBe("Every day");
    expect(created.day).toBe(addDays(today, 1));

    const view = await client(u).json("GET", `/api/reminders?day=${addDays(today, 1)}`);
    const own = view.items.filter((i: Item) => i.id === created.reminder.id);
    expect(own[0].upcoming).toBe(false);
    expect(own[0].status).toBe("scheduled");
    // Later days of the month are computed, flagged upcoming.
    expect(own.slice(1).every((i: Item) => i.upcoming && i.status === "upcoming")).toBe(true);
    const sorted = [...view.items].sort((a: Item, b: Item) => (a.remindAt < b.remindAt ? -1 : 1));
    expect(view.items).toEqual(sorted);

    // Bad input uses Flask's messages.
    const bad = await client(u).post("/api/reminders", { ...base, title: "", date: today });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.message).toBe("Enter a reminder and a valid date and time.");
    const until = await client(u).post("/api/reminders", {
      ...base,
      date: today,
      repeat: "daily",
      until: addDays(today, -1),
    });
    expect((await until.json()).error.message).toBe("Choose an end date on or after the reminder's date.");

    await db
      .update(personalReminders)
      .set({ snoozedUntil: new Date(Date.now() + 3_600_000) })
      .where(eq(personalReminders.id, created.reminder.id));
    const edited = await client(u).json("PATCH", `/api/reminders/${created.reminder.id}`, {
      ...base,
      title: "Call Ravi again",
      date: addDays(today, 2),
      repeat: "",
    });
    expect(edited.reminder.title).toBe("Call Ravi again");
    expect(edited.reminder.repeat).toBe("");
    const [row] = await db
      .select()
      .from(personalReminders)
      .where(eq(personalReminders.id, created.reminder.id));
    expect(row!.snoozedUntil).toBeNull();
    expect(row!.repeatUnit).toBe("");
  });

  test("month= selects the month; a bad day falls back to today", async () => {
    const u = await makeUser("manager");
    const m = await client(u).json("GET", "/api/reminders?month=2027-02");
    expect(m.first).toBe("2027-02-01");
    expect(m.last).toBe("2027-02-28");
    const bad = await client(u).json("GET", "/api/reminders?day=nonsense");
    expect(bad.day).toBe(todayIst());
  });

  test("another user's reminder is a 404", async () => {
    const owner = await makeUser("telecaller");
    const other = await makeUser("manager");
    const r = await client(owner).json("POST", "/api/reminders", { ...base, date: todayIst() });
    const id = r.reminder.id;
    expect((await client(other).get(`/api/reminders/${id}`)).status).toBe(404);
    expect((await client(other).patch(`/api/reminders/${id}`, { ...base, date: todayIst() })).status).toBe(
      404,
    );
    expect((await client(other).post(`/api/reminders/${id}/complete`)).status).toBe(404);
    expect((await client(other).post(`/api/reminders/${id}/snooze`, { until: "hour" })).status).toBe(404);
    expect((await client(other).delete(`/api/reminders/${id}`)).status).toBe(404);
    expect(await monthItems(other, todayIst())).toHaveLength(0);
    expect((await client(owner).get(`/api/reminders/${id}`)).status).toBe(200);
  });
});

describe("complete, reopen, snooze, delete", () => {
  test("completing a repeating reminder keeps a history copy and moves past now", async () => {
    const u = await makeUser("telecaller");
    const start = addDays(todayIst(), -3);
    const r = await client(u).json("POST", "/api/reminders", { ...base, date: start, repeat: "daily" });
    const done = await client(u).json("POST", `/api/reminders/${r.reminder.id}/complete`);
    expect(done.ended).toBe(false);
    const rows = await db.select().from(personalReminders).where(eq(personalReminders.userId, u.id));
    expect(rows).toHaveLength(2);
    const history = rows.find((x) => x.completed)!;
    expect(history.repeatUnit).toBe("");
    expect(history.remindAt.getTime()).toBe(fromWall(`${start}T09:00`).getTime());
    const series = rows.find((x) => !x.completed)!;
    expect(series.id).toBe(r.reminder.id);
    expect(series.remindAt.getTime()).toBeGreaterThan(Date.now());
    expect(series.remindAt.getTime() - Date.now()).toBeLessThanOrEqual(86_400_000);
  });

  test("the series is deleted when it is exhausted", async () => {
    const u = await makeUser("telecaller");
    const start = addDays(todayIst(), -3);
    const r = await client(u).json("POST", "/api/reminders", {
      ...base,
      date: start,
      repeat: "daily",
      until: addDays(todayIst(), -1),
    });
    const done = await client(u).json("POST", `/api/reminders/${r.reminder.id}/complete`);
    expect(done.ended).toBe(true);
    const rows = await db.select().from(personalReminders).where(eq(personalReminders.userId, u.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.completed).toBe(true);
    expect((await client(u).get(`/api/reminders/${r.reminder.id}`)).status).toBe(404);
  });

  test("one-off complete and reopen set the flag", async () => {
    const u = await makeUser("telecaller");
    const r = await client(u).json("POST", "/api/reminders", { ...base, date: addDays(todayIst(), -1) });
    await client(u).json("POST", `/api/reminders/${r.reminder.id}/complete`);
    let items = await monthItems(u, addDays(todayIst(), -1));
    expect(items.find((i) => i.id === r.reminder.id)!.status).toBe("completed");
    await client(u).json("POST", `/api/reminders/${r.reminder.id}/reopen`);
    items = await monthItems(u, addDays(todayIst(), -1));
    expect(items.find((i) => i.id === r.reminder.id)!.status).toBe("due");
  });

  test("snooze only a due reminder: one hour, or tomorrow 09:00", async () => {
    const u = await makeUser("telecaller");
    const due = await client(u).json("POST", "/api/reminders", { ...base, date: addDays(todayIst(), -1) });
    const later = await client(u).json("POST", "/api/reminders", { ...base, date: addDays(todayIst(), 2) });
    const refused = await client(u).post(`/api/reminders/${later.reminder.id}/snooze`, { until: "hour" });
    expect(refused.status).toBe(400);
    expect((await client(u).post(`/api/reminders/${due.reminder.id}/snooze`, { until: "week" })).status).toBe(
      400,
    );

    const hour = await client(u).json("POST", `/api/reminders/${due.reminder.id}/snooze`, { until: "hour" });
    const diff = fromWall(hour.snoozedUntil).getTime() - Date.now();
    expect(diff).toBeGreaterThan(58 * 60_000);
    expect(diff).toBeLessThanOrEqual(3_600_000);
    const items = await monthItems(u, addDays(todayIst(), -1));
    const item = items.find((i) => i.id === due.reminder.id)!;
    expect(item.snoozed).toBe(true);
    expect(item.status).toBe("snoozed");

    const tomorrow = await client(u).json("POST", `/api/reminders/${due.reminder.id}/snooze`, {
      until: "tomorrow",
    });
    expect(tomorrow.snoozedUntil).toBe(`${addDays(todayIst(), 1)}T09:00`);
    const [row] = await db.select().from(personalReminders).where(eq(personalReminders.id, due.reminder.id));
    expect(row!.remindAt.getTime()).toBe(fromWall(`${addDays(todayIst(), -1)}T09:00`).getTime()); // only the snooze changed
  });

  test("delete removes it", async () => {
    const u = await makeUser("telecaller");
    const r = await client(u).json("POST", "/api/reminders", { ...base, date: todayIst(), repeat: "weekly" });
    await client(u).json("DELETE", `/api/reminders/${r.reminder.id}`);
    expect((await client(u).get(`/api/reminders/${r.reminder.id}`)).status).toBe(404);
  });
});

describe("minute tick", () => {
  test("finds users whose reminder became due or whose snooze ended in the window", async () => {
    const a = await makeUser("telecaller");
    const b = await makeUser("telecaller");
    const at = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 120_000);
    await db.insert(personalReminders).values({ userId: a.id, title: "Due now", remindAt: at });
    await db.insert(personalReminders).values({
      userId: b.id,
      title: "Snoozed",
      remindAt: new Date(at.getTime() - 86_400_000),
      snoozedUntil: at,
    });
    const before = new Date(at.getTime() - 30_000);
    const after = new Date(at.getTime() + 30_000);
    expect((await usersWithNewlyDue([a.id, b.id], before, after)).sort()).toEqual([a.id, b.id].sort());
    expect(await usersWithNewlyDue([a.id, b.id], after, new Date(after.getTime() + 60_000))).toEqual([]);
    expect(await usersWithNewlyDue([b.id], before, after)).toEqual([b.id]);
    expect(await usersWithNewlyDue([], before, after)).toEqual([]);
  });
});
