// Dashboards: who may arrange which, what each person ends up with, and that no number says more than
// the person's roles do.
import { beforeEach, describe, expect, test } from "bun:test";
import { ROLE_TEMPLATES } from "@crm/shared/access";
import { WIDGETS } from "@crm/shared/dashboard";
import { addDays, todayIst } from "@crm/shared/time";
import { client, makeUser, resetDb, type TestUser } from "../../test/helpers";
import { NUMBER_KEYS } from "./numbers";

const p: Record<string, TestUser> = {};
const role: Record<string, number> = {};
const branch: Record<string, number> = {};
const today = todayIst();
const as = (name: string) => client(p[name]!);

beforeEach(async () => {
  await resetDb();
  p.Boss = await makeUser("manager", "Boss");
  const boss = as("Boss");
  for (const t of ROLE_TEMPLATES)
    role[t.name] = (await boss.json("POST", "/api/roles", { ...t, level: "telecaller" })).role.id;
  for (const name of ["Vijayawada", "Secunderabad"])
    branch[name] = (await boss.json("POST", "/api/branches", { name, region: name, address: "" })).id;
  for (const [name, at, r] of [
    ["Vani", "Vijayawada", "Branch Manager"],
    ["Farah", "Vijayawada", "Field Executive"],
    ["Sana", "Secunderabad", "Branch Manager"],
    ["Feroz", "Secunderabad", "Field Executive"],
  ] as const) {
    p[name] = await makeUser("telecaller", name);
    await boss.json("PATCH", `/api/users/${p[name]!.id}`, { branchId: branch[at] });
    await boss.json("PUT", `/api/roles/users/${p[name]!.id}`, { roleIds: [role[r]] });
  }
});

const layout = (who: string) => as(who).json("GET", "/api/dashboard/layout");
const keys = async (who: string) => (await layout(who)).items.map((i: { key: string }) => i.key) as string[];
const item = (key: string, w = 3, h = 1) => ({ key, w, h });
const figures = async (who: string, wanted: string, query = "") =>
  (await as(who).json("GET", `/api/dashboard/numbers?keys=${wanted}${query}`)).figures;

test("every number in the catalogue has a source", () => {
  expect([...NUMBER_KEYS].sort()).toEqual(
    WIDGETS.filter((w) => w.kind === "number")
      .map((w) => w.key)
      .sort(),
  );
});

describe("layouts", () => {
  test("a person's own beats their role's, and resetting brings the role's back", async () => {
    expect((await layout("Farah")).source).toBe("default");
    const path = `/api/dashboard/roles/${role["Field Executive"]}`;
    await as("Boss").json("PUT", path, { items: [item("visits_today", 6), item("my_tasks", 6, 3)] });
    expect(await layout("Farah")).toMatchObject({ source: "role", roleName: "Field Executive" });
    expect(await keys("Farah")).toEqual(["visits_today", "my_tasks"]);
    expect((await layout("Vani")).source).toBe("default"); // another role

    await as("Farah").json("PUT", "/api/dashboard/layout", { items: [item("tasks_due")] });
    expect(await keys("Farah")).toEqual(["tasks_due"]);
    expect(await keys("Feroz")).toEqual(["visits_today", "my_tasks"]);
    expect((await as("Farah").json("DELETE", "/api/dashboard/layout")).source).toBe("role");
    await as("Boss").json("DELETE", path);
    expect((await layout("Farah")).source).toBe("default");
  });

  test("only managers arrange a role's, from what that role may open", async () => {
    const path = `/api/dashboard/roles/${role["Field Executive"]}`;
    expect((await as("Vani").put(path, { items: [item("visits_today")] })).status).toBe(403);
    expect((await as("Vani").get("/api/dashboard/roles")).status).toBe(403);
    const asked = { items: [item("visits_today"), item("case_team", 8, 3), item("invoices_unpaid")] };
    const saved = await as("Boss").json("PUT", path, asked);
    expect(saved.items).toEqual([item("visits_today")]);
    expect((await as("Boss").put(path, { items: [item("case_team", 8, 3)] })).status).toBe(400); // nothing left
  });

  test("a layout saved before access was taken away stops showing it", async () => {
    await as("Vani").json("PUT", "/api/dashboard/layout", { items: [item("cases_open"), item("tasks_due")] });
    await as("Boss").json("PUT", `/api/roles/users/${p.Vani!.id}`, { roleIds: [role["Field Executive"]] });
    const plain = await as("Boss").json("POST", "/api/roles", {
      name: "No cases",
      description: "",
      level: "telecaller",
      reach: "own",
      permissions: [],
      modules: ["dashboard", "tasks"],
    });
    await as("Boss").json("PUT", `/api/roles/users/${p.Vani!.id}`, { roleIds: [plain.role.id] });
    expect(await keys("Vani")).toEqual(["tasks_due"]);
    expect(await figures("Vani", "cases_open,tasks_due")).toEqual({ tasks_due: { value: 0 } });
    expect((await as("Vani").get("/api/dashboard/recovery")).status).toBe(403);
    expect((await as("Vani").get("/api/dashboard/sales")).status).toBe(403);
  });
});

describe("numbers", () => {
  async function seed() {
    const lender = (await as("Boss").json("POST", "/api/cases/lenders", { name: "Bank" })).id;
    const add = (who: string, n: number, extra = {}) =>
      as(who).json("POST", "/api/cases", {
        lenderId: lender,
        borrowerName: `B${n}`,
        reference: `R${n}`,
        phone: "9848000001",
        address: "a",
        amountDue: 1000,
        ...extra,
      });
    const one = (await add("Vani", 1, { assigneeId: p.Farah!.id, priority: "High" })).id;
    await add("Vani", 2);
    const three = (await add("Sana", 3, { assigneeId: p.Feroz!.id })).id;
    await as("Vani").json("POST", `/api/cases/${one}/visits`, { assigneeId: p.Farah!.id, day: today });
    await as("Sana").json("POST", `/api/cases/${three}/visits`, { assigneeId: p.Feroz!.id, day: today });
    await as("Farah").json("POST", `/api/cases/${one}/followups`, { day: today, reason: "Call" });
    return { one, three };
  }

  test("count only what the person may see", async () => {
    await seed();
    const ask = "cases_open,cases_unassigned,cases_priority,cases_amount,visits_today,case_followups_due";
    const values = async (who: string, q = "") =>
      Object.fromEntries(
        Object.entries(await figures(who, ask, q)).map(([k, f]) => [k, (f as { value: number }).value]),
      );
    expect(await values("Boss")).toEqual({
      cases_open: 3,
      cases_unassigned: 1,
      cases_priority: 1,
      cases_amount: 3000,
      visits_today: 2,
      case_followups_due: 1,
    });
    expect(await values("Vani")).toMatchObject({ cases_open: 2, cases_amount: 2000, visits_today: 1 });
    // A field executive may not count unassigned cases at all.
    expect(await values("Farah")).toEqual({
      cases_open: 1,
      cases_priority: 1,
      cases_amount: 1000,
      visits_today: 1,
      case_followups_due: 1,
    });
    // Filters narrow, and never reach another branch.
    expect(await values("Boss", `&place=b:${branch.Secunderabad}`)).toMatchObject({ cases_open: 1 });
    expect(await values("Boss", "&place=r:vijayawada")).toMatchObject({ cases_open: 2, visits_today: 1 });
    expect(await values("Boss", `&person=${p.Feroz!.id}`)).toMatchObject({ cases_open: 1, visits_today: 1 });
    expect(await values("Boss", "&priority=High")).toMatchObject({ cases_open: 1 });
    expect(await values("Boss", `&day=${addDays(today, 1)}`)).toMatchObject({ visits_today: 0 });
    expect(await values("Vani", `&place=b:${branch.Secunderabad}`)).toMatchObject({
      cases_open: 0,
      visits_today: 0,
    });
  });

  test("a team filter follows reporting lines", async () => {
    await seed();
    await as("Boss").json("PATCH", `/api/users/${p.Farah!.id}`, { reportsTo: p.Vani!.id });
    const f = await figures("Boss", "cases_open", `&person=team:${p.Vani!.id}`);
    expect(f.cases_open.value).toBe(1);
  });

  test("the panels agree, and field staff get no table of colleagues", async () => {
    const { one } = await seed();
    const boss = await as("Boss").json("GET", "/api/dashboard/recovery");
    expect(boss.visits).toHaveLength(2);
    expect(boss.team).toEqual([
      { id: p.Farah!.id, name: "Farah", planned: 1, done: 0, failed: 0, missed: 0, late: 0 },
      { id: p.Feroz!.id, name: "Feroz", planned: 1, done: 0, failed: 0, missed: 0, late: 0 },
    ]);
    expect(boss.priority.map((c: { id: number }) => c.id)).toEqual([one]);
    expect(boss.trend).toHaveLength(14);
    const farah = await as("Farah").json("GET", "/api/dashboard/recovery");
    expect([farah.visits.length, farah.team.length, farah.followUps.length]).toEqual([1, 0, 1]);
  });

  test("attendance and tasks count the people someone looks after", async () => {
    await as("Farah").json("POST", "/api/attendance/punch-in", { mode: "office" });
    const f = await figures("Vani", "att_on_duty,att_checked_in,att_not_in,att_waiting");
    expect(f.att_on_duty.value).toBe(1);
    expect(f.att_checked_in.hint).toBe("of 2"); // Vani and Farah
    expect((await figures("Sana", "att_on_duty")).att_on_duty.value).toBe(0);
    expect(await figures("Farah", "att_on_duty")).toEqual({});
    const { id } = await as("Vani")
      .json("POST", "/api/tasks", { title: "Letters" })
      .then((r) => r.task ?? r);
    await as("Vani").json("PATCH", `/api/tasks/${id}`, { assigneeIds: [p.Farah!.id], dueDate: today });
    expect((await figures("Farah", "tasks_due")).tasks_due.value).toBe(1);
    expect((await figures("Vani", "tasks_due")).tasks_due.value).toBe(1);
    expect((await figures("Feroz", "tasks_due")).tasks_due.value).toBe(0);
  });

  test("the filters offered are the person's own branches and people", async () => {
    const mine = await as("Vani").json("GET", "/api/reports/filters");
    expect(mine.people.map((x: { name: string }) => x.name)).toEqual(["Farah", "Vani"]);
    expect(mine.branches.map((x: { name: string }) => x.name)).toEqual(["Vijayawada"]);
    expect((await as("Boss").json("GET", "/api/reports/filters")).branches).toHaveLength(2);
  });
});
