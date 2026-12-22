// Recovery fixes, part 4: the daily report and attendance (items 22 to 28, 37 and 41).
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { db } from "../../db/client";
import { attendanceSettings, notifications } from "../../db/schema";
import { at, type Cast, errorOf, makeCast, status, today } from "../../test/recovery-cast";
import { sendRecoveryDigest, sendRecoveryReminders } from "./daily-jobs";
import { clock } from "./visits";

let c: Cast;
const everyDay = async () => {
  await db.update(attendanceSettings).set({ workingDays: [0, 1, 2, 3, 4, 5, 6] });
  await db
    .insert(attendanceSettings)
    .values({ id: 1, workingDays: [0, 1, 2, 3, 4, 5, 6] })
    .onConflictDoNothing();
};
const punchIn = (who: string) => c.as(who).json("POST", "/api/attendance/punch-in", { mode: "office" });
/** A visit made today by `who`, on a case of theirs. */
async function visitBy(who: string, manager = "Vani") {
  const id = await c.newCase({ assigneeId: c.p[who]!.id }, manager);
  const visit = await c.newVisit(id, { assigneeId: c.p[who]!.id }, manager);
  await c.start(visit, who);
  expect(await status(c.submit(visit, {}, who))).toBe(200);
  return id;
}
const told = (name: string, kind: string) =>
  db
    .select({ title: notifications.title })
    .from(notifications)
    .where(and(eq(notifications.userId, c.p[name]!.id), eq(notifications.kind, kind)));

// Hooks inside a describe stay with these tests when several files run in one process.
describe("recovery fixes, part 4", () => {
  beforeEach(async () => {
    c = await makeCast();
    await everyDay();
  });
  afterAll(() => {
    clock.now = () => new Date();
  });

  test("item 22: an impossible date is a 400, not a crash", async () => {
    for (const bad of ["2026-13-99", "2026-02-31"])
      for (const path of [
        `/api/cases/daily/day?date=${bad}`,
        `/api/cases/daily/team?date=${bad}`,
        `/api/cases/daily/range?from=${bad}&to=${today}`,
        `/api/cases/daily/range.xlsx?from=${today}&to=${bad}`,
        `/api/team-work/digest?date=${bad}`,
        `/api/team-work/day?date=${bad}`,
        `/api/attendance/punches?day=${bad}`,
      ]) {
        const res = await c.as("Vani").get(path);
        expect([path, res.status, (await res.json()).error?.message]).toEqual([path, 400, "Choose a day."]);
      }
  });

  test("item 23: the note is owed by people who can be given cases and were out working (D9)", async () => {
    await visitBy("Farah");
    await punchIn("Ravi");
    await punchIn("Asha"); // Accounts
    // The Administrator only set a follow-up from the office.
    const office = await c.newCase({}, "Boss");
    await c
      .as("Boss")
      .json("POST", `/api/cases/${office}/followups`, { day: today, reason: "Call the bank" });
    const team = await c.as("Boss").json("GET", "/api/cases/daily/team");
    expect(team.notSubmitted.map((p: { name: string }) => p.name).sort()).toEqual(["Farah", "Ravi"]);
    expect(await sendRecoveryReminders(at("18:35"))).toBe(2);
    for (const who of ["Boss", "Asha"])
      expect([who, await told(who, "recovery_reminder")]).toEqual([who, []]);
    expect(await told("Ravi", "recovery_reminder")).toHaveLength(1);
  });

  test("item 24: everyone who manages cases gets the evening line for the people they reach", async () => {
    await visitBy("Farah");
    await visitBy("Feroz", "Sana");
    expect(await sendRecoveryDigest(at("20:05"))).toBe(3);
    const line = async (who: string) => (await told(who, "recovery_digest")).map((t) => t.title);
    expect(await line("Boss")).toEqual(["Today: 0 of 2 reports in · 2 visits · ₹0 reported"]);
    expect(await line("Vani")).toEqual(["Today: 0 of 1 reports in · 1 visit · ₹0 reported"]);
    expect(await line("Sana")).toEqual(["Today: 0 of 1 reports in · 1 visit · ₹0 reported"]);
    // Nobody in Kiran's team worked: nothing for him. And nobody gets two.
    expect(await line("Kiran")).toEqual([]);
    expect(await sendRecoveryDigest(at("20:30"))).toBe(0);
  });

  test("item 28: no punching out with a visit under way", async () => {
    await punchIn("Farah");
    const id = await c.newCase({ assigneeId: c.p.Farah!.id });
    const visit = await c.newVisit(id);
    await c.start(visit);
    expect(await errorOf(c.as("Farah").post("/api/attendance/punch-out", {}))).toMatchObject({
      message: "Finish your visit for C-000001 first, then punch out.",
    });
    // With a selfie too, refused before the photo is kept.
    const form = new FormData();
    form.set("kind", "out");
    form.set("photo", new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2])], "me.jpg"));
    expect(await errorOf(c.as("Farah").post("/api/attendance/punch", form))).toMatchObject({
      message: "Finish your visit for C-000001 first, then punch out.",
    });
    expect(await status(c.submit(visit))).toBe(200);
    expect(await status(c.as("Farah").post("/api/attendance/punch-out", {}))).toBe(200);
  });

  test("item 41: someone who leaves stays in the totals of the days they worked", async () => {
    await visitBy("Farah");
    await c.as("Farah").post(`/api/cases/${await c.newCase({ assigneeId: c.p.Farah!.id })}/payments`, {
      kind: "reported",
      amount: 40_000,
      extent: "partial",
      day: today,
      reference: "UTR 412345678901",
    });
    const read = async () => {
      const team = await c.as("Vani").json("GET", "/api/cases/daily/team");
      const range = await c.as("Vani").json("GET", `/api/cases/daily/range?from=${today}&to=${today}`);
      return { team: team.totals, range: range.totals, rows: team.people, notSubmitted: team.notSubmitted };
    };
    const before = await read();
    expect(before.team.collected).toBe(40_000);
    await c.as("Boss").json("POST", `/api/profiles/${c.p.Farah!.id}/deactivate`, {});
    const after = await read();
    expect([after.team, after.range]).toEqual([before.team, before.range]);
    expect(after.rows.find((r: { name: string }) => r.name === "Farah")).toMatchObject({ active: false });
    expect(after.notSubmitted).toEqual([]); // she is not asked for a note any more
    // Sana does not reach her, before or after.
    expect((await c.as("Sana").json("GET", "/api/cases/daily/team")).people).toEqual([]);
  });
});
