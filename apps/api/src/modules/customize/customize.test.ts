// biome-ignore-all lint/suspicious/noAssignInExpressions: short edits to a setup read best on one line
import { beforeEach, describe, expect, test } from "bun:test";
import type { FieldDef, FieldType, RecordConfig, StageDef } from "@crm/shared/records";
import { addDays, todayIst } from "@crm/shared/time";
import { desc, eq } from "drizzle-orm";
import { db } from "../../db/client";
import { activityLogs, leads } from "../../db/schema";
import { client, makeUser, resetDb, type TestUser } from "../../test/helpers";

let boss: TestUser;
let tele: TestUser;
beforeEach(async () => {
  await resetDb();
  boss = await makeUser("manager", "Boss");
  tele = await makeUser("telecaller", "Tara");
});

type Extra = { moves?: Record<string, string>; erase?: string[] };
const load = async (): Promise<{ version: number; config: RecordConfig }> =>
  (await client(tele).json("GET", "/api/customize")).lead;
/** Change the setup the way the screen does: load, edit, send back. */
async function change(edit: (c: RecordConfig) => void, extra: Extra = {}, who = boss) {
  const { version, config } = await load();
  edit(config);
  return client(who).put("/api/customize/records/lead", { version, config, ...extra });
}
async function ok(edit: (c: RecordConfig) => void, extra: Extra = {}) {
  const res = await change(edit, extra);
  if (!res.ok) throw new Error(await res.text());
  return ((await res.json()) as { config: RecordConfig }).config;
}
const problem = async (res: Response) =>
  (await res.json()).error as { message: string } & Record<string, any>;

const field = (label: string, type: FieldType, more: Partial<FieldDef> = {}): FieldDef => ({
  key: "new:1",
  label,
  type,
  section: "qualification",
  hint: "",
  required: false,
  hidden: false,
  inList: false,
  options: [],
  builtIn: false,
  ...more,
});
const opts = (...labels: string[]) => labels.map((label) => ({ key: "", label }));
const stage = (label: string, more: Partial<StageDef> = {}): StageDef => ({
  key: `new:${label}`,
  label,
  kind: "open",
  tone: "blue",
  next: null,
  restricted: false,
  highlight: false,
  ...more,
});
const f = (c: RecordConfig, key: string) => c.fields.find((x) => x.key === key)!;
const named = (c: RecordConfig, label: string) => c.fields.find((x) => x.label === label)!;

let n = 0;
async function addLead(extra: Record<string, unknown> = {}, who = tele) {
  n += 1;
  return client(who).post("/api/leads", {
    companyName: `Co ${n}`,
    contactName: `Person ${n}`,
    phone: `90000${String(n).padStart(5, "0")}`,
    ...extra,
  });
}
const made = async (extra: Record<string, unknown> = {}, who = tele) => {
  const res = await addLead(extra, who);
  if (!res.ok) throw new Error(await res.text());
  return (await res.json()).id as number;
};
const lead = async (id: number) => (await client(tele).json("GET", `/api/leads/${id}`)).lead;
const move = (id: number, to: string, who = tele, lostReason?: string) =>
  client(who).post(`/api/leads/${id}/stage`, { stage: to, lostReason });

describe("who may change the setup", () => {
  test("everyone reads it, only managers change it", async () => {
    expect((await change(() => {}, {}, tele)).status).toBe(403);
    expect((await client(tele).put("/api/customize/company", { name: "X", modules: [] })).status).toBe(403);
    expect((await client().get("/api/customize")).status).toBe(401);
    expect((await change(() => {})).status).toBe(200);
  });

  test("two people editing at once cannot undo each other", async () => {
    const { version, config } = await load();
    const send = () => client(boss).put("/api/customize/records/lead", { version, config });
    expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(409);
  });
});

describe("fields", () => {
  test("every type stores a clean value and refuses a bad one", async () => {
    const types: Array<[FieldType, unknown, unknown, unknown]> = [
      // type, given, stored, refused
      ["text", "  hello ", "hello", "x".repeat(501)],
      ["long_text", "a\nb", "a\nb", "x".repeat(10_001)],
      ["number", "1,250.5", 1250.5, "abc"],
      ["money", "₹75,000.456", 75000.46, "lots"],
      ["date", "2026-12-31", "2026-12-31", "2026-02-30"],
      ["yes_no", "yes", true, "maybe"],
      ["phone", "98480 12345", "98480 12345", "call me"],
      ["email", "a@b.in", "a@b.in", "not an email"],
      ["link", "example.com/x", "https://example.com/x", "javascript:alert(1)"],
      ["choice", "Gold", "Gold", "Silver"],
      ["multi_choice", ["Gold", "Iron"], ["Gold", "Iron"], ["Gold", "Silver"]],
      ["person", boss.id, boss.id, 99_999],
    ];
    const config = await ok((c) => {
      for (const [type] of types)
        c.fields.push(
          field(`My ${type}`, type, {
            key: `new:${type}`,
            options: type.includes("choice") ? opts("Gold", "Iron") : [],
          }),
        );
    });
    const keyOf = (type: string) => named(config, `My ${type}`).key;
    const id = await made({ custom: Object.fromEntries(types.map(([t, given]) => [keyOf(t), given])) });
    const { custom } = await lead(id);
    for (const [type, , stored] of types) expect([type, custom[keyOf(type)]]).toEqual([type, stored]);
    for (const [type, , , bad] of types) {
      const res = await addLead({ custom: { [keyOf(type)]: bad } });
      expect([type, res.status]).toEqual([type, 400]);
      expect((await problem(res)).fields[keyOf(type)]).toContain(`My ${type}`);
    }
    // Unknown keys are dropped, and a blank clears the value.
    const body = { ...(await lead(id)), custom: { [keyOf("text")]: "", nonsense: "x" } };
    await client(tele).json("PATCH", `/api/leads/${id}`, body);
    const after = (await lead(id)).custom;
    expect(after[keyOf("text")]).toBeUndefined();
    expect(after.nonsense).toBeUndefined();
    expect(after[keyOf("number")]).toBe(1250.5); // not sent: kept
  });

  test("required is enforced when adding and editing, by the company's own name", async () => {
    const config = await ok((c) => {
      f(c, "source").required = true;
      f(c, "source").label = "Heard from";
      c.fields.push(field("Loan type", "choice", { required: true, options: opts("Home", "Car") }));
    });
    const loan = named(config, "Loan type").key;
    const res = await addLead();
    expect(res.status).toBe(400);
    expect((await problem(res)).fields).toEqual({
      source: "Heard from is required.",
      [loan]: "Loan type is required.",
    });
    const id = await made({ source: "Walk-in", custom: { [loan]: "Home" } });
    const body = await lead(id);
    const edit = (custom: Record<string, unknown>) =>
      client(tele).patch(`/api/leads/${id}`, { ...body, custom });
    expect((await edit({ [loan]: null })).status).toBe(400);
    expect((await edit({ [loan]: "Car" })).status).toBe(200);
  });

  test("a hidden field keeps its values and ignores what is sent", async () => {
    const id = await made({ industry: "Retail" });
    await ok((c) => {
      f(c, "industry").hidden = true;
      f(c, "industry").required = true; // hidden wins
    });
    await client(tele).json("PATCH", `/api/leads/${id}`, { ...(await lead(id)), industry: "Changed" });
    expect((await lead(id)).industry).toBe("Retail");
    await ok((c) => {
      f(c, "industry").hidden = false;
    });
    expect((await lead(id)).industry).toBe("Retail");
  });

  test("built-in fields cannot be deleted or retyped, and needed ones cannot be hidden", async () => {
    const bad = async (edit: (c: RecordConfig) => void) => {
      const res = await change(edit);
      expect(res.status).toBe(400);
      return (await problem(res)).message;
    };
    expect(await bad((c) => void c.fields.splice(0, 1))).toContain("can be hidden, not deleted");
    expect(await bad((c) => void (f(c, "priority").type = "text"))).toContain("type");
    expect(await bad((c) => void (f(c, "phone").hidden = true))).toContain("needed by the app");
    expect(await bad((c) => void c.fields.push(field("Priority", "text")))).toContain("both called");
    expect(await bad((c) => void c.fields.push(field("Kind", "choice")))).toContain("at least one option");
    expect(await bad((c) => void c.fields.push(field("X", "text", { key: "c_made_up" })))).toContain(
      "Reload",
    );
  });

  test("deleting an added field with values needs to be agreed to, then erases them", async () => {
    const config = await ok((c) => void c.fields.push(field("Vehicle", "text")));
    const key = named(config, "Vehicle").key;
    const id = await made({ custom: { [key]: "AP 16" } });
    const drop = (c: RecordConfig) => void (c.fields = c.fields.filter((x) => x.key !== key));
    const res = await change(drop);
    expect(res.status).toBe(409);
    expect((await problem(res)).fields).toEqual([{ key, label: "Vehicle", count: 1 }]);
    expect((await lead(id)).custom[key]).toBe("AP 16");
    await ok(drop, { erase: [key] });
    expect((await lead(id)).custom).toEqual({});
  });

  test("a removed option stays on records that have it, and cannot be chosen again", async () => {
    const id = await made({ priority: "Low" });
    const config = await ok((c) => {
      const p = f(c, "priority");
      p.options = p.options.filter((o) => o.key !== "Low");
      p.options[0]!.label = "Urgent";
    });
    expect(f(config, "priority").options).toEqual([
      { key: "High", label: "Urgent" },
      { key: "Medium", label: "Medium" },
      { key: "Low", label: "Low", off: true },
    ]);
    const patch = async (on: number, priority: string) =>
      (await client(tele).patch(`/api/leads/${on}`, { ...(await lead(on)), priority })).status;
    expect(await patch(id, "Low")).toBe(200);
    const other = await made();
    expect(await patch(other, "Low")).toBe(400);
    expect(await patch(other, "High")).toBe(200);
    // Adding "Low" again brings the same option back rather than a second one.
    const again = await ok((c) => {
      const p = f(c, "priority");
      p.options = [...p.options.filter((o) => !o.off), { key: "new:1", label: "low" }];
    });
    expect(f(again, "priority").options.map((o) => o.key)).toEqual(["High", "Medium", "Low"]);
  });
});

describe("stages", () => {
  test("renaming changes what people see and nothing the app relies on", async () => {
    const id = await made({ followUpDate: addDays(todayIst(), -2) });
    await ok((c) => {
      c.stages.find((s) => s.key === "Won")!.label = "Loan given";
      c.stages.find((s) => s.key === "New")!.label = "Fresh";
    });
    const before = await client(boss).json("GET", "/api/dashboard/sales");
    expect(before.followupsOverdue).toHaveLength(1);
    expect((await move(id, "Won")).status).toBe(200);
    const detail = await client(boss).json("GET", `/api/leads/${id}`);
    expect(detail.timeline[0].detail).toBe("Fresh → Loan given");
    expect(detail.can.createProject).toBe(true);
    const after = await client(boss).json("GET", "/api/dashboard/sales");
    expect(after).toMatchObject({ followupsOverdue: [], open: 0, conversionRate: 100 });
    expect(after.highlights).toEqual(["Interested", "Qualified", "Loan given"]);
    expect(after.manager.month.shares[2]).toEqual({ label: "Loan given", pct: 100 });
  });

  test("a company's own stages, with the moves and people it allows", async () => {
    const config = await ok((c) => {
      c.stages = [
        stage("Enquiry", { next: ["new:Papers"] }),
        stage("Papers", { next: ["new:Approved", "new:Enquiry"] }),
        stage("Approved", { kind: "won", restricted: true, highlight: true }),
        stage("Dropped", { kind: "lost" }),
      ];
      c.followUpStage = "new:Papers";
    }, {});
    expect(config.stages.map((s) => [s.key, s.next])).toEqual([
      ["Enquiry", ["Papers"]],
      ["Papers", ["Approved", "Enquiry"]],
      ["Approved", null],
      ["Dropped", null],
    ]);
    const id = await made();
    expect((await lead(id)).stage).toBe("Enquiry");
    const refused = await move(id, "Approved");
    expect(refused.status).toBe(400);
    expect((await problem(refused)).message).toContain("Only a manager");
    expect((await problem(await move(id, "Dropped", tele, "Other"))).message).toContain(
      "From Enquiry, this can go to Papers",
    );
    expect((await move(id, "Papers")).status).toBe(200);
    // The edit form follows the same rules as the board.
    const body = { ...(await lead(id)), stage: "Approved" };
    expect((await client(tele).patch(`/api/leads/${id}`, body)).status).toBe(400);
    expect((await move(id, "New")).status).toBe(400);
    expect((await move(id, "Approved", boss)).status).toBe(200);
    const list = await client(tele).json("GET", "/api/leads");
    expect(list.stageCounts).toEqual({ Enquiry: 0, Papers: 0, Approved: 1, Dropped: 0 });
    const second = await made();
    await client(tele).json("POST", `/api/leads/${second}/followup`, { managerId: boss.id });
    expect((await lead(second)).stage).toBe("Papers");
  });

  test("someone who looks after others may move to a managers-only stage", async () => {
    const { role } = await client(boss).json("POST", "/api/roles", {
      name: "Lead head",
      level: "telecaller",
      modules: ["leads", "companies"],
      reach: "team",
    });
    await client(boss).json("PUT", `/api/roles/users/${tele.id}`, { roleIds: [role.id] });
    await ok((c) => void (c.stages.find((s) => s.key === "Won")!.restricted = true));
    expect((await move(await made(), "Won")).status).toBe(200);
  });

  test("a stage in use goes only when its leads are sent somewhere", async () => {
    const id = await made();
    await move(id, "Negotiation");
    const drop = (c: RecordConfig) => void (c.stages = c.stages.filter((s) => s.key !== "Negotiation"));
    const res = await change(drop);
    expect(res.status).toBe(409);
    expect((await problem(res)).stages).toEqual([{ key: "Negotiation", label: "Negotiation", count: 1 }]);
    expect((await change(drop, { moves: { Negotiation: "Lost" } })).status).toBe(400);
    expect((await change(drop, { moves: { Negotiation: "Nowhere" } })).status).toBe(400);
    expect((await lead(id)).stage).toBe("Negotiation"); // the refused tries changed nothing
    await ok(drop, { moves: { Negotiation: "Qualified" } });
    expect((await lead(id)).stage).toBe("Qualified");
  });

  test("setups that cannot work are refused", async () => {
    const status = async (edit: (c: RecordConfig) => void) => (await change(edit)).status;
    expect(await status((c) => void (c.stages = []))).toBe(400);
    expect(await status((c) => void (c.stages = c.stages.slice(8)))).toBe(400); // starts in Won
    expect(await status((c) => void (c.stages[1]!.label = "new"))).toBe(400);
    expect(await status((c) => void (c.followUpStage = "Gone"))).toBe(400);
    expect(await status((c) => void (c.stages = c.stages.map((s) => ({ ...s, highlight: true }))))).toBe(400);
    expect(await status((c) => void (c.fields[0]!.section = "gone"))).toBe(400);
  });

  test("a lost stage asks for one of the company's reasons, unless it has none", async () => {
    await ok((c) => void (c.lists.lostReasons = opts("Too far", "Price")));
    const id = await made();
    expect((await move(id, "Lost")).status).toBe(400);
    expect((await move(id, "Lost", tele, "No Budget")).status).toBe(400);
    expect((await move(id, "Lost", tele, "Price")).status).toBe(200);
    expect((await lead(id)).lostReason).toBe("Price");
    await move(id, "New");
    expect((await lead(id)).lostReason).toBe("");
    await ok((c) => void (c.lists.lostReasons = []));
    expect((await move(id, "Lost")).status).toBe(200);
  });
});

describe("lists and spreadsheets", () => {
  async function setup() {
    const config = await ok((c) => {
      f(c, "websiteStatus").hidden = true;
      f(c, "budgetRange").hidden = true;
      f(c, "interestLevel").options[0]!.label = "Very keen";
      c.fields.push(
        field("Loan type", "choice", { key: "new:a", inList: true, options: opts("Home", "Car") }),
        field("Amount", "money", { key: "new:b", inList: true }),
        field("Handled by", "person", { key: "new:c", required: true }),
      );
    });
    const key = (label: string) => named(config, label).key;
    return { loan: key("Loan type"), amount: key("Amount"), by: key("Handled by") };
  }

  test("chosen fields come with the list and filter it", async () => {
    const k = await setup();
    const home = await made({ custom: { [k.loan]: "Home", [k.amount]: 500000, [k.by]: boss.id } });
    await made({ custom: { [k.loan]: "Car", [k.by]: boss.id } });
    const all = await client(tele).json("GET", "/api/leads");
    expect(all.items.find((l: { id: number }) => l.id === home).extra).toEqual({
      [k.loan]: "Home",
      [k.amount]: 500000,
    });
    const where = (v: unknown) => encodeURIComponent(JSON.stringify(v));
    const ids = async (v: unknown) =>
      (await client(tele).json("GET", `/api/leads?where=${where(v)}`)).items.map((l: { id: number }) => l.id);
    expect(await ids({ [k.loan]: "Home" })).toEqual([home]);
    expect(await ids({ [k.loan]: "Home' OR 1=1 --" })).toEqual([]);
    expect(await ids({ ownerId: "1" })).toHaveLength(2); // not a listed field: ignored
    expect((await client(tele).get("/api/leads?where=%7Bbad")).status).toBe(400);
  });

  test("export and import speak the company's language", async () => {
    const k = await setup();
    await made({ interestLevel: "Hot", custom: { [k.loan]: "Home", [k.amount]: 500000, [k.by]: boss.id } });
    const [head, row] = (await (await client(tele).get("/api/leads/export")).text()).split("\r\n");
    expect(head).not.toContain("budget_range");
    expect(head).toEndWith("created_at,Loan type,Amount,Handled by");
    expect(row).toContain("Very keen");
    expect(row).toEndWith("Home,500000,Boss");

    const csv = [
      "name,phone,company_name,interest_level,Loan type,Amount,Handled by",
      'Asha,1,A Co,very keen,car,"1,200",boss',
      "Bala,2,B Co,Hot,Boat,12,Boss",
      "Chitra,3,C Co,,Home,,",
    ].join("\n");
    const form = new FormData();
    form.set("file", new File([csv], "leads.csv"));
    const { imported, message } = await client(tele).json("POST", "/api/leads/import", form as never);
    expect(imported).toBe(2);
    expect(message).toContain("row 3: Loan type"); // "Boat" is not an option: left empty
    expect(message).toContain("row 4: Handled by"); // required and empty: skipped
    const [asha] = await db.select().from(leads).where(eq(leads.name, "Asha"));
    expect(asha).toMatchObject({
      interestLevel: "Hot",
      stage: "New",
      custom: { [k.loan]: "Car", [k.amount]: 1200, [k.by]: boss.id },
    });
    const template = await client(tele).get("/api/leads/import-template");
    expect(template.status).toBe(200);
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await template.arrayBuffer());
    const headers = (wb.worksheets[0]!.getRow(1).values as string[]).slice(1);
    expect(headers).toContain("Loan type");
    expect(headers).not.toContain("budget_range");
  }, 20_000);
});

describe("history", () => {
  test("setup changes and lead edits are logged with their before and after", async () => {
    await ok((c) => void (c.stages[0]!.label = "Fresh"));
    const last = async () =>
      (await db.select().from(activityLogs).orderBy(desc(activityLogs.id)).limit(1))[0]!;
    const setup = await last();
    expect(setup).toMatchObject({ action: "Setup Changed", userName: "Boss" });
    expect(String(setup.before!.stages)).toStartWith("New, ");
    expect(String(setup.after!.stages)).toStartWith("Fresh, ");
    const config = await ok((c) => void c.fields.push(field("Amount", "money")));
    const id = await made({ priority: "Low" });
    await client(tele).json("PATCH", `/api/leads/${id}`, {
      ...(await lead(id)),
      priority: "High",
      custom: { [named(config, "Amount").key]: 1500 },
    });
    expect(await last()).toMatchObject({
      action: "Lead Edited",
      before: { Priority: "Low", Amount: "" },
      after: { Priority: "High", Amount: "₹1,500" },
    });
  });
});
