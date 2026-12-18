// Reports, downloads, importing cases and searching for them: that each stays inside someone's reach.
import { beforeEach, describe, expect, test } from "bun:test";
import { ROLE_TEMPLATES } from "@crm/shared/access";
import { REPORTS } from "@crm/shared/reports";
import { addDays, longDate, todayIst } from "@crm/shared/time";
import { desc, eq } from "drizzle-orm";
import { db } from "../../db/client";
import { activityLogs, borrowers, cases, notifications } from "../../db/schema";
import { client, makeUser, resetDb, type TestUser } from "../../test/helpers";
import { csvFile } from "./files";

const p: Record<string, TestUser> = {};
const branch: Record<string, number> = {};
const today = todayIst();
const as = (name: string) => client(p[name]!);

beforeEach(async () => {
  await resetDb();
  p.Boss = await makeUser("manager", "Boss");
  const boss = as("Boss");
  const role: Record<string, number> = {};
  for (const t of ROLE_TEMPLATES)
    role[t.name] = (await boss.json("POST", "/api/roles", { ...t, level: "telecaller" })).role.id;
  for (const name of ["Vijayawada", "Secunderabad"])
    branch[name] = (await boss.json("POST", "/api/branches", { name, region: name, address: "" })).id;
  for (const [name, at, r] of [
    ["Vani", "Vijayawada", "Branch Manager"],
    ["Farah", "Vijayawada", "Field Executive"],
    ["Sana", "Secunderabad", "Branch Manager"],
    ["Feroz", "Secunderabad", "Field Executive"],
    ["Audra", "Secunderabad", "Read-only Auditor"],
  ] as const) {
    p[name] = await makeUser("telecaller", name);
    await boss.json("PATCH", `/api/users/${p[name]!.id}`, { branchId: branch[at] });
    await boss.json("PUT", `/api/roles/users/${p[name]!.id}`, { roleIds: [role[r]] });
  }
  await boss.json("POST", "/api/cases/lenders", { name: "State Bank" });
});

const report = (who: string, key: string, q = "") => as(who).json("GET", `/api/reports/${key}?${q}`);
const status = async (r: Promise<Response>) => (await r).status;

async function seed() {
  const add = (who: string, n: number, extra = {}) =>
    as(who).json("POST", "/api/cases", {
      lenderId: 1,
      borrowerName: `Borrower ${n}`,
      reference: `R${n}`,
      phone: `984800000${n}`,
      address: "a",
      ...extra,
    });
  const lender = (await as("Boss").json("GET", "/api/cases/options")).lenders[0].id;
  const mine = (await add("Vani", 1, { lenderId: lender, assigneeId: p.Farah!.id })).id;
  const theirs = (await add("Sana", 2, { lenderId: lender, assigneeId: p.Feroz!.id })).id;
  await add("Vani", 3, { lenderId: lender });
  for (const [who, id, person] of [
    ["Vani", mine, "Farah"],
    ["Sana", theirs, "Feroz"],
  ] as const)
    await as(who).json("POST", `/api/cases/${id}/visits`, { assigneeId: p[person]!.id, day: today });
  await as("Farah").json("POST", `/api/cases/${mine}/payments`, {
    kind: "reported",
    amount: 500,
    day: today,
    reference: "=HYPERLINK(1)",
  });
  return { mine, theirs };
}

describe("reports (UAT-12)", () => {
  test("every report opens for a manager and stays within a branch manager's branch", async () => {
    await seed();
    for (const r of REPORTS) {
      const all = await report("Boss", r.key);
      expect([r.key, all.columns.length > 4]).toEqual([r.key, true]);
      const text = JSON.stringify(await report("Vani", r.key));
      expect([r.key, /Borrower 2|Feroz|Sana/.test(text)]).toEqual([r.key, false]);
    }
    const visits = await report("Boss", "visits");
    expect(visits.rows).toHaveLength(2);
    expect(visits.rows[0]).toMatchObject({ day: today, status: "Planned", lender: "State Bank" });
    expect((await report("Boss", "visits", `person=${p.Farah!.id}`)).rows).toHaveLength(1);
    expect((await report("Boss", "visits", "status=completed")).rows).toHaveLength(0);
    expect(
      (await report("Boss", "visits", `from=${addDays(today, 1)}&to=${addDays(today, 2)}`)).rows,
    ).toHaveLength(0);
    const pending = await report("Boss", "pending");
    expect(pending.rows.map((r: { kind: string }) => r.kind)).toEqual([
      "Case not assigned",
      "Visit planned",
      "Visit planned",
    ]);
    const people = await report("Vani", "people");
    expect(people.rows.find((r: { person: string }) => r.person === "Farah")).toMatchObject({
      cases: 1,
      planned: 1,
    });
    expect(await status(as("Boss").get("/api/reports/visits?from=2026-01-01&to=2028-01-01"))).toBe(400);
  });

  test("field staff have none, and only those allowed download", async () => {
    await seed();
    expect(await status(as("Farah").get("/api/reports/visits"))).toBe(403);
    expect((await report("Audra", "visits")).rows).toHaveLength(2); // reads everything
    expect(await status(as("Audra").get("/api/reports/visits/file"))).toBe(403); // downloads nothing
    const file = await as("Vani").get(`/api/reports/payments/file?format=csv&person=${p.Farah!.id}`);
    expect(file.status).toBe(200);
    const text = await file.text();
    expect(text).toContain("Borrower 1");
    expect(text).toContain("'=HYPERLINK(1)"); // cannot run as a formula
    const [log] = await db.select().from(activityLogs).orderBy(desc(activityLogs.id)).limit(1);
    expect(log).toMatchObject({
      action: "Report Exported",
      entityLabel: "Promises and payments",
      userName: "Vani",
    });
    expect(log!.details).toContain("Farah · 1 rows · csv");
    const book = await as("Vani").get("/api/reports/people/file");
    expect(new Uint8Array(await book.arrayBuffer()).slice(0, 2)).toEqual(new Uint8Array([0x50, 0x4b]));
  });

  test("attendance shows each day, its exceptions and corrections", async () => {
    await as("Boss").json("PUT", "/api/attendance/settings", {
      workingDays: [0, 1, 2, 3, 4, 5, 6],
      evidence: { selfieIn: true, selfieOut: false, location: false },
    });
    const form = new FormData();
    form.set("kind", "in");
    form.set("note", "Camera broken");
    await as("Farah").post("/api/attendance/punch", form as never);
    const { rows } = await report("Vani", "attendance", `from=${today}&to=${today}`);
    expect(rows.map((r: { person: string; status: string }) => [r.person, r.status])).toEqual([
      ["Farah", "Present"],
      ["Vani", "Not in yet"],
    ]);
    expect(rows[0].exceptions).toBe("Punch in: Camera broken (to look at)");
    expect(await status(as("Vani").get("/api/reports/attendance?from=2026-01-01&to=2026-08-01"))).toBe(400);
  });

  test("a CSV keeps commas, quotes and line breaks in their cell", () => {
    const out = new TextDecoder().decode(
      csvFile(
        [
          { key: "a", label: "A" },
          { key: "n", label: "N" },
        ],
        [{ a: 'x, "y"\nz', n: -5 }],
      ),
    );
    expect(out).toBe('A,N\r\n"x, ""y""\nz",-5\r\n');
  });
});

describe("importing cases (CASE-07)", () => {
  const send = async (who: string, lines: string[], commit = false) => {
    const form = new FormData();
    form.set("file", new File([lines.join("\n")], "cases.csv"));
    if (commit) form.set("commit", "1");
    const res = await as(who).post("/api/cases/import", form as never);
    return { status: res.status, body: await res.json() };
  };
  const HEAD =
    "Lender,Borrower name,Bank reference,Phone,Address,Amount due,Priority,Assign to,Borrower told on";
  const GOOD = 'State Bank,Ravi,A1,9848011111,Street 1,"1,25,000",High,Farah,01/12/2026';

  test("checking saves nothing; importing keeps the good rows and explains the rest", async () => {
    const lines = [
      HEAD,
      GOOD,
      "Other Bank,Sita,A2,9848022222,Street 2,10,,,",
      "State Bank,,A3,1,Street,10,,,",
      "State Bank,Gita,a1,9848033333,Street 3,10,,,",
      "State Bank,Mohan,A5,9848044444,Street 4,abc,,,",
      "State Bank,Latha,A6,9848055555,Street 5,10,,Feroz,",
      "State Bank,Ravi,A7,98480 11111,Street 1,200,,Farah,",
    ];
    const check = await send("Vani", lines);
    expect(check.body.good).toBe(2);
    expect(check.body.failed.map((f: { line: number }) => f.line)).toEqual([3, 4, 5, 6, 7]);
    const problems = check.body.failed.map((f: { problem: string }) => f.problem).join("\n");
    for (const part of ['"Other Bank"', "Borrower name is empty", "on row 2", "Amount due", '"Feroz"'])
      expect(problems).toContain(part);
    expect(await db.select().from(cases)).toHaveLength(0);
    expect(await db.select().from(borrowers)).toHaveLength(0);

    const done = await send("Vani", lines, true);
    expect([done.body.good, done.body.failed.length]).toEqual([2, 5]);
    const saved = await db.select().from(cases).orderBy(cases.id);
    expect(saved.map((c) => [c.reference, c.amountDue, c.branchId, c.assigneeId])).toEqual([
      ["A1", 125_000, branch.Vijayawada!, p.Farah!.id],
      ["A7", 200, branch.Vijayawada!, p.Farah!.id],
    ]);
    expect(saved[0]!.noticeOn).toBe("2026-12-01");
    expect(saved.map((c) => c.id)).toEqual([1, 2]); // checking used up no case numbers
    // The same Ravi, so one borrower with two cases.
    expect(await db.select().from(borrowers)).toHaveLength(1);
    const told = await db.select().from(notifications).where(eq(notifications.userId, p.Farah!.id));
    expect(told.map((t) => t.title)).toEqual(["2 cases were assigned to you"]);
    // Sent again, they are already there.
    expect((await send("Vani", [HEAD, GOOD], true)).body.failed[0].problem).toContain("already has a case");
  });

  test("needs the permission, the columns, and a sensible size", async () => {
    expect((await send("Farah", [HEAD, GOOD])).status).toBe(403);
    expect((await send("Vani", ["Name,Phone", "x,1"])).status).toBe(400);
    expect((await send("Vani", [HEAD])).status).toBe(400);
    expect((await as("Vani").get("/api/cases/import-template")).status).toBe(200);
    expect((await as("Farah").get("/api/cases/import-template")).status).toBe(403);
  });
});

describe("searching (UAT-02)", () => {
  test("finds a borrower only for people who may open the case", async () => {
    await seed();
    const find = async (who: string, q: string) =>
      (await as(who).json("GET", `/api/search?q=${encodeURIComponent(q)}`)).cases.map(
        (c: { borrowerName: string }) => c.borrowerName,
      );
    expect(await find("Boss", "borrower")).toHaveLength(3);
    expect(await find("Farah", "borrower")).toEqual(["Borrower 1"]);
    expect(await find("Farah", "9848000002")).toEqual([]);
    expect(await find("Feroz", "98480 00002")).toEqual(["Borrower 2"]);
    expect(await find("Vani", "r2")).toEqual([]);
  });
});

test("a visit is not planned for someone on approved leave (UAT-14)", async () => {
  const { mine } = await seed();
  const day = addDays(today, 1);
  await as("Boss").json("PUT", "/api/attendance/settings", { workingDays: [0, 1, 2, 3, 4, 5, 6] });
  await as("Farah").json("POST", "/api/attendance/requests/leave", {
    from: day,
    to: day,
    day,
    endDay: day,
    leaveType: "casual",
    reason: "Family function",
  });
  const plan = () => as("Vani").post(`/api/cases/${mine}/visits`, { assigneeId: p.Farah!.id, day });
  const [request] = (await as("Vani").json("GET", "/api/attendance/approvals")).requests;
  await as("Vani").json("POST", "/api/attendance/requests/decide", {
    ids: [request.id],
    decision: "approved",
  });
  const res = await plan();
  expect(res.status).toBe(400);
  expect((await res.json()).error.message).toContain(`on approved leave on ${longDate(day)}`);
});
