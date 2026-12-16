import { beforeEach, describe, expect, test } from "bun:test";
import { weekdayIndex } from "@crm/shared/attendance";
import { addDays, todayIst } from "@crm/shared/time";
import { and, eq } from "drizzle-orm";
import { db } from "../../db/client";
import { attendanceDays, notifications, users } from "../../db/schema";
import { client, makeUser, resetDb, type TestUser } from "../../test/helpers";
import { liveCounts } from "../notifications/service";

beforeEach(resetDb);

const today = () => todayIst();
/** The most recent past Monday–Saturday (the default working days), `skip` of them back. */
function workday(skip = 0) {
  let d = addDays(today(), -1);
  for (let found = 0; ; d = addDays(d, -1)) {
    if (weekdayIndex(d) === 6) continue;
    if (found === skip) return d;
    found += 1;
  }
}

async function person(role: "telecaller" | "manager" = "telecaller") {
  const u = await makeUser(role);
  await db.update(users).set({ joinedOn: "2020-01-01" }).where(eq(users.id, u.id));
  return u;
}

async function statusOn(user: TestUser, day: string, as: TestUser) {
  const month = await client(as).json(
    "GET",
    `/api/attendance/month?month=${day.slice(0, 7)}&userId=${user.id}`,
  );
  return month.days.find((d: { date: string }) => d.date === day);
}

const correction = (day: string, extra = {}) => ({
  day,
  mode: "office",
  punchIn: "09:30",
  punchOut: "18:00",
  reason: "Forgot to punch in",
  ...extra,
});

describe("correction requests", () => {
  test("approved: the missing day is created and counts; managers were told", async () => {
    const boss = await person("manager");
    const me = await person();
    const day = workday();
    expect((await statusOn(me, day, boss)).status).toBe("absent");

    const { request } = await client(me).json("POST", "/api/attendance/requests/correction", correction(day));
    expect(request.status).toBe("pending");
    const told = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, boss.id), eq(notifications.kind, "attendance_request")));
    expect(told).toHaveLength(1);

    const queue = await client(boss).json("GET", "/api/attendance/approvals");
    expect(queue.requests).toHaveLength(1);
    expect(queue.requests[0]).toMatchObject({ kind: "correction", name: me.name, current: null });
    await client(boss).json("POST", "/api/attendance/requests/decide", {
      ids: [request.id],
      decision: "approved",
    });

    const fixed = await statusOn(me, day, boss);
    expect(fixed.status).toBe("present");
    expect(fixed.record).toMatchObject({ minutes: 510, corrected: true });
    const mine = await client(me).json("GET", "/api/attendance/requests");
    expect(mine.requests[0].status).toBe("approved");
  });

  test("a WFH correction replaces the day and counts as approved WFH", async () => {
    const boss = await person("manager");
    const me = await person();
    const day = workday();
    await db.insert(attendanceDays).values({
      userId: me.id,
      day,
      mode: "office",
      punchInAt: new Date(`${day}T10:00:00+05:30`),
    });
    const { request } = await client(me).json(
      "POST",
      "/api/attendance/requests/correction",
      correction(day, { mode: "wfh", punchIn: "09:00", punchOut: "17:00" }),
    );
    const queue = await client(boss).json("GET", "/api/attendance/approvals");
    expect(queue.requests[0].current.mode).toBe("office");
    await client(boss).json("POST", "/api/attendance/requests/decide", {
      ids: [request.id],
      decision: "approved",
    });
    const fixed = await statusOn(me, day, boss);
    expect(fixed.status).toBe("wfh_approved");
    expect(fixed.record.minutes).toBe(480);
  });

  test("rejected or cancelled: the day stays as it was", async () => {
    const boss = await person("manager");
    const me = await person();
    const a = workday();
    const b = workday(1);
    const r1 = (await client(me).json("POST", "/api/attendance/requests/correction", correction(a))).request;
    const r2 = (await client(me).json("POST", "/api/attendance/requests/correction", correction(b))).request;
    await client(boss).json("POST", "/api/attendance/requests/decide", {
      ids: [r1.id],
      decision: "rejected",
      note: "Not seen in office",
    });
    await client(me).json("POST", `/api/attendance/requests/${r2.id}/cancel`);
    expect((await statusOn(me, a, boss)).status).toBe("absent");
    expect((await statusOn(me, b, boss)).status).toBe("absent");
    expect((await client(boss).json("GET", "/api/attendance/approvals")).requests).toHaveLength(0);
    // A decided request can be neither cancelled nor decided again.
    expect((await client(me).post(`/api/attendance/requests/${r1.id}/cancel`)).status).toBe(400);
    expect(
      (await client(boss).post("/api/attendance/requests/decide", { ids: [r1.id], decision: "approved" }))
        .status,
    ).toBe(400);
  });

  test("rules: past days only, up to 7 days back, sensible times, one waiting per day, a reason", async () => {
    const me = await person();
    const post = (body: Record<string, unknown>) =>
      client(me).post("/api/attendance/requests/correction", body);
    expect((await post(correction(today()))).status).toBe(400);
    expect((await post(correction(addDays(today(), -8)))).status).toBe(400);
    expect((await post(correction(workday(), { punchOut: "09:00" }))).status).toBe(400);
    expect((await post(correction(workday(), { reason: " " }))).status).toBe(400);
    expect((await post(correction(workday()))).status).toBe(200);
    expect((await post(correction(workday()))).status).toBe(400);
  });

  test("only managers decide, and not their own while another manager exists", async () => {
    const boss = await person("manager");
    await person("manager");
    const me = await person();
    const mine = (await client(me).json("POST", "/api/attendance/requests/correction", correction(workday())))
      .request;
    expect(
      (await client(me).post("/api/attendance/requests/decide", { ids: [mine.id], decision: "approved" }))
        .status,
    ).toBe(403);
    const own = (
      await client(boss).json("POST", "/api/attendance/requests/correction", correction(workday()))
    ).request;
    expect(
      (await client(boss).post("/api/attendance/requests/decide", { ids: [own.id], decision: "approved" }))
        .status,
    ).toBe(403);
  });
});

describe("leave requests", () => {
  test("approved leave covers working days only; a worked day stays worked", async () => {
    const boss = await person("manager");
    const me = await person();
    // A range of ten days from tomorrow always includes a Sunday.
    const first = addDays(today(), 1);
    const last = addDays(today(), 10);
    const { request } = await client(me).json("POST", "/api/attendance/requests/leave", {
      day: first,
      endDay: last,
      leaveType: "sick",
      reason: "Surgery",
    });
    await client(boss).json("POST", "/api/attendance/requests/decide", {
      ids: [request.id],
      decision: "approved",
    });
    for (let d = first; d <= last; d = addDays(d, 1)) {
      const s = await statusOn(me, d, boss);
      if (weekdayIndex(d) === 6) expect(s.status).toBe("weekly_off");
      else expect(s).toMatchObject({ status: "on_leave", leaveType: "sick" });
    }

    const past = workday();
    const back = (
      await client(me).json("POST", "/api/attendance/requests/leave", {
        day: past,
        leaveType: "casual",
        reason: "",
      })
    ).request;
    await db.insert(attendanceDays).values({
      userId: me.id,
      day: past,
      mode: "office",
      punchInAt: new Date(`${past}T09:00:00+05:30`),
      punchOutAt: new Date(`${past}T13:00:00+05:30`),
    });
    await client(boss).json("POST", "/api/attendance/requests/decide", {
      ids: [back.id],
      decision: "approved",
    });
    expect((await statusOn(me, past, boss)).status).toBe("present");
  });

  test("rejected leave leaves the days as they would be; leave counts in the month totals", async () => {
    const boss = await person("manager");
    const me = await person();
    const a = workday();
    const b = workday(1);
    const r1 = (
      await client(me).json("POST", "/api/attendance/requests/leave", { day: a, leaveType: "casual" })
    ).request;
    const r2 = (
      await client(me).json("POST", "/api/attendance/requests/leave", { day: b, leaveType: "other" })
    ).request;
    await client(boss).json("POST", "/api/attendance/requests/decide", {
      ids: [r1.id],
      decision: "rejected",
    });
    await client(boss).json("POST", "/api/attendance/requests/decide", {
      ids: [r2.id],
      decision: "approved",
    });
    expect((await statusOn(me, a, boss)).status).toBe("absent");
    expect((await statusOn(me, b, boss)).status).toBe("on_leave");
  });

  test("rules: dates in order, at most 31 days, no overlap with waiting or approved leave", async () => {
    const me = await person();
    const post = (body: Record<string, unknown>) =>
      client(me).post("/api/attendance/requests/leave", { leaveType: "casual", ...body });
    const t = addDays(today(), 5);
    expect((await post({ day: t, endDay: addDays(t, -1) })).status).toBe(400);
    expect((await post({ day: t, endDay: addDays(t, 31) })).status).toBe(400);
    expect((await post({ day: addDays(today(), -8) })).status).toBe(400);
    expect((await post({ day: t, endDay: addDays(t, 2) })).status).toBe(200);
    expect((await post({ day: addDays(t, 2) })).status).toBe(400);
    expect((await post({ day: addDays(t, 3) })).status).toBe(200);
  });
});

describe("approval count, summary and export", () => {
  test("managers see how many items wait; attendance notes do not count as task notes", async () => {
    const boss = await person("manager");
    const me = await person();
    await client(me).json("POST", "/api/attendance/punch-in", { mode: "wfh" });
    await client(me).json("POST", "/api/attendance/requests/leave", {
      day: addDays(today(), 3),
      leaveType: "sick",
    });
    const counts = await liveCounts(boss.id);
    expect(counts.attendance).toBe(2);
    expect(counts.tasks).toBe(0);
    expect((await liveCounts(me.id)).attendance).toBe(0);

    const summary = await client(boss).json("GET", "/api/attendance/summary");
    expect(summary).toMatchObject({ wfh: 1, waiting: 2 });
    expect((await client(me).get("/api/attendance/summary")).status).toBe(403);
  });

  test("the register downloads as an Excel file with each day's code", async () => {
    const boss = await person("manager");
    const me = await person();
    const day = workday();
    const { request } = await client(me).json("POST", "/api/attendance/requests/leave", {
      day,
      leaveType: "casual",
    });
    await client(boss).json("POST", "/api/attendance/requests/decide", {
      ids: [request.id],
      decision: "approved",
    });

    const res = await client(boss).get(`/api/attendance/register.xlsx?month=${day.slice(0, 7)}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("spreadsheetml");
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await res.arrayBuffer());
    const ws = wb.worksheets[0]!;
    const header = ws.getRow(1).values as unknown[];
    const column = header.indexOf(Number(day.slice(8)));
    const row = ws.getRows(2, ws.rowCount - 1)!.find((r) => r.getCell(1).value === me.name)!;
    expect(row.getCell(column).value).toBe("CL");
    expect((await client(me).get("/api/attendance/register.xlsx")).status).toBe(403);
  });
});
