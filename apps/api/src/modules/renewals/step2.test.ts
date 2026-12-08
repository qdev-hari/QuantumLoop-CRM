import { beforeEach, describe, expect, test } from "bun:test";
import { addDays, todayIst } from "@crm/shared/time";
import { db } from "../../db/client";
import { companies, renewalCycles, renewalServices } from "../../db/schema";
import { client, makeUser, resetDb, type TestUser } from "../../test/helpers";
import { readCycle, readDate } from "./import";

beforeEach(resetDb);

const today = todayIst();
const company = async (name = "Acme Traders") =>
  (await db.insert(companies).values({ name }).returning())[0]!.id;
const add = async (m: TestUser, companyId: number, over: Record<string, unknown> = {}) =>
  (
    await client(m).json("POST", "/api/renewals", {
      companyId,
      type: "domain",
      name: "acme.in",
      cycleMonths: 12,
      nextDue: addDays(today, 20),
      clientPrice: 1180,
      ...over,
    })
  ).renewal;

const csv = (lines: string[]) => {
  const form = new FormData();
  form.set("file", new File([lines.join("\n")], "renewals.csv", { type: "text/csv" }));
  return form;
};
const HEAD =
  "client,type,service,vendor,quantity,renews,next_renewal_date,client_price,our_cost,owner,auto_renew,notes";

describe("reading a spreadsheet", () => {
  test("dates and cycles in the forms people type", () => {
    expect(readDate("2027-03-15")).toBe("2027-03-15");
    expect(readDate("15-03-2027")).toBe("2027-03-15");
    expect(readDate("5/3/2027")).toBe("2027-03-05");
    expect(readDate("31-02-2027")).toBeNull();
    expect(readDate("March")).toBeNull();
    expect(readCycle("")).toBe(12);
    expect(readCycle("Yearly")).toBe(12);
    expect(readCycle("monthly")).toBe(1);
    expect(readCycle("2 years")).toBe(24);
    expect(readCycle("every 3 months")).toBe(3);
    expect(readCycle("5 months")).toBeNull();
  });

  test("check first, then import; bad rows are explained and skipped", async () => {
    const m = await makeUser("manager", "Meena");
    await makeUser("telecaller", "Arun");
    await company("Acme Traders");
    const file = () =>
      csv([
        HEAD,
        "acme traders,Domain,acme.in,ResellerClub,1,Yearly,15-03-2027,1500,900,,no,",
        'Acme Traders,email,"Workspace, acme.in",Google,8,monthly,2027-01-15,"2,400",1900,arun,yes,8 mailboxes',
        "Zen Clinic,AMC,Website AMC,,,,2027-06-01,24000,,,,",
        "Acme Traders,Yacht,boat,,,,2027-01-01,1,,,,",
        "Acme Traders,Domain,nodate.in,,,,soon,1,,,,",
        ",Domain,noclient.in,,,,2027-01-01,1,,,,",
        "Acme Traders,Domain,ACME.IN,,,,2027-01-01,1,,,,",
        "Acme Traders,Hosting,site,,,,2027-01-01,1,,Nobody,,",
      ]);

    // The check writes nothing.
    const check = await client(m).json("POST", "/api/renewals/import", file());
    expect(check.imported).toBe(0);
    expect(await db.select().from(renewalServices)).toHaveLength(0);
    expect(check.summary).toMatchObject({ total: 8, valid: 2, invalid: 6, newCompanies: ["Zen Clinic"] });
    const errors = check.rows.map((r: { line: number; error: string | null }) => [r.line, r.error]);
    expect(errors[0]).toEqual([2, null]);
    expect(errors[1]).toEqual([3, null]);
    expect(errors[2]![1]).toBe('"Zen Clinic" is not a saved company.');
    expect(errors[3]![1]).toContain('Type "Yacht"');
    expect(errors[4]![1]).toContain("next renewal date");
    expect(errors[5]![1]).toBe("The client is missing.");
    expect(errors[6]![1]).toBe("The same service appears earlier in this file.");
    expect(errors[7]![1]).toBe('No employee is called "Nobody".');

    // Import, creating the missing company.
    const go = file();
    go.set("commit", "1");
    go.set("createCompanies", "1");
    const done = await client(m).json("POST", "/api/renewals/import", go);
    expect(done.imported).toBe(3);
    const saved = await db.select().from(renewalServices);
    expect(saved.map((s) => s.name).sort()).toEqual(["Website AMC", "Workspace, acme.in", "acme.in"]);
    const mail = saved.find((s) => s.type === "email")!;
    expect(mail).toMatchObject({
      quantity: 8,
      cycleMonths: 1,
      nextDue: "2027-01-15",
      clientPrice: 2400,
      vendorCost: 1900,
      vendorAutoRenew: true,
    });
    expect(await db.select().from(renewalCycles)).toHaveLength(3);
    expect((await db.select().from(companies)).map((c) => c.name).sort()).toEqual([
      "Acme Traders",
      "Zen Clinic",
    ]);

    // The same file again: everything is already there.
    const again = file();
    again.set("commit", "1");
    again.set("createCompanies", "1");
    expect((await client(m).json("POST", "/api/renewals/import", again)).imported).toBe(0);
    expect(await db.select().from(renewalServices)).toHaveLength(3);
  });

  test("other headings are understood; empty and wrong files are refused", async () => {
    const m = await makeUser("manager");
    await company();
    const alt = csv([
      "Company Name,Type,Domain,Expiry Date,Amount",
      "Acme Traders,domain,alt.in,01/04/2027,999",
    ]);
    alt.set("commit", "1");
    expect((await client(m).json("POST", "/api/renewals/import", alt)).imported).toBe(1);
    expect((await db.select().from(renewalServices))[0]).toMatchObject({
      name: "alt.in",
      nextDue: "2027-04-01",
      clientPrice: 999,
    });
    expect((await client(m).post("/api/renewals/import", csv([HEAD]))).status).toBe(400);
    expect((await client(m).post("/api/renewals/import", new FormData())).status).toBe(400);
    const template = await client(m).get("/api/renewals/import-template");
    expect(template.status).toBe(200);
    expect(template.headers.get("content-type")).toContain("spreadsheetml");
    // Building the template loads the spreadsheet library on first use, which is slow from cold.
  }, 30_000);
});

describe("invoices", () => {
  const invoice = (renewalId: number | null, companyId: number, received: number) => ({
    invoiceNo: "",
    invoiceDate: today,
    companyId,
    billName: "Acme Traders",
    receivedAmount: received,
    cgstPct: 9,
    sgstPct: 9,
    igstPct: 18,
    items: [{ name: "Domain renewal: acme.in", qty: 1, rate: 1000, taxPct: 18 }],
    ...(renewalId ? { renewalId } : {}),
  });

  test("an invoice started from a renewal moves it to Invoice sent, then Paid when settled", async () => {
    const m = await makeUser("manager");
    const c = await company();
    const r = await add(m, c);
    const other = await add(m, c, { name: "other.in" });

    const made = await client(m).json("POST", "/api/invoices", invoice(r.id, c, 0));
    let detail = await client(m).json("GET", `/api/renewals/${r.id}`);
    expect(detail.renewal.cycle).toMatchObject({
      status: "invoiced",
      invoiceId: made.id,
      invoiceNo: made.invoiceNo,
    });
    expect(detail.events[0].body).toBe(`Invoice ${made.invoiceNo} created`);
    // An invoice with no renewal attached touches nothing.
    await client(m).json("POST", "/api/invoices", invoice(null, c, 0));
    expect((await client(m).json("GET", `/api/renewals/${other.id}`)).renewal.cycle.status).toBe("upcoming");

    // Part paid: still Invoice sent. Paid in full: Paid.
    await client(m).json("PATCH", `/api/invoices/${made.id}`, {
      ...invoice(null, c, 500),
      invoiceNo: made.invoiceNo,
    });
    expect((await client(m).json("GET", `/api/renewals/${r.id}`)).renewal.cycle.status).toBe("invoiced");
    await client(m).json("PATCH", `/api/invoices/${made.id}`, {
      ...invoice(null, c, 1180),
      invoiceNo: made.invoiceNo,
    });
    detail = await client(m).json("GET", `/api/renewals/${r.id}`);
    expect(detail.renewal.cycle.status).toBe("paid");
    expect(detail.events[0].body).toBe(`Invoice ${made.invoiceNo} paid in full`);

    // Renewing is still a person's step, and the next renewal starts without an invoice.
    const next = await client(m).json("POST", `/api/renewals/${r.id}/renew`);
    expect(next.renewal.cycle).toMatchObject({ status: "upcoming", invoiceId: null });
    // Deleting the invoice leaves the renewal history intact.
    await client(m).json("DELETE", `/api/invoices/${made.id}`);
    expect((await client(m).json("GET", `/api/renewals/${r.id}`)).cycles).toHaveLength(2);
  });
});

describe("needing attention", () => {
  test("overdue and the next two weeks; owners see their own, managers see all", async () => {
    const m = await makeUser("manager", "Meena");
    const acc = await makeUser("telecaller", "Arun");
    const roles = (await client(m).json("GET", "/api/roles")).roles;
    await client(m).json("PUT", `/api/roles/users/${acc.id}`, {
      roleIds: [roles.find((r: { name: string }) => r.name === "Accountant").id],
    });
    const c = await company();
    await add(m, c, { name: "late.in", nextDue: addDays(today, -3) });
    await add(m, c, { name: "soon.in", nextDue: addDays(today, 14), ownerId: acc.id });
    await add(m, c, { name: "far.in", nextDue: addDays(today, 15) });
    const paused = await add(m, c, { name: "paused.in", nextDue: today });
    await client(m).json("PATCH", `/api/renewals/${paused.id}`, { ...paused, status: "paused" });

    const all = await client(m).json("GET", "/api/renewals/attention");
    expect(all.items.map((i: { name: string }) => i.name)).toEqual(["late.in", "soon.in"]);
    expect(all.total).toBe(2);
    const mine = await client(acc).json("GET", "/api/renewals/attention");
    expect(mine.items.map((i: { name: string }) => i.name)).toEqual(["soon.in"]);
  });
});
