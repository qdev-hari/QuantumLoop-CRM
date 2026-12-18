// Invoice maths for the form's live summary. Mirrors apps/api/src/modules/invoices/service.ts
// (readInvoiceForm + invoiceSummary), which mirror app.py _read_invoice_form and invoice_pdf.py.
import { isInterState } from "@crm/shared/enums";
import { inr } from "@/lib/utils";

export const money = (n: number | null | undefined) => inr.format(Number.isFinite(n ?? 0) ? (n ?? 0) : 0);

/** A percentage as the PDF prints it: 9, 18, 2.5 (Python's {:g}). */
export const pct = (n: number) => `${Number.parseFloat(n.toFixed(3))}%`;

/** Python float() of a typed value, or undefined. */
export function parseNum(v: string | number | null | undefined): number | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (v === null || v === undefined || v.trim() === "") return undefined;
  const n = Number(v.trim());
  return Number.isFinite(n) ? n : undefined;
}

type Line = { name: string; qty: string; rate: string; taxPct: string };

/**
 * The figures the server will store and the PDF will print, from the form as typed. `homeState` is the
 * state the company sells from: shipping to another one is inter-State (IGST), otherwise CGST + SGST.
 */
export function liveSummary(
  form: {
    shipState: string;
    cgstPct: string;
    sgstPct: string;
    igstPct: string;
    receivedAmount: string;
    items: Line[];
  },
  homeState: string,
) {
  const inter = isInterState(form.shipState, homeState);
  // Blank header rates take the server defaults (`float(value or 9)`).
  const cgstPct = inter ? 0 : (parseNum(form.cgstPct) ?? 9);
  const sgstPct = inter ? 0 : (parseNum(form.sgstPct) ?? 9);
  const igstPct = inter ? (parseNum(form.igstPct) ?? 18) : 0;
  const headerPct = inter ? igstPct : cgstPct + sgstPct;
  const lines = form.items
    .filter((it) => it.name.trim())
    .map((it) => {
      const qty = parseNum(it.qty) ?? 0;
      const rate = parseNum(it.rate) ?? 0;
      const tax = parseNum(it.taxPct) ?? 0;
      return { pretax: qty * rate, tax };
    });
  const taxable = lines.reduce((s, l) => s + l.pretax, 0);
  const cgst = (taxable * cgstPct) / 100;
  const sgst = (taxable * sgstPct) / 100;
  const igst = (taxable * igstPct) / 100;
  // total_amount = Σ qty × rate × (1 + header % / 100); identical to taxable + taxes.
  const total = lines.reduce((s, l) => s + l.pretax * (1 + headerPct / 100), 0);
  const received = parseNum(form.receivedAmount) ?? 0;
  return {
    inter,
    cgstPct,
    sgstPct,
    igstPct,
    headerPct,
    taxable,
    cgst,
    sgst,
    igst,
    total,
    received,
    balance: total - received,
    mixedRates: lines.some((l) => l.tax !== headerPct),
  };
}

/** A line's amount as the PDF prints it: with the line's own tax %. */
export function lineAmount(it: Line) {
  const qty = parseNum(it.qty) ?? 0;
  const rate = parseNum(it.rate) ?? 0;
  const tax = parseNum(it.taxPct) ?? 0;
  return qty * rate * (1 + tax / 100);
}

/** Today in IST as `DD/MM/YYYY h:mm AM` (the Flask form default), with plain spaces only. */
export function defaultInvoiceDate(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  ) as Record<string, string>;
  const h24 = Number(parts.hour) % 24;
  const h12 = h24 % 12 || 12;
  return `${parts.day}/${parts.month}/${parts.year} ${h12}:${parts.minute} ${h24 < 12 ? "AM" : "PM"}`;
}

export const shortCreated = (iso: string) =>
  new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date(iso));

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * An invoice's date for a list. It is kept as it was typed (and printed that way); the usual
 * `DD/MM/YYYY h:mm AM` becomes `19 Oct 2026`, and anything else is shown as it is.
 */
export function listDate(typed: string | null | undefined) {
  const m = /^\s*(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/.exec(typed ?? "");
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  if (!m || !month || Number(m[1]) < 1 || Number(m[1]) > 31) return typed ?? "";
  return `${Number(m[1])} ${month} ${m[3]}`;
}
