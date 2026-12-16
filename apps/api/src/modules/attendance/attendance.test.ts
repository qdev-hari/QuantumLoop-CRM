import { beforeEach, describe, expect, test } from "bun:test";
import { addDays, todayIst } from "@crm/shared/time";
import { and, eq } from "drizzle-orm";
import { db } from "../../db/client";
import { attendanceDays, notifications, users } from "../../db/schema";
import { client, makeUser, resetDb, type TestUser } from "../../test/helpers";

beforeEach(resetDb);

const today = () => todayIst();
const yesterday = () => addDays(todayIst(), -1);

async function joinedLongAgo(user: TestUser) {
  await db.update(users).set({ joinedOn: "2020-01-01" }).where(eq(users.id, user.id));
  return user;
}
const person = async (role: "telecaller" | "manager" = "telecaller") => joinedLongAgo(await makeUser(role));

async function pastDay(userId: number, day: string, mode: "office" | "wfh", fields = {}) {
  const [row] = await db
    .insert(attendanceDays)
    .values({
      userId,
      day,
      mode,
      punchInAt: new Date(`${day}T09:30:00+05:30`),
      punchOutAt: new Date(`${day}T18:00:00+05:30`),
      ...fields,
    })
    .returning();
  return row!;
}

async function statusOn(user: TestUser, day: string, as: TestUser = user) {
  const month = await client(as).json(
    "GET",
    `/api/attendance/month?month=${day.slice(0, 7)}&userId=${user.id}`,
  );
  return month.days.find((d: { date: string }) => d.date === day);
}

describe("punching", () => {
  test("office punch in, out, and back in again keeps the first punch-in", async () => {
    const me = await person();
    const first = await client(me).json("POST", "/api/attendance/punch-in", { mode: "office" });
    expect(first).toMatchObject({ status: "present", record: { mode: "office", punchOutAt: null } });
    expect((await client(me).post("/api/attendance/punch-in", { mode: "office" })).status).toBe(400);

    const out = await client(me).json("POST", "/api/attendance/punch-out");
    expect(out.record.punchOutAt).not.toBeNull();
    expect((await client(me).post("/api/attendance/punch-out")).status).toBe(400);

    const again = await client(me).json("POST", "/api/attendance/punch-in", { mode: "office" });
    expect(again.record.punchOutAt).toBeNull();
    expect(again.record.punchInAt).toBe(first.record.punchInAt);
  });

  test("WFH tells the managers once, and the person can switch until it is decided", async () => {
    const boss = await person("manager");
    const me = await person();
    await client(me).json("POST", "/api/attendance/punch-in", { mode: "wfh" });
    await client(me).json("POST", "/api/attendance/mode", { mode: "office" });
    const back = await client(me).json("POST", "/api/attendance/mode", { mode: "wfh" });
    expect(back.status).toBe("wfh_pending");
    const sent = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, boss.id), eq(notifications.kind, "attendance_wfh")));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.title).toContain(me.name);

    const [{ id }] = (await client(boss).json("GET", "/api/attendance/approvals")).items;
    await client(boss).json("POST", "/api/attendance/approvals", { ids: [id], decision: "approved" });
    expect((await client(me).json("GET", "/api/attendance/today")).status).toBe("wfh_approved");
    expect((await client(me).post("/api/attendance/mode", { mode: "office" })).status).toBe(400);
  });

  test("switching needs a punch-in first", async () => {
    const me = await person();
    expect((await client(me).post("/api/attendance/mode", { mode: "wfh" })).status).toBe(400);
  });
});

describe("WFH decisions", () => {
  test("approve counts as WFH, reject counts as leave, and the person is told", async () => {
    const boss = await person("manager");
    const me = await person();
    const a = await pastDay(me.id, addDays(today(), -2), "wfh");
    const b = await pastDay(me.id, yesterday(), "wfh");
    expect((await client(boss).json("GET", "/api/attendance/approvals")).items).toHaveLength(2);

    await client(boss).json("POST", "/api/attendance/approvals", { ids: [a.id], decision: "approved" });
    const r = await client(boss).json("POST", "/api/attendance/approvals", {
      ids: [b.id],
      decision: "rejected",
      note: "Office day",
    });
    expect(r.message).toBe("1 WFH day rejected.");
    expect((await statusOn(me, a.day)).status).toBe("wfh_approved");
    const rejected = await statusOn(me, b.day);
    expect(rejected.status).toBe("leave");
    expect(rejected.record.decisionNote).toBe("Office day");
    expect(await db.select().from(notifications).where(eq(notifications.userId, me.id))).toHaveLength(2);
    expect((await client(boss).json("GET", "/api/attendance/approvals")).items).toHaveLength(0);

    // Already decided: cannot be decided again.
    expect(
      (await client(boss).post("/api/attendance/approvals", { ids: [a.id], decision: "rejected" })).status,
    ).toBe(400);
  });

  test("only managers decide, and not their own days while another manager exists", async () => {
    const boss = await person("manager");
    const other = await person("manager");
    const me = await person();
    const mine = await pastDay(me.id, yesterday(), "wfh");
    expect(
      (await client(me).post("/api/attendance/approvals", { ids: [mine.id], decision: "approved" })).status,
    ).toBe(403);
    expect((await client(me).get("/api/attendance/team")).status).toBe(403);

    const bossDay = await pastDay(boss.id, yesterday(), "wfh");
    expect(
      (await client(boss).post("/api/attendance/approvals", { ids: [bossDay.id], decision: "approved" }))
        .status,
    ).toBe(403);
    await client(other).json("POST", "/api/attendance/approvals", {
      ids: [bossDay.id],
      decision: "approved",
    });
  });

  test("a sole manager can decide their own WFH", async () => {
    const boss = await person("manager");
    const day = await pastDay(boss.id, yesterday(), "wfh");
    await client(boss).json("POST", "/api/attendance/approvals", { ids: [day.id], decision: "approved" });
  });

  test("people only see their own month", async () => {
    const me = await person();
    const other = await person();
    expect((await client(me).get(`/api/attendance/month?userId=${other.id}`)).status).toBe(403);
  });
});

describe("holidays and working days", () => {
  test("a holiday added afterwards turns absent into holiday and takes WFH out of approvals", async () => {
    const boss = await person("manager");
    const absentee = await person();
    const worker = await person();
    const day = yesterday();
    await pastDay(worker.id, day, "wfh");
    const weekday = await statusOn(absentee, day, boss);
    if (weekday.status === "weekly_off") return; // yesterday was a Sunday: nothing to show

    expect(weekday.status).toBe("absent");
    const { holiday } = await client(boss).json("POST", "/api/attendance/holidays", { day, name: "Pongal" });
    expect(await statusOn(absentee, day, boss)).toMatchObject({ status: "holiday", holiday: "Pongal" });
    expect((await statusOn(worker, day, boss)).status).toBe("holiday_worked");
    expect((await client(boss).json("GET", "/api/attendance/approvals")).items).toHaveLength(0);

    await client(boss).json("DELETE", `/api/attendance/holidays/${holiday.id}`);
    expect((await statusOn(absentee, day, boss)).status).toBe("absent");
    expect((await statusOn(worker, day, boss)).status).toBe("wfh_pending");
  });

  test("holidays: one per date, named, managers only", async () => {
    const boss = await person("manager");
    const me = await person();
    expect((await client(me).post("/api/attendance/holidays", { day: today(), name: "X" })).status).toBe(403);
    expect((await client(boss).post("/api/attendance/holidays", { day: today(), name: " " })).status).toBe(
      400,
    );
    await client(boss).json("POST", "/api/attendance/holidays", { day: today(), name: "Diwali" });
    expect(
      (await client(boss).post("/api/attendance/holidays", { day: today(), name: "Again" })).status,
    ).toBe(400);
    const { holidays } = await client(me).json("GET", `/api/attendance/holidays?year=${today().slice(0, 4)}`);
    expect(holidays.map((h: { name: string }) => h.name)).toEqual(["Diwali"]);
  });

  test("working days decide weekly offs", async () => {
    const boss = await person("manager");
    const me = await person();
    expect((await client(boss).put("/api/attendance/settings", { workingDays: [] })).status).toBe(400);
    await client(boss).json("PUT", "/api/attendance/settings", { workingDays: [0, 1, 2, 3, 4] });
    const month = await client(me).json("GET", "/api/attendance/month");
    const saturdays = month.days.filter(
      (d: { date: string }) => new Date(`${d.date}T00:00:00Z`).getUTCDay() === 6 && d.date >= "2020-01-01",
    );
    expect(saturdays.every((d: { status: string }) => d.status === "weekly_off")).toBe(true);
  });
});

describe("manager views", () => {
  test("only people whose own roles include Attendance are on the list", async () => {
    const boss = await makeUser("manager");
    const away = await makeUser("telecaller");
    const make = (name: string, modules: string[]) =>
      client(boss).json("POST", "/api/roles", { name, level: "telecaller", modules });
    const { role } = await make("No attendance", ["chat"]);
    await client(boss).json("PUT", `/api/roles/users/${away.id}`, { roleIds: [role.id] });
    const { people } = await client(boss).json("GET", "/api/attendance/team");
    expect(people.map((p: { id: number }) => p.id)).toEqual([boss.id]);
  });

  test("team today, register with totals, and correcting a missed punch-out", async () => {
    const boss = await person("manager");
    const me = await person();
    await client(me).json("POST", "/api/attendance/punch-in", { mode: "office" });
    const team = await client(boss).json("GET", "/api/attendance/team");
    expect(team.people.find((p: { id: number }) => p.id === me.id).status).toBe("present");
    expect(team.people.find((p: { id: number }) => p.id === boss.id).status).toMatch(
      /not_in|weekly_off|holiday/,
    );

    const missed = await pastDay(me.id, yesterday(), "office", { punchOutAt: null });
    const reg = await client(boss).json("GET", `/api/attendance/register?month=${yesterday().slice(0, 7)}`);
    const row = reg.people.find((p: { id: number }) => p.id === me.id);
    const index = reg.dates.indexOf(yesterday());
    expect(row.days[index]).toMatchObject({ status: "present", missedPunchOut: true });

    expect(
      (await client(boss).patch(`/api/attendance/days/${missed.id}`, { punchIn: "09:30", punchOut: "09:00" }))
        .status,
    ).toBe(400);
    await client(boss).json("PATCH", `/api/attendance/days/${missed.id}`, {
      punchIn: "09:30",
      punchOut: "18:15",
      reason: "Forgot to punch out",
    });
    const fixed = await statusOn(me, yesterday(), boss);
    expect(fixed.record).toMatchObject({ minutes: 525, missedPunchOut: false, corrected: true });
  });

  test("deactivated people leave the team list", async () => {
    const boss = await person("manager");
    const gone = await person();
    await db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, gone.id));
    const team = await client(boss).json("GET", "/api/attendance/team");
    expect(team.people.map((p: { id: number }) => p.id)).not.toContain(gone.id);
  });
});
