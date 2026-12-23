// A small recovery company for the tests of the recovery fixes, with every ready-made role.
// Vijayawada: Vani runs the branch, Kiran supervises Ravi, Farah reports to Vani.
// Secunderabad: Sana runs it, Feroz visits. Audra reads everything; Asha (Accounts) closes and verifies.
import { ROLE_TEMPLATES } from "@crm/shared/access";
import { istToDate, todayIst } from "@crm/shared/time";
import { clock } from "../modules/cases/visits";
import { client, makeUser, resetDb, type TestUser } from "./helpers";

export const HOME = { lat: 16.5062, lng: 80.648, accuracy: 12 };
export const today = todayIst();
export const at = (time: string, day = today) => istToDate(day, `${time}:00`);

export type Cast = Awaited<ReturnType<typeof makeCast>>;

export async function makeCast() {
  clock.now = () => at("11:00");
  await resetDb();
  const p: Record<string, TestUser> = {};
  const branch: Record<string, number> = {};
  const role: Record<string, number> = {};
  p.Boss = await makeUser("manager", "Boss");
  const boss = client(p.Boss);
  for (const t of ROLE_TEMPLATES)
    role[t.name] = (await boss.json("POST", "/api/roles", { ...t, level: "telecaller" })).role.id;
  for (const name of ["Vijayawada", "Secunderabad"])
    branch[name] = (await boss.json("POST", "/api/branches", { name, region: name, address: "" })).id;
  for (const [name, at, r, to] of [
    ["Vani", "Vijayawada", "Branch Manager", null],
    ["Kiran", "Vijayawada", "Supervisor", "Vani"],
    ["Ravi", "Vijayawada", "Field Executive", "Kiran"],
    ["Farah", "Vijayawada", "Field Executive", "Vani"],
    ["Sana", "Secunderabad", "Branch Manager", null],
    ["Feroz", "Secunderabad", "Field Executive", "Sana"],
    ["Audra", "Secunderabad", "Read-only Auditor", null],
    ["Asha", "Vijayawada", "Accounts", null],
  ] as const) {
    p[name] = await makeUser("telecaller", name);
    await boss.json("PATCH", `/api/users/${p[name]!.id}`, {
      branchId: branch[at],
      ...(to ? { reportsTo: p[to]!.id } : {}),
    });
    await boss.json("PUT", `/api/roles/users/${p[name]!.id}`, { roleIds: [role[r]] });
  }
  const bank = (await boss.json("POST", "/api/cases/lenders", { name: "State Bank" })).id as number;

  const as = (name: string) => client(p[name]!);
  let n = 0;
  async function newCase(extra: Record<string, unknown> = {}, who = "Vani") {
    n += 1;
    const r = await as(who).json("POST", "/api/cases", {
      lenderId: bank,
      borrowerName: `Borrower ${n}`,
      reference: `REF-${n}`,
      loanAccount: "30012345678901",
      phone: `98480${String(n).padStart(5, "0")}`,
      address: "12-3, Benz Circle",
      area: "Krishna",
      amountDue: 50_000,
      ...extra,
    });
    return r.id as number;
  }
  const detail = (id: number, who = "Vani") => as(who).json("GET", `/api/cases/${id}`);
  async function newVisit(caseId: number, extra: Record<string, unknown> = {}, who = "Vani") {
    const r = await as(who).json("POST", `/api/cases/${caseId}/visits`, {
      assigneeId: p.Farah!.id,
      day: today,
      ...extra,
    });
    return r.id as number;
  }
  const start = (id: number, who = "Farah") =>
    as(who).post(`/api/cases/visits/${id}/start`, { fix: HOME, reason: "" });
  let clientIds = 0;
  const submit = (id: number, body: Record<string, unknown> = {}, who = "Farah") =>
    as(who).post(`/api/cases/visits/${id}/submit`, {
      clientId: `c${++clientIds}`,
      status: "completed",
      outcome: "Borrower Contacted",
      remark: "Met at home.",
      at: HOME,
      ...body,
    });
  return { p, branch, role, bank, as, newCase, detail, newVisit, start, submit };
}

export const status = async (r: Promise<Response>) => (await r).status;
export const errorOf = async (r: Promise<Response>) =>
  (await (await r).json()).error as {
    message: string;
    fields?: Record<string, string>;
    [k: string]: unknown;
  };
