// Invoices and company settings (SPEC 9, app.py L3918-4122). Pure rules first, then database work.
import { isInterState, matchState, stateOfGstin } from "@crm/shared/enums";
import { istParts } from "@crm/shared/time";
import { eq, sql } from "drizzle-orm";
import type { z } from "zod";
import type { Tx } from "../../db/client";
import { companies, companySettings, invoices } from "../../db/schema";
import { badRequest, conflict } from "../../lib/errors";
import { currentTenant } from "../../tenancy/context";
import type { invoiceBody } from "./schemas";

/** Injectable clock so numbering can be tested across the 31 March / 1 April boundary. */
export const clock = { now: () => new Date() };

// ---------- Numbering (_next_invoice_no, v2: IST date, exact prefix, one transaction) ----------

/** `{prefix}/{YY}-{YY+1}/` for the Indian financial year (starts 1 April) of an instant, in IST. */
export function invoiceStem(prefix: string | null | undefined, at: Date = clock.now()) {
  const { year, month } = istParts(at);
  const fyStart = month >= 4 ? year : year - 1;
  const fy = `${String(fyStart).slice(-2)}-${String(fyStart + 1).slice(-2)}`;
  return `${prefix || "QL"}/${fy}/`;
}

/** Highest sequence after the last "/" among numbers that start with the stem, plus one, padded to 5. */
export function nextFromExisting(stem: string, existing: string[]) {
  let max = 0;
  for (const no of existing) {
    if (!no.startsWith(stem)) continue;
    const tail = no.slice(no.lastIndexOf("/") + 1).trim();
    if (!/^[+-]?\d+$/.test(tail)) continue; // Python int() on the tail; anything else is skipped
    max = Math.max(max, Number.parseInt(tail, 10));
  }
  return `${stem}${String(max + 1).padStart(5, "0")}`;
}

export async function nextInvoiceNo(tx: Tx, prefix: string | null | undefined, at: Date = clock.now()) {
  const stem = invoiceStem(prefix, at);
  // starts_with is an exact prefix test: "_" and "%" in a prefix are ordinary characters (SPEC C6).
  const rows = await tx
    .select({ no: invoices.invoiceNo })
    .from(invoices)
    .where(sql`starts_with(${invoices.invoiceNo}, ${stem})`);
  return nextFromExisting(
    stem,
    rows.map((r) => r.no),
  );
}

/** Serialises invoice numbering: held until the surrounding transaction ends. */
const NUMBERING_LOCK = 4_202_611; // arbitrary constant key, unique to invoice numbering
export async function lockNumbering(tx: Tx) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${NUMBERING_LOCK})`);
}

export const DUPLICATE_NUMBER = "That invoice number already exists. Please use a different number.";

export function isUniqueViolation(err: unknown): boolean {
  for (let e: unknown = err, i = 0; e && i < 5; i++) {
    if (typeof e === "object" && (e as { code?: unknown }).code === "23505") return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

export async function assertNumberFree(tx: Tx, invoiceNo: string, exceptId?: number) {
  const row = (
    await tx.select({ id: invoices.id }).from(invoices).where(eq(invoices.invoiceNo, invoiceNo))
  )[0];
  if (row && row.id !== exceptId) throw conflict(DUPLICATE_NUMBER);
}

// ---------- Form rules (_read_invoice_form) ----------

export type InvoiceBody = z.infer<typeof invoiceBody>;
export type CleanItem = { itemName: string; code: string; qty: number; rate: number; taxPct: number };

const ITEM_ERROR = "Every invoice item needs valid quantity, rate and tax values.";
const NUMBER_ERROR = "Tax percentages and the amount received must be numbers.";

/** Python float() of a form value; undefined when it is not a finite number. */
function toNumber(v: unknown): number | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v !== "string" || v.trim() === "") return undefined;
  const n = Number(v.trim());
  return Number.isFinite(n) ? n : undefined;
}

/** `float(value or default)`: blank or missing takes the default; anything else must be a number. */
function numberOr(v: unknown, fallback: number): number {
  if (v === null || v === undefined || (typeof v === "string" && v.trim() === "")) return fallback;
  const n = toNumber(v);
  if (n === undefined) throw badRequest(NUMBER_ERROR);
  return n;
}

/** Round to the column's scale so the stored rows and the stored total agree. */
const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;
const fits = (n: number, limit: number) => Math.abs(n) < limit;

/** `home`: the state the company sells from (homeState below). */
export function readInvoiceForm(f: InvoiceBody, keepState = "", home = "") {
  const items: CleanItem[] = [];
  for (const it of f.items) {
    const name = (it.name ?? "").trim();
    if (!name) continue;
    const qty = toNumber(it.qty);
    const rate = toNumber(it.rate);
    const tax = toNumber(it.taxPct);
    if (qty === undefined || rate === undefined || tax === undefined) throw badRequest(ITEM_ERROR);
    if (!fits(qty, 1e11) || !fits(rate, 1e12) || !fits(tax, 1000)) throw badRequest(ITEM_ERROR);
    items.push({
      itemName: name,
      code: (it.code ?? "").trim(),
      qty: round(qty, 3),
      rate: round(rate, 2),
      taxPct: round(tax, 3),
    });
  }
  if (!items.length || !f.billName) throw badRequest("Billing company and at least one item are required.");

  // Shipped within the company's own state: CGST + SGST. To any other: IGST. No state given: within.
  const shipState = matchState(f.shipState, keepState);
  const inter = isInterState(shipState, home);
  let cgst = 0;
  let sgst = 0;
  let igst = 0;
  if (inter) igst = numberOr(f.igstPct, 18);
  else {
    cgst = numberOr(f.cgstPct, 9);
    sgst = numberOr(f.sgstPct, 9);
  }
  const received = numberOr(f.receivedAmount, 0);
  if (!fits(cgst, 1000) || !fits(sgst, 1000) || !fits(igst, 1000) || !fits(received, 1e12))
    throw badRequest(NUMBER_ERROR);
  const headerPct = inter ? igst : cgst + sgst;
  const total = items.reduce((sum, x) => sum + x.qty * x.rate * (1 + headerPct / 100), 0);

  const fields = {
    invoiceNo: f.invoiceNo,
    invoiceDate: f.invoiceDate,
    companyId: f.companyId,
    billName: f.billName,
    billAddress: f.billAddress,
    billGstin: f.billGstin.toUpperCase(),
    billPan: f.billPan.toUpperCase(),
    billWebsite: f.billWebsite,
    shipName: f.shipName,
    shipAddress: f.shipAddress,
    shipGstin: f.shipGstin.toUpperCase(),
    shipPan: f.shipPan.toUpperCase(),
    shipWebsite: f.shipWebsite,
    shipState,
    notes: f.notes,
    terms: f.terms,
    cgstPct: cgst,
    sgstPct: sgst,
    igstPct: igst,
    taxMode: inter ? "INTER" : "INTRA",
    receivedAmount: received,
    totalAmount: total,
    billContactName: f.billContactName,
    billContactEmail: f.billContactEmail,
    billContactPhone: f.billContactPhone,
  };
  return { fields, items };
}

export async function assertCompany(tx: Tx, companyId: number | null) {
  if (companyId === null) return;
  const row = (await tx.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId)))[0];
  if (!row) throw badRequest("Choose a valid company.", { companyId: "Choose a valid company." });
}

// ---------- Summary (computed exactly like invoice_pdf.py) ----------

type SummaryInput = {
  taxMode: string | null;
  cgstPct: number | null;
  sgstPct: number | null;
  igstPct: number | null;
  receivedAmount: number | null;
};

export function invoiceSummary(
  inv: SummaryInput,
  items: Array<{ qty: number; rate: number; taxPct: number }>,
) {
  const inter = String(inv.taxMode ?? "").toUpperCase() === "INTER";
  const lines = items.map((it) => {
    const pretax = (it.qty || 0) * (it.rate || 0);
    return { pretax, amount: pretax * (1 + (it.taxPct || 0) / 100) };
  });
  const taxable = lines.reduce((s, l) => s + l.pretax, 0);
  const cgst = inter ? 0 : (taxable * (inv.cgstPct || 0)) / 100;
  const sgst = inter ? 0 : (taxable * (inv.sgstPct || 0)) / 100;
  const igst = inter ? (taxable * (inv.igstPct || 0)) / 100 : 0;
  const grandTotal = taxable + cgst + sgst + igst;
  const received = inv.receivedAmount || 0;
  const headerPct = inter ? inv.igstPct || 0 : (inv.cgstPct || 0) + (inv.sgstPct || 0);
  return {
    inter,
    taxable,
    cgst,
    sgst,
    igst,
    taxTotal: cgst + sgst + igst,
    grandTotal,
    received,
    balance: grandTotal - received,
    headerPct,
    /** SPEC A1: each PDF line uses its own rate, the totals use the header rate. */
    mixedRates: items.some((it) => (it.taxPct || 0) !== headerPct),
    lineAmounts: lines.map((l) => l.amount),
  };
}

// ---------- Company settings ----------

/** The first company's details. Every other company starts blank, with its own name. */
const PRIMARY_SETTINGS = {
  id: 1,
  name: "QUANTUMLOOP PRIVATE LIMITED",
  addressLines:
    "H.No: 1-4-214/26P, P NO26, Sangamitra Enclave, Sainikpuri Road, Hyderabad, Telangana, 500062",
  website: "www.quantumloop.online",
  gstin: "36AABCQ2756M1Z2",
  pan: "",
  bankName: "",
  ifsc: "",
  accountNo: "",
  bankBranch: "",
  upiId: "",
  defaultTerms: [
    "Quotation valid for 30 days from issue date.",
    "50% advance required to initiate development.",
    "Delivery timelines commence upon receipt of advance payment.",
    "Infrastructure subscriptions are billed annually.",
    "Additional features not listed in this quotation will be charged separately.",
    "Goods/Services once sold will not be taken back.",
    "Subject to Hyderabad jurisdiction only.",
  ].join("\n"),
  defaultNotes: "",
  invoicePrefix: "QL",
};

/** Used until a company sets its own: the first letters of its address. */
export function defaultPrefix() {
  const { isPrimary, slug } = currentTenant();
  return isPrimary
    ? PRIMARY_SETTINGS.invoicePrefix
    : slug
        .replace(/[^a-z]/g, "")
        .slice(0, 3)
        .toUpperCase();
}

/** The single settings row; created with these defaults if it is missing. Bank, PAN and UPI details
 * are entered in Settings (they are not kept in this public repository). */
export async function getSettings(tx: Tx) {
  const row = (await tx.select().from(companySettings).where(eq(companySettings.id, 1)))[0];
  if (row) return row;
  const company = currentTenant();
  const defaults = company.isPrimary
    ? PRIMARY_SETTINGS
    : { id: 1, name: company.name, invoicePrefix: defaultPrefix() };
  await tx.insert(companySettings).values(defaults).onConflictDoNothing();
  return (await tx.select().from(companySettings).where(eq(companySettings.id, 1)))[0]!;
}

/**
 * The state the company sells from, which decides between CGST + SGST and IGST: the one its GSTIN was
 * registered in. Until a GSTIN is entered it is not known (and nothing is treated as crossing a state
 * line), except for the first company, whose invoices have always been made out from Telangana.
 */
export const homeState = (s: Pick<typeof companySettings.$inferSelect, "gstin">) =>
  stateOfGstin(s.gstin) || (currentTenant().isPrimary ? "Telangana" : "");

/** Every text column as a string (null → ""), for forms and the PDF payload. */
export function settingsView(s: typeof companySettings.$inferSelect) {
  return {
    name: s.name ?? "",
    addressLines: s.addressLines ?? "",
    website: s.website ?? "",
    gstin: s.gstin ?? "",
    pan: s.pan ?? "",
    bankName: s.bankName ?? "",
    ifsc: s.ifsc ?? "",
    accountNo: s.accountNo ?? "",
    bankBranch: s.bankBranch ?? "",
    upiId: s.upiId ?? "",
    defaultTerms: s.defaultTerms ?? "",
    defaultNotes: s.defaultNotes ?? "",
    invoicePrefix: s.invoicePrefix || defaultPrefix(),
    homeState: homeState(s),
  };
}

// ---------- PDF payload (SPEC 11) ----------

type InvoiceRow = typeof invoices.$inferSelect;

/** Python str.splitlines(): \r\n, \r and \n end a line; no trailing empty entry. */
export function splitLines(text: string) {
  if (!text) return [];
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

export function pdfPayload(
  inv: InvoiceRow,
  items: Array<{ itemName: string; code: string | null; qty: number; rate: number; taxPct: number }>,
  settings: ReturnType<typeof settingsView>,
) {
  const bill = {
    name: inv.billName ?? "",
    address_lines: inv.billAddress ?? "",
    gstin: inv.billGstin ?? "",
    pan: inv.billPan ?? "",
    website: inv.billWebsite ?? "",
  };
  const ship = {
    name: inv.shipName || bill.name,
    address_lines: inv.shipAddress || bill.address_lines,
    gstin: inv.shipGstin || bill.gstin,
    pan: inv.shipPan || bill.pan,
    website: inv.shipWebsite || bill.website,
    state: inv.shipState ?? "",
  };
  return {
    company: {
      name: settings.name,
      address_lines: settings.addressLines,
      gstin: settings.gstin,
      pan: settings.pan,
      website: settings.website,
    },
    bill_to: bill,
    ship_to: ship,
    invoice_no: inv.invoiceNo,
    date_str: inv.invoiceDate ?? "",
    items: items.map((it) => ({
      name: it.itemName,
      code: it.code ?? "",
      qty: it.qty,
      rate: it.rate,
      tax_pct: it.taxPct,
    })),
    notes: inv.notes ?? "",
    terms: splitLines(inv.terms ?? ""),
    bank: {
      name: settings.bankName,
      ifsc: settings.ifsc,
      account_no: settings.accountNo,
      bank: settings.bankBranch,
      upi_id: settings.upiId,
    },
    cgst_pct: inv.cgstPct ?? 0,
    sgst_pct: inv.sgstPct ?? 0,
    igst_pct: inv.igstPct ?? 0,
    tax_mode: inv.taxMode || "INTRA",
    ship_state: inv.shipState ?? "",
    received_amount: inv.receivedAmount ?? 0,
  };
}

export const pdfFileName = (invoiceNo: string) => `invoice_${invoiceNo.replaceAll("/", "-")}.pdf`;
