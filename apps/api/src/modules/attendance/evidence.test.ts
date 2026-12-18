import { beforeEach, describe, expect, test } from "bun:test";
import { todayIst } from "@crm/shared/time";
import { eq } from "drizzle-orm";
import { db } from "../../db/client";
import { attendanceDays, attendancePunches, notifications } from "../../db/schema";
import { client, makeUser, resetDb, type TestUser } from "../../test/helpers";

let boss: TestUser;
let me: TestUser;
let other: TestUser;
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const HERE = { lat: "16.5062", lng: "80.648", accuracy: "15" };

beforeEach(async () => {
  await resetDb();
  boss = await makeUser("manager", "Boss");
  me = await makeUser("telecaller", "Farah");
  other = await makeUser("telecaller", "Kiran");
});
const ask = (evidence: Partial<Record<"selfieIn" | "selfieOut" | "location", boolean>>) =>
  client(boss).json("PUT", "/api/attendance/settings", {
    workingDays: [0, 1, 2, 3, 4, 5, 6],
    evidence: { selfieIn: false, selfieOut: false, location: false, ...evidence },
  });
function punch(
  kind: string,
  given: { photo?: Uint8Array<ArrayBuffer>; note?: string } & Partial<typeof HERE> = {},
  who = me,
) {
  const form = new FormData();
  const { photo, ...rest } = given;
  form.set("kind", kind);
  if (photo) form.set("photo", new File([photo], "selfie.jpg"));
  for (const [k, v] of Object.entries(rest)) form.set(k, String(v));
  return client(who).post("/api/attendance/punch", form as never);
}

describe("punching with a selfie and location", () => {
  test("nothing changes for a company that does not ask", async () => {
    expect((await client(me).post("/api/attendance/punch-in", { mode: "office" })).status).toBe(200);
    expect((await client(me).post("/api/attendance/punch-out")).status).toBe(200);
    expect(await db.select().from(attendancePunches)).toHaveLength(0);
  });

  test("both are kept, and the plain buttons are closed (UAT-03)", async () => {
    await ask({ selfieIn: true, selfieOut: true, location: true });
    const plain = await client(me).post("/api/attendance/punch-in", { mode: "office" });
    expect(plain.status).toBe(400);
    expect((await plain.json()).error.message).toContain("a selfie and your location");
    expect((await punch("in", { photo: JPEG, ...HERE })).status).toBe(200);
    expect((await punch("in", { photo: JPEG, ...HERE })).status).toBe(400); // already in
    expect((await client(me).post("/api/attendance/punch-out")).status).toBe(400);
    expect((await punch("out", { photo: JPEG, ...HERE })).status).toBe(200);
    const rows = await db.select().from(attendancePunches).orderBy(attendancePunches.id);
    expect(await db.select().from(notifications)).toHaveLength(0);
    expect(rows.map((r) => [r.kind, r.lat, r.accuracy, r.needsReview])).toEqual([
      ["in", 16.5062, 15, false],
      ["out", 16.5062, 15, false],
    ]);
    expect(await db.select().from(attendanceDays)).toHaveLength(1);
  }, 20_000);

  test("without one of them it needs a reason and waits for a manager", async () => {
    await ask({ selfieIn: true, location: true });
    expect((await punch("in", { photo: JPEG })).status).toBe(400);
    expect((await punch("in", { ...HERE, note: " " })).status).toBe(400);
    expect((await punch("in", { photo: JPEG, note: "GPS is broken" })).status).toBe(200);
    const queue = async () => (await client(boss).json("GET", "/api/attendance/approvals")).punches;
    const told = await db.select().from(notifications).where(eq(notifications.kind, "attendance_missing"));
    expect(told.map((n) => [n.userId, n.title, n.body])).toEqual([
      [boss.id, "Farah punched in without a location", "GPS is broken"],
    ]);
    const [item] = await queue();
    expect(item).toMatchObject({
      name: "Farah",
      kind: "in",
      note: "GPS is broken",
      hasPhoto: true,
      lat: null,
    });
    expect((await client(boss).json("GET", "/api/live/state")).attendance).toBe(1);
    expect((await client(me).post(`/api/attendance/punches/${item.id}/review`, {})).status).toBe(403);
    expect(
      (await client(boss).post(`/api/attendance/punches/${item.id}/review`, { note: "Fine" })).status,
    ).toBe(200);
    expect(await queue()).toHaveLength(0);
    // Only a selfie at the start is asked for, so going home takes one tap... and a location.
    expect((await punch("out", HERE)).status).toBe(200);
  }, 20_000);

  test("selfies open only for the person and their managers", async () => {
    await ask({ selfieIn: true });
    await punch("in", { photo: JPEG });
    const [row] = await db.select().from(attendancePunches).where(eq(attendancePunches.userId, me.id));
    const photo = async (who: TestUser) =>
      (await client(who).get(`/api/attendance/punches/${row!.id}/photo`)).status;
    expect([await photo(me), await photo(boss), await photo(other)]).toEqual([200, 200, 404]);
    const day = `/api/attendance/punches?day=${todayIst()}&userId=${me.id}`;
    expect((await client(other).get(day)).status).toBe(403);
    expect((await client(boss).json("GET", day)).punches).toHaveLength(1);
    expect((await punch("in", { photo: new TextEncoder().encode("<svg>") }, other)).status).toBe(400);
  }, 20_000);
});
