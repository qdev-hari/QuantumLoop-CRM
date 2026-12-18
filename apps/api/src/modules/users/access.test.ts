// Who sees and manages whom, with the roles a company with branches uses. Two regions, three branches:
//   Andhra:    Vijayawada (Vani manages; Suri supervises Farah), Guntur (Gopi)
//   Telangana: Secunderabad (Sana manages; Feroz)
import { beforeEach, describe, expect, test } from "bun:test";
import { grantsOf, ROLE_TEMPLATES, roleWithin } from "@crm/shared/access";
import { addDays, todayIst } from "@crm/shared/time";
import { desc, eq, sql } from "drizzle-orm";
import { db } from "../../db/client";
import {
  activityLogs,
  attendanceDays,
  attendanceRequests,
  leads,
  notifications,
  users,
  workTaskAssignees,
  workTasks,
} from "../../db/schema";
import { AT_ONCE, mostAtOnce } from "../../lib/passwords";
import { client, makeUser, resetDb, type TestUser } from "../../test/helpers";

type Person = TestUser;
let boss: Person;
const p: Record<string, Person> = {};
const branch: Record<string, number> = {};
const role: Record<string, number> = {};

const as = (who: Person) => client(who);
const names = (list: Array<{ name: string }>) => list.map((x) => x.name).sort();

beforeEach(async () => {
  await resetDb();
  boss = await makeUser("manager", "Boss");
  const b = as(boss);
  for (const [name, region] of [
    ["Vijayawada", "Andhra"],
    ["Guntur", "andhra"],
    ["Secunderabad", "Telangana"],
  ] as const)
    branch[name] = (await b.json("POST", "/api/branches", { name, region, address: "" })).id;
  for (const t of ROLE_TEMPLATES)
    role[t.name] = (
      await b.json("POST", "/api/roles", {
        ...t,
        level: "telecaller",
        modules: [...t.modules, "leads"],
      })
    ).role.id;
  const add = async (name: string, at: string, roleName: string, to?: string) => {
    p[name] = await makeUser("telecaller", name);
    await b.json("PATCH", `/api/users/${p[name]!.id}`, {
      branchId: branch[at],
      reportsTo: to ? p[to]!.id : null,
    });
    await b.json("PUT", `/api/roles/users/${p[name]!.id}`, { roleIds: [role[roleName]] });
  };
  await add("Rani", "Vijayawada", "Regional Manager");
  await add("Vani", "Vijayawada", "Branch Manager", "Rani");
  await add("Suri", "Vijayawada", "Supervisor", "Vani");
  await add("Farah", "Vijayawada", "Field Executive", "Suri");
  await add("Gopi", "Guntur", "Field Executive");
  await add("Sana", "Secunderabad", "Branch Manager");
  await add("Feroz", "Secunderabad", "Field Executive", "Sana");
  await add("Audra", "Secunderabad", "Read-only Auditor");
});

const ANDHRA = ["Farah", "Gopi", "Rani", "Suri", "Vani"];
const VIJAYAWADA = ["Farah", "Rani", "Suri", "Vani"];
const SECUNDERABAD = ["Audra", "Feroz", "Sana"];
const EVERYONE = ["Boss", ...ANDHRA, ...SECUNDERABAD].sort();

describe("reach", () => {
  test("each role sees exactly its own people's attendance", async () => {
    const team = async (who: Person) => names((await as(who).json("GET", "/api/attendance/team")).people);
    expect(await team(boss)).toEqual(EVERYONE);
    expect(await team(p.Audra!)).toEqual(EVERYONE);
    expect(await team(p.Rani!)).toEqual(ANDHRA);
    expect(await team(p.Vani!)).toEqual(VIJAYAWADA);
    expect(await team(p.Suri!)).toEqual(["Farah", "Suri"]);
    expect(await team(p.Sana!)).toEqual(SECUNDERABAD);
    expect((await as(p.Farah!).get("/api/attendance/team")).status).toBe(403);
    const month = todayIst().slice(0, 7);
    const register = await as(p.Vani!).json("GET", `/api/attendance/register?month=${month}`);
    expect(names(register.people)).toEqual(VIJAYAWADA);
  });

  test("one person's month or day opens only inside the reach", async () => {
    const month = (who: Person, whose: Person) =>
      as(who)
        .get(`/api/attendance/month?userId=${whose.id}`)
        .then((r) => r.status);
    const day = (who: Person, whose: Person) =>
      as(who)
        .get(`/api/team-work/day?userId=${whose.id}`)
        .then((r) => r.status);
    expect(await month(p.Vani!, p.Farah!)).toBe(200);
    expect(await month(p.Vani!, p.Feroz!)).toBe(403);
    expect(await month(p.Farah!, p.Suri!)).toBe(403);
    expect(await month(p.Farah!, p.Farah!)).toBe(200);
    expect(await day(p.Suri!, p.Farah!)).toBe(200);
    expect(await day(p.Suri!, p.Vani!)).toBe(403);
    const digest = await as(p.Sana!).json("GET", "/api/team-work/digest");
    expect(names(digest.people)).toEqual(["Audra", "Sana"]); // Feroz's role has no Team Work
  });

  test("looking after another branch widens it, and only managers can give that", async () => {
    const vani = `/api/users/${p.Vani!.id}`;
    const widen = { alsoBranches: [branch.Secunderabad] };
    expect((await as(p.Rani!).patch(vani, widen)).status).toBe(403);
    await as(boss).json("PATCH", vani, widen);
    const team = (await as(p.Vani!).json("GET", "/api/attendance/team")).people;
    expect(names(team)).toEqual([...VIJAYAWADA, ...SECUNDERABAD].sort());
  });

  test("lead and task lists follow it too", async () => {
    for (const who of ["Farah", "Gopi", "Feroz"]) {
      await db.insert(leads).values({ name: `${who} lead`, phone: "9", ownerId: p[who]!.id });
      const [t] = await db
        .insert(workTasks)
        .values({ title: `${who} task`, createdBy: boss.id })
        .returning();
      await db.insert(workTaskAssignees).values({ taskId: t!.id, userId: p[who]!.id });
    }
    await db.insert(leads).values({ name: "Nobody's lead", phone: "9" });
    const see = async (who: Person) => {
      const l = await (await as(who).get("/api/leads")).text();
      const t = await (await as(who).get("/api/tasks")).text();
      return ["Farah", "Gopi", "Feroz", "Nobody's"].map(
        (n) => `${l.includes(`${n} lead`) ? "L" : "-"}${t.includes(`${n} task`) ? "T" : "-"}`,
      );
    };
    expect(await see(p.Farah!)).toEqual(["LT", "--", "--", "--"]);
    expect(await see(p.Suri!)).toEqual(["LT", "--", "--", "--"]);
    expect(await see(p.Vani!)).toEqual(["LT", "--", "--", "--"]);
    expect(await see(p.Rani!)).toEqual(["LT", "LT", "--", "--"]);
    expect(await see(p.Sana!)).toEqual(["--", "--", "LT", "--"]);
  });

  test("the Now board is split by branch", async () => {
    const board = names((await as(p.Vani!).json("GET", "/api/team-work/board")).people);
    expect(board).toEqual(["Rani", "Suri", "Vani"]);
  });

  test("two roles add up per module, never across modules", () => {
    const g = grantsOf([
      { level: "telecaller", modules: ["attendance"], reach: "all", permissions: ["attendance.approve"] },
      {
        level: "telecaller",
        modules: ["leads", "attendance"],
        reach: "team",
        permissions: ["reports.export"],
      },
    ]);
    expect(g.see).toEqual({ attendance: "all", leads: "team" });
    expect(g.can).toEqual({ "attendance.approve": "all", "reports.export": "team" });
  });
});

describe("deciding attendance", () => {
  const leaveFrom = async (who: Person) =>
    (
      await as(who).json("POST", "/api/attendance/requests/leave", {
        day: addDays(todayIst(), 3),
        leaveType: "sick",
        reason: "Fever",
      })
    ).request.id as number;
  const decide = (who: Person, id: number) =>
    as(who)
      .post("/api/attendance/requests/decide", { ids: [id], decision: "approved" })
      .then((r) => r.status);

  test("only someone who reaches the person, with the permission, and never themself", async () => {
    const id = await leaveFrom(p.Farah!);
    expect(await decide(p.Farah!, id)).toBe(403);
    expect(await decide(p.Audra!, id)).toBe(403); // sees everyone, changes nothing
    expect(await decide(p.Sana!, id)).toBe(404); // another branch: as if it did not exist
    expect(await decide(p.Suri!, id)).toBe(200);
    const own = await leaveFrom(p.Vani!);
    expect(await decide(p.Vani!, own)).toBe(403);
    expect(await decide(p.Rani!, own)).toBe(200);
    const [row] = await db.select().from(attendanceRequests).where(eq(attendanceRequests.id, id));
    expect(row).toMatchObject({ status: "approved", decidedBy: p.Suri!.id });
  });

  test("work-from-home days follow the same rules", async () => {
    const wfh = async (who: Person) => {
      await as(who).json("POST", "/api/attendance/punch-in", { mode: "wfh" });
      return (await as(who).json("GET", "/api/attendance/today")).record.id as number;
    };
    const decideDay = (who: Person, id: number) =>
      as(who)
        .post("/api/attendance/approvals", { ids: [id], decision: "approved" })
        .then((r) => r.status);
    const own = await wfh(p.Vani!);
    expect(await decideDay(p.Vani!, own)).toBe(403);
    expect(await decideDay(p.Sana!, own)).toBe(404);
    expect(await decideDay(p.Rani!, own)).toBe(200);
  });

  test("the people nearest are told and counted, not everyone", async () => {
    await leaveFrom(p.Feroz!);
    const told = await db
      .select({ id: notifications.userId })
      .from(notifications)
      .where(eq(notifications.kind, "attendance_request"));
    expect(told.map((t) => t.id)).toEqual([p.Sana!.id]);
    const count = async (who: Person) => (await as(who).json("GET", "/api/live/state")).attendance;
    expect([await count(p.Sana!), await count(p.Vani!), await count(boss), await count(p.Feroz!)]).toEqual([
      1, 0, 1, 0,
    ]);
  });

  test("correcting times needs a reason, keeps the old ones, and stays in reach", async () => {
    const day = addDays(todayIst(), -1);
    const at = (t: string) => new Date(`${day}T${t}:00+05:30`);
    const [row] = await db
      .insert(attendanceDays)
      .values({ userId: p.Farah!.id, day, mode: "office", punchInAt: at("09:00") })
      .returning();
    const fix = (who: Person, reason?: string) =>
      as(who)
        .patch(`/api/attendance/days/${row!.id}`, { punchIn: "09:15", punchOut: "18:00", reason })
        .then((r) => r.status);
    expect(await fix(p.Sana!, "x")).toBe(404);
    expect(await fix(p.Vani!)).toBe(400);
    expect(await fix(p.Vani!, "Forgot to punch out")).toBe(200);
    const [log] = await db.select().from(activityLogs).orderBy(desc(activityLogs.id)).limit(1);
    expect(log).toMatchObject({
      userName: "Vani",
      reason: "Forgot to punch out",
      before: { punchIn: "09:00", punchOut: null },
      after: { punchIn: "09:15", punchOut: "18:00" },
    });
  });

  test("downloads need their own permission and are recorded", async () => {
    expect((await as(p.Suri!).get("/api/attendance/register.xlsx")).status).toBe(403);
    expect((await as(p.Audra!).get("/api/attendance/register.xlsx")).status).toBe(403);
    expect((await as(p.Vani!).get("/api/attendance/register.xlsx")).status).toBe(200);
    const logs = await db.select().from(activityLogs).where(eq(activityLogs.action, "Report Exported"));
    expect(logs.map((l) => l.userName)).toEqual(["Vani"]);
  }, 20_000);
});

describe("managing people", () => {
  test("the list and every change stay inside the reach", async () => {
    const list = async (who: Person) => names((await as(who).json("GET", "/api/users")).users);
    expect(await list(p.Vani!)).toEqual(VIJAYAWADA);
    expect((await as(p.Suri!).get("/api/users")).status).toBe(403);
    const patch = (who: Person, whose: Person, body: Record<string, unknown>) =>
      as(who)
        .patch(`/api/users/${whose.id}`, body)
        .then((r) => r.status);
    expect(await patch(p.Vani!, p.Farah!, { territory: "Benz Circle" })).toBe(200);
    expect(await patch(p.Vani!, p.Feroz!, { territory: "x" })).toBe(404);
    // Moving someone out of one's own reach, or under someone outside it, is not theirs to do.
    expect(await patch(p.Vani!, p.Farah!, { branchId: branch.Secunderabad })).toBe(400);
    expect(await patch(p.Vani!, p.Farah!, { reportsTo: p.Sana!.id })).toBe(400);
    // Nobody manages their own account.
    expect(await patch(p.Vani!, p.Vani!, { branchId: branch.Guntur })).toBe(403);
  });

  test("nobody can take over or hand out a stronger role", async () => {
    // Rani reaches further than Vani; Boss is a manager who happens to sit in the branch.
    await db.update(users).set({ branchId: branch.Vijayawada }).where(eq(users.id, boss.id));
    for (const target of [p.Rani!, boss]) {
      const base = `/api/users/${target.id}`;
      expect((await as(p.Vani!).post(`${base}/password`)).status).toBe(403);
      expect((await as(p.Vani!).patch(base, { email: "mine@evil.test" })).status).toBe(403);
      expect((await as(p.Vani!).patch(`/api/profiles/${target.id}`, { name: "X" })).status).toBe(403);
      expect((await as(p.Vani!).post(`/api/profiles/${target.id}/deactivate`)).status).toBe(403);
      expect(
        (await as(p.Vani!).put(`/api/roles/users/${target.id}`, { roleIds: [role["Field Executive"]] }))
          .status,
      ).toBe(403);
    }
    const give = (who: Person, roleIds: number[]) =>
      as(who)
        .put(`/api/roles/users/${p.Farah!.id}`, { roleIds })
        .then((r) => r.status);
    const all = (await as(boss).json("GET", "/api/roles")).roles as Array<{ id: number; name: string }>;
    const manager = all.find((r) => r.name === "Customer Relations Manager")!.id;
    expect(await give(p.Vani!, [manager])).toBe(403);
    expect(await give(p.Vani!, [role["Regional Manager"]!])).toBe(403);
    expect(await give(p.Vani!, [role["Read-only Auditor"]!])).toBe(403);
    expect(await give(p.Vani!, [role.Supervisor!])).toBe(200);
    // The picker offers only what may be given, and roles themselves are for managers.
    const offered = names((await as(p.Vani!).json("GET", "/api/roles")).roles);
    expect(offered).toContain("Supervisor");
    expect(offered).not.toContain("Regional Manager");
    expect(offered).not.toContain("Customer Relations Manager");
    expect((await as(p.Vani!).post("/api/roles", {})).status).toBe(403);
  });

  test("adding someone puts them in the branch with a role no stronger", async () => {
    const add = (body: Record<string, unknown>) =>
      as(p.Vani!).post("/api/users", {
        name: "New",
        employeeCode: "RS-100",
        password: true,
        roleIds: [role["Field Executive"]],
        ...body,
      });
    expect((await add({})).status).toBe(400); // no branch: out of reach
    expect((await add({ branchId: branch.Secunderabad })).status).toBe(400);
    expect((await add({ branchId: branch.Vijayawada, roleIds: [role["Regional Manager"]] })).status).toBe(
      403,
    );
    expect((await add({ branchId: branch.Vijayawada })).status).toBe(200);
    expect((await add({ branchId: branch.Vijayawada })).status).toBe(409); // same employee ID
    // None of the refused ones was left behind.
    expect(await db.select().from(users).where(eq(users.name, "New"))).toHaveLength(1);
  });

  test("reporting lines cannot form a circle", async () => {
    const res = await as(boss).patch(`/api/users/${p.Vani!.id}`, { reportsTo: p.Farah!.id });
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toContain("already reports");
  });

  test("a branch with people in it cannot be closed, and a closed one takes nobody", async () => {
    const close = (closed: boolean) =>
      as(boss).patch(`/api/branches/${branch.Guntur}`, { name: "Guntur", region: "Andhra", closed });
    expect((await close(true)).status).toBe(409);
    await as(boss).json("PATCH", `/api/users/${p.Gopi!.id}`, { branchId: branch.Vijayawada });
    expect((await close(true)).status).toBe(200);
    expect((await as(boss).patch(`/api/users/${p.Gopi!.id}`, { branchId: branch.Guntur })).status).toBe(400);
    expect((await as(p.Vani!).post("/api/branches", { name: "Mine" })).status).toBe(403);
  });

  test("a role's strength is compared module by module", () => {
    const vani = {
      role: "telecaller" as const,
      grants: grantsOf([{ level: "telecaller", modules: ["attendance"], reach: "branch", permissions: [] }]),
    };
    const give = (modules: string[], reach: string, permissions: string[] = []) =>
      roleWithin(vani, { level: "telecaller", modules, reach, permissions });
    expect(give(["attendance"], "branch")).toBe(true);
    expect(give(["attendance"], "region")).toBe(false);
    expect(give(["invoices"], "own")).toBe(false);
    expect(give(["attendance"], "team", ["attendance.approve"])).toBe(false);
    expect(roleWithin(vani, { level: "manager", modules: [] })).toBe(false);
  });
});

describe("signing in with a password", () => {
  const login = (id: string, password: string) =>
    client().post("/api/auth/password-login", { login: id, password });
  const cookieOf = (res: Response) => (res.headers.get("set-cookie") ?? "").split(";")[0]!;
  const using = (cookie: string) => client({ ...p.Farah!, cookie });

  async function farah() {
    await as(boss).json("PATCH", `/api/users/${p.Farah!.id}`, {
      employeeCode: "RS-7",
      phone: "+91 98480 12345",
    });
    const { temporaryPassword } = await as(p.Vani!).json("POST", `/api/users/${p.Farah!.id}/password`);
    return temporaryPassword as string;
  }

  test("the temporary password only lets them choose their own", async () => {
    const temporary = await farah();
    expect((await client(p.Farah!).get("/api/attendance/today")).status).toBe(401); // old sessions ended
    for (const id of ["rs-7", "9848012345", "+91-98480-12345", p.Farah!.email])
      expect((await login(id, temporary)).status).toBe(200);
    const cookie = cookieOf(await login("RS-7", temporary));
    const me = await using(cookie).json("GET", "/api/auth/me");
    expect(me.user.mustChangePassword).toBe(true);
    expect((await using(cookie).get("/api/attendance/today")).status).toBe(403);
    const change = (current: string, next: string) =>
      using(cookie)
        .put("/api/profiles/me/password", { current, next })
        .then((r) => r.status);
    expect(await change("wrong", "a new password")).toBe(400);
    expect(await change(temporary, "short")).toBe(400);
    expect(await change(temporary, "9848012345")).toBe(400);
    expect(await change(temporary, "a new password")).toBe(200);
    expect((await using(cookie).get("/api/attendance/today")).status).toBe(200);
    expect((await login("RS-7", temporary)).status).toBe(400);
    expect((await login("RS-7", "a new password")).status).toBe(200);
  }, 30_000);

  test("five wrong tries stop that person, whichever ID is tried", async () => {
    const temporary = await farah();
    for (const id of ["RS-7", "9848012345", p.Farah!.email, "RS-7", "9848012345"])
      expect((await login(id, "nope")).status).toBe(400);
    expect((await login("RS-7", temporary)).status).toBe(429);
    // Someone else on the same internet connection is not affected.
    expect((await login("RS-8", "nope")).status).toBe(400);
  }, 30_000);

  test("tries sent all at once take turns, and are counted as they go", async () => {
    const temporary = await farah();
    mostAtOnce();
    const codes = (await Promise.all(Array.from({ length: 12 }, () => login("RS-7", "nope")))).map(
      (r) => r.status,
    );
    // Each check takes 64 MB, so they never all run together.
    expect(mostAtOnce()).toBeLessThanOrEqual(AT_ONCE);
    // Twelve together are not twelve guesses: once five have failed the rest are turned away unchecked.
    expect(codes.filter((c) => c === 400).length).toBeLessThanOrEqual(5 + AT_ONCE - 1);
    expect(codes.every((c) => c === 400 || c === 429)).toBe(true);
    expect((await login("RS-7", temporary)).status).toBe(429);
  }, 30_000);

  test("unknown, repeated, deactivated and expired all fail the same quiet way", async () => {
    const temporary = await farah();
    const message = async (id: string, pw: string) => (await (await login(id, pw)).json()).error.message;
    const quiet = "That ID or password is not right.";
    expect(await message("RS-999", "x")).toBe(quiet);
    expect(await message(p.Gopi!.email, "x")).toBe(quiet); // has no password
    // Older data may repeat an employee ID: then it signs in neither of them.
    await db.update(users).set({ employeeCode: "rs-7" }).where(eq(users.id, p.Gopi!.id));
    expect(await message("RS-7", temporary)).toBe(quiet);
    expect((await login("9848012345", temporary)).status).toBe(200);
    await db
      .update(users)
      .set({ passwordSetAt: new Date(Date.now() - 8 * 86_400_000) })
      .where(eq(users.id, p.Farah!.id));
    expect(await message("9848012345", temporary)).toContain("expired");
    await as(p.Vani!).json("POST", `/api/profiles/${p.Farah!.id}/deactivate`, {
      suspended: true,
      reason: "Lost phone",
    });
    expect(await message("9848012345", temporary)).toBe(quiet);
    const [log] = await db.select().from(activityLogs).orderBy(desc(activityLogs.id)).limit(1);
    // The refused try on a suspended account adds nothing after it.
    expect(log).toMatchObject({ action: "User Suspended", reason: "Lost phone" });
  }, 30_000);

  test("the hash never leaves the server", async () => {
    await farah();
    for (const path of [
      "/api/users",
      `/api/profiles/${p.Farah!.id}`,
      "/api/users/directory",
      "/api/activity",
    ])
      expect(await (await as(boss).get(path)).text()).not.toContain("argon2");
  });
});

describe("the activity log", () => {
  test("cannot be changed or emptied, and survives the person being removed", async () => {
    const [row] = await db.select().from(activityLogs).limit(1);
    const refused = async (run: () => Promise<unknown>) => {
      let cause = "";
      try {
        await run();
      } catch (err) {
        cause = String((err as Error).cause ?? err);
      }
      expect(cause).toContain("cannot be changed");
    };
    await refused(() => db.update(activityLogs).set({ details: "x" }).where(eq(activityLogs.id, row!.id)));
    await refused(() =>
      db.update(activityLogs).set({ userId: null, details: "x" }).where(eq(activityLogs.id, row!.id)),
    );
    await refused(() => db.delete(activityLogs).where(eq(activityLogs.id, row!.id)));
    await as(p.Vani!).json("PATCH", `/api/users/${p.Farah!.id}`, { territory: "T" });
    await as(boss).json("DELETE", `/api/users/${p.Vani!.id}`);
    const kept = await db.select().from(activityLogs).where(eq(activityLogs.userName, "Vani"));
    expect(kept[0]).toMatchObject({ userId: null, after: { territory: "T" } });
  });

  test("shows names for branches and managers, and follows the reach", async () => {
    await as(p.Sana!).json("PATCH", `/api/users/${p.Feroz!.id}`, { territory: "Trimulgherry" });
    await as(boss).json("PATCH", `/api/users/${p.Farah!.id}`, { reportsTo: p.Vani!.id });
    const log = async (who: Person) => (await as(who).json("GET", "/api/activity?pageSize=200")).items;
    const vani = await log(p.Vani!);
    expect(vani[0]).toMatchObject({ before: { reportsTo: "Suri" }, after: { reportsTo: "Vani" } });
    expect(JSON.stringify(vani)).not.toContain("Trimulgherry");
    expect(JSON.stringify(await log(p.Sana!))).toContain("Trimulgherry");
    expect(JSON.stringify(await log(p.Audra!))).toContain("Trimulgherry");
  });

  test("private details are named but not copied into it", async () => {
    await as(boss).json("PATCH", `/api/profiles/${p.Farah!.id}`, { bloodGroup: "O+" });
    const [row] = await db.select().from(activityLogs).where(sql`${activityLogs.action} = 'Profile Updated'`);
    expect(row!.after).toEqual({ bloodGroup: "(private)" });
  });
});
