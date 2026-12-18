import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { stateOfGstin } from "@crm/shared/enums";
import { istToDate } from "@crm/shared/time";
import { and, eq } from "drizzle-orm";
import { db } from "../../db/client";
import { activityLogs, companies, invoices } from "../../db/schema";
import { client, makeUser, resetDb, type TestUser } from "../../test/helpers";
import { invoiceBody } from "./schemas";
import { clock, invoiceStem, nextFromExisting, readInvoiceForm, splitLines } from "./service";

beforeEach(resetDb);
const realNow = clock.now;
afterEach(() => {
  clock.now = realNow;
});

const at = (date: string, time: string) => {
  const d = istToDate(date, time);
  clock.now = () => d;
};

function body(extra: Record<string, unknown> = {}) {
  return {
    invoiceNo: "",
    invoiceDate: "26/11/2026 4:10 PM",
    billName: "Acme Traders",
    items: [{ name: "Website", code: "998314", qty: 1, rate: 15000, taxPct: 18 }],
    ...extra,
  };
}

const create = (m: TestUser, extra: Record<string, unknown> = {}) =>
  client(m).json<{ id: number; invoiceNo: string; message: string }>("POST", "/api/invoices", body(extra));

const detail = (m: TestUser, id: number) => client(m).json("GET", `/api/invoices/${id}`);

async function setPrefix(m: TestUser, prefix: string) {
  const { settings } = await client(m).json("GET", "/api/settings/company");
  await client(m).json("PUT", "/api/settings/company", { ...settings, invoicePrefix: prefix });
}

describe("numbering (SPEC 9, C5, C6)", () => {
  test("financial year flips at midnight IST on 1 April, not UTC", () => {
    expect(invoiceStem("QL", istToDate("2027-03-31", "23:59:59"))).toBe("QL/26-27/");
    // 00:00 IST on 1 April is still 31 March in UTC.
    expect(invoiceStem("QL", istToDate("2027-04-01", "00:00:00"))).toBe("QL/27-28/");
    expect(invoiceStem("", istToDate("2026-11-26", "12:00"))).toBe("QL/26-27/");
    expect(invoiceStem("ABC", istToDate("2100-01-15", "12:00"))).toBe("ABC/99-00/");
  });

  test("sequence takes the highest tail and skips unparsable ones", () => {
    expect(nextFromExisting("QL/26-27/", [])).toBe("QL/26-27/00001");
    expect(
      nextFromExisting("QL/26-27/", ["QL/26-27/00002", "QL/26-27/00009", "QL/26-27/x", "QL/25-26/00050"]),
    ).toBe("QL/26-27/00010");
    expect(nextFromExisting("QL/26-27/", ["QL/26-27/123456"])).toBe("QL/26-27/123457");
  });

  test("next number across the 31 March / 1 April boundary, through the API", async () => {
    const m = await makeUser("manager");
    at("2027-03-31", "23:59:00");
    expect((await client(m).json("GET", "/api/invoices/next-number")).invoiceNo).toBe("QL/26-27/00001");
    expect((await create(m)).invoiceNo).toBe("QL/26-27/00001");
    expect((await create(m)).invoiceNo).toBe("QL/26-27/00002");
    at("2027-04-01", "00:00:30");
    expect((await client(m).json("GET", "/api/invoices/next-number")).invoiceNo).toBe("QL/27-28/00001");
    expect((await create(m)).invoiceNo).toBe("QL/27-28/00001");
  });

  test("ignores other prefixes, and _ or % in a prefix are not wildcards", async () => {
    const m = await makeUser("manager");
    at("2026-11-26", "10:00");
    await create(m, { invoiceNo: "QL/26-27/00007" });
    await create(m, { invoiceNo: "QX/26-27/00040" });
    await create(m, { invoiceNo: "QABC/26-27/00050" });
    expect((await create(m)).invoiceNo).toBe("QL/26-27/00008");

    await setPrefix(m, "q_");
    expect((await client(m).json("GET", "/api/invoices/next-number")).invoiceNo).toBe("Q_/26-27/00001");
    expect((await create(m)).invoiceNo).toBe("Q_/26-27/00001");
    expect((await create(m)).invoiceNo).toBe("Q_/26-27/00002");

    await setPrefix(m, "Q%");
    expect((await create(m)).invoiceNo).toBe("Q%/26-27/00001");
  });

  test("parallel saves get distinct consecutive numbers", async () => {
    const m = await makeUser("manager");
    at("2026-11-26", "10:00");
    const made = await Promise.all(Array.from({ length: 6 }, () => create(m)));
    expect(made.map((r) => r.invoiceNo).sort()).toEqual([1, 2, 3, 4, 5, 6].map((n) => `QL/26-27/0000${n}`));
  });

  test("a duplicate number is refused with the Flask message, on create and edit", async () => {
    const m = await makeUser("manager");
    await create(m, { invoiceNo: "QL/26-27/00001" });
    const second = await create(m, { invoiceNo: "QL/26-27/00002" });
    const res = await client(m).post("/api/invoices", body({ invoiceNo: "QL/26-27/00001" }));
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toBe(
      "That invoice number already exists. Please use a different number.",
    );
    const edit = await client(m).patch(`/api/invoices/${second.id}`, body({ invoiceNo: "QL/26-27/00001" }));
    expect(edit.status).toBe(409);
    // A blank number on edit keeps the old one.
    const kept = await client(m).json("PATCH", `/api/invoices/${second.id}`, body({ invoiceNo: "" }));
    expect(kept.invoiceNo).toBe("QL/26-27/00002");
  });
});

describe("form rules (_read_invoice_form)", () => {
  test("Telangana and no state are INTRA with 9 + 9 defaults; other states INTER with 18", async () => {
    const m = await makeUser("manager");
    const none = await detail(m, (await create(m)).id);
    expect(none.invoice).toMatchObject({
      taxMode: "INTRA",
      cgstPct: 9,
      sgstPct: 9,
      igstPct: 0,
      shipState: "",
      receivedAmount: 0,
    });

    const tg = await detail(
      m,
      (await create(m, { shipState: "  telangana ", cgstPct: "6", sgstPct: "", igstPct: 12 })).id,
    );
    expect(tg.invoice).toMatchObject({
      taxMode: "INTRA",
      cgstPct: 6,
      sgstPct: 9,
      igstPct: 0,
      shipState: "Telangana",
    });

    const ka = await detail(m, (await create(m, { shipState: "KARNATAKA", cgstPct: 9, sgstPct: 9 })).id);
    expect(ka.invoice).toMatchObject({
      taxMode: "INTER",
      cgstPct: 0,
      sgstPct: 0,
      igstPct: 18,
      shipState: "Karnataka",
    });

    const zero = await detail(m, (await create(m, { shipState: "Goa", igstPct: "0" })).id);
    expect(zero.invoice).toMatchObject({ taxMode: "INTER", igstPct: 0 });

    // An unlisted state is dropped on create (and so the invoice is INTRA).
    const odd = await detail(m, (await create(m, { shipState: "Atlantis" })).id);
    expect(odd.invoice).toMatchObject({ taxMode: "INTRA", shipState: "" });
  });

  test("the company's own state is the one its GSTIN names, and decides the tax", async () => {
    const m = await makeUser("manager");
    const settings = async () => (await client(m).json("GET", "/api/settings/company")).settings;
    const mode = async (shipState: string) =>
      (await detail(m, (await create(m, { shipState })).id)).invoice.taxMode;
    // The first company's GSTIN is a Telangana one.
    expect((await settings()).homeState).toBe("Telangana");
    expect((await client(m).json("GET", "/api/invoices/next-number")).homeState).toBe("Telangana");

    // A company registered in Maharashtra: sales there are within the state, Telangana is another.
    await client(m).json("PUT", "/api/settings/company", { ...(await settings()), gstin: "27aabcu9603r1zm" });
    expect((await settings()).homeState).toBe("Maharashtra");
    expect(await mode("Maharashtra")).toBe("INTRA");
    expect(await mode("Telangana")).toBe("INTER");
    expect(await mode("Outside India")).toBe("INTER");
    expect(await mode("")).toBe("INTRA");
    const { id } = await create(m, { shipState: "Maharashtra" });
    expect((await detail(m, id)).homeState).toBe("Maharashtra");
    await client(m).json("PATCH", `/api/invoices/${id}`, body({ shipState: "Goa" }));
    expect((await detail(m, id)).invoice).toMatchObject({ taxMode: "INTER", igstPct: 18, cgstPct: 0 });

    // What the rule is made of.
    expect(stateOfGstin("37ABCDE1234F1Z5")).toBe("Andhra Pradesh");
    expect(stateOfGstin(" 99ABCDE1234F1Z5")).toBe("");
    expect(stateOfGstin(null)).toBe("");
    const form = (shipState: string, home: string) =>
      readInvoiceForm(invoiceBody.parse(body({ shipState })), "", home).fields.taxMode;
    expect(form("Kerala", "Kerala")).toBe("INTRA");
    expect(form("Kerala", "Karnataka")).toBe("INTER");
    // A company that has entered no GSTIN: its state is not known, so nothing is called inter-State.
    expect(form("Kerala", "")).toBe("INTRA");
  });

  test("an unlisted legacy ship state survives an edit only if unchanged", async () => {
    const m = await makeUser("manager");
    const { id } = await create(m);
    await db.update(invoices).set({ shipState: "Telengana" }).where(eq(invoices.id, id));
    const kept = await client(m).json("PATCH", `/api/invoices/${id}`, body({ shipState: "Telengana" }));
    expect(kept.id).toBe(id);
    const d = await detail(m, id);
    expect(d.invoice.shipState).toBe("Telengana");
    expect(d.invoice.taxMode).toBe("INTER"); // not literally "telangana", as in Flask
    expect(d.legacyShipState).toBe(true);
    await client(m).json("PATCH", `/api/invoices/${id}`, body({ shipState: "Telenganaa" }));
    expect((await detail(m, id)).invoice.shipState).toBe("");
  });

  test("total uses the header rate, unrounded; the summary matches the PDF maths", async () => {
    const m = await makeUser("manager");
    const items = [
      { name: "Design", code: "", qty: "2", rate: "1250.50", taxPct: "18" },
      { name: "  ", qty: "x", rate: "", taxPct: "" }, // blank name: dropped before validation
      { name: "Hosting", code: "998315", qty: 3, rate: 999.99, taxPct: 5 },
    ];
    const { id } = await create(m, { items, receivedAmount: "1000", shipState: "Telangana" });
    const d = await detail(m, id);
    const taxable = 2 * 1250.5 + 3 * 999.99;
    expect(d.items).toHaveLength(2);
    expect(d.invoice.totalAmount).toBeCloseTo(taxable * 1.18, 2);
    expect(d.summary.taxable).toBeCloseTo(taxable, 6);
    expect(d.summary.cgst).toBeCloseTo(taxable * 0.09, 6);
    expect(d.summary.sgst).toBeCloseTo(taxable * 0.09, 6);
    expect(d.summary.grandTotal).toBeCloseTo(taxable * 1.18, 6);
    expect(d.summary.balance).toBeCloseTo(taxable * 1.18 - 1000, 6);
    expect(d.summary.mixedRates).toBe(true);
    // Each line keeps its own rate, as the PDF prints it (SPEC A1).
    expect(d.items[1].amount).toBeCloseTo(3 * 999.99 * 1.05, 6);

    const inter = await detail(m, (await create(m, { items, shipState: "Delhi", igstPct: 12 })).id);
    expect(inter.invoice.totalAmount).toBeCloseTo(taxable * 1.12, 2);
    expect(inter.summary).toMatchObject({ inter: true, cgst: 0, sgst: 0 });
    expect(inter.summary.igst).toBeCloseTo(taxable * 0.12, 6);
  });

  test("validation messages follow Flask", async () => {
    const m = await makeUser("manager");
    const post = async (extra: Record<string, unknown>) => {
      const res = await client(m).post("/api/invoices", body(extra));
      return { status: res.status, message: (await res.json()).error?.message };
    };
    expect(await post({ items: [{ name: "A", qty: "", rate: 1, taxPct: 18 }] })).toEqual({
      status: 400,
      message: "Every invoice item needs valid quantity, rate and tax values.",
    });
    expect(await post({ items: [{ name: "", qty: 1, rate: 1, taxPct: 1 }] })).toEqual({
      status: 400,
      message: "Billing company and at least one item are required.",
    });
    expect(await post({ billName: "  " })).toEqual({
      status: 400,
      message: "Billing company and at least one item are required.",
    });
    expect(await post({ receivedAmount: "abc" })).toEqual({
      status: 400,
      message: "Tax percentages and the amount received must be numbers.",
    });
    expect((await post({ companyId: 999 })).status).toBe(400);
  });

  test("GSTIN and PAN are uppercased; activity strings match Flask", async () => {
    const m = await makeUser("manager");
    const { id, invoiceNo, message } = await create(m, {
      billGstin: "36aabcq2756m1z2",
      billPan: "aabcq",
      shipGstin: "x1",
      shipPan: "p",
    });
    expect(message).toBe(`Invoice ${invoiceNo} created.`);
    const d = await detail(m, id);
    expect(d.invoice).toMatchObject({
      billGstin: "36AABCQ2756M1Z2",
      billPan: "AABCQ",
      shipGstin: "X1",
      shipPan: "P",
    });
    await client(m).json("PATCH", `/api/invoices/${id}`, body({ billName: "Acme Two" }));
    await client(m).json("DELETE", `/api/invoices/${id}`);
    const logs = await db
      .select({ action: activityLogs.action, label: activityLogs.entityLabel, details: activityLogs.details })
      .from(activityLogs)
      .where(and(eq(activityLogs.entityType, "invoice"), eq(activityLogs.entityId, id)))
      .orderBy(activityLogs.id);
    expect(logs).toEqual([
      { action: "Invoice Created", label: invoiceNo, details: "Acme Traders" },
      { action: "Invoice Updated", label: invoiceNo, details: "Acme Two" },
      { action: "Invoice Deleted", label: invoiceNo, details: "" },
    ]);
    expect((await client(m).get(`/api/invoices/${id}`)).status).toBe(404);
  });

  test("bill-to is a snapshot: editing the company later does not change the invoice", async () => {
    const m = await makeUser("manager");
    const [co] = await db
      .insert(companies)
      .values({ name: "Snap Co", gstin: "OLDGST", billingAddress: "Old road" })
      .returning();
    const { id } = await create(m, {
      companyId: co!.id,
      billName: "Snap Co",
      billGstin: "OLDGST",
      billAddress: "Old road",
    });
    await client(m).json("PATCH", `/api/companies/${co!.id}`, {
      name: "Snap Co Renamed",
      gstin: "NEWGST",
      billingAddress: "New road",
    });
    const d = await detail(m, id);
    expect(d.invoice).toMatchObject({
      billName: "Snap Co",
      billGstin: "OLDGST",
      billAddress: "Old road",
      companyId: co!.id,
    });
    expect(d.invoice.companyName).toBe("Snap Co Renamed");
    const list = await client(m).json("GET", "/api/invoices?q=renamed");
    expect(list.items.map((i: { id: number }) => i.id)).toEqual([id]);
  });
});

describe("access and PDF", () => {
  test("manager only", async () => {
    const tele = await makeUser("telecaller");
    const field = await makeUser("field_sales");
    for (const u of [tele, field]) {
      expect((await client(u).get("/api/invoices")).status).toBe(403);
      expect((await client(u).get("/api/invoices/next-number")).status).toBe(403);
      expect((await client(u).post("/api/invoices", body())).status).toBe(403);
      expect((await client(u).get("/api/settings/company")).status).toBe(403);
      expect((await client(u).put("/api/settings/company", { name: "X" })).status).toBe(403);
    }
  });

  test("settings: uppercased fields, default prefix, logged", async () => {
    const m = await makeUser("manager");
    const { settings } = await client(m).json("GET", "/api/settings/company");
    expect(settings.invoicePrefix).toBe("QL");
    const saved = await client(m).json("PUT", "/api/settings/company", {
      ...settings,
      gstin: "36abc",
      pan: "abc",
      ifsc: "idib0",
      invoicePrefix: "  ",
    });
    expect(saved.message).toBe("Company invoice settings saved.");
    expect(saved.settings).toMatchObject({ gstin: "36ABC", pan: "ABC", ifsc: "IDIB0", invoicePrefix: "QL" });
    const log = await db
      .select()
      .from(activityLogs)
      .where(eq(activityLogs.action, "Company Settings Updated"));
    expect(log).toHaveLength(1);
  });

  test("staff with the invoice settings may change everything there but the company name", async () => {
    const m = await makeUser("manager");
    const t = await makeUser("telecaller");
    const made = await client(m).json("POST", "/api/roles", {
      name: "Accounts",
      level: "telecaller",
      modules: ["invoices", "invoice_settings"],
    });
    await client(m).json("PUT", `/api/roles/users/${t.id}`, { roleIds: [made.role.id] });
    const { settings } = await client(t).json("GET", "/api/settings/company");
    const save = async (change: object) =>
      (await client(t).put("/api/settings/company", { ...settings, ...change })).status;
    expect(await save({ bankName: "Indian Bank" })).toBe(200);
    expect(await save({ name: "Mine" })).toBe(403);
  });

  test("terms split into lines like Python splitlines", () => {
    expect(splitLines("")).toEqual([]);
    expect(splitLines("a\r\nb\n\nc\n")).toEqual(["a", "b", "", "c"]);
  });

  test("PDF is a real PDF with the Flask file name", async () => {
    const m = await makeUser("manager");
    const { id, invoiceNo } = await create(m, {
      invoiceNo: "QL/26-27/00042",
      shipState: "Karnataka",
      terms: "Pay in 15 days\r\nThank you",
    });
    const res = await client(m).get(`/api/invoices/${id}/pdf`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toContain(
      'attachment; filename="invoice_QL-26-27-00042.pdf"',
    );
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe("%PDF");
    const inline = await client(m).get(`/api/invoices/${id}/pdf?inline=1`);
    expect(inline.headers.get("content-disposition")).toStartWith("inline;");
    const logs = await db.select().from(activityLogs).where(eq(activityLogs.action, "Invoice Downloaded"));
    expect(logs[0]?.entityLabel).toBe(invoiceNo);
  }, 30_000);
});
