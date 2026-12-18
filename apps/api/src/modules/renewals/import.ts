// Bulk load of the renewals register from a spreadsheet: read every row, say what is wrong with
// each, and only write when asked to (the screen shows the check first).

import {
  RENEWAL_CYCLE_MONTHS,
  RENEWAL_CYCLES,
  RENEWAL_TYPE_KEYS,
  RENEWAL_TYPES,
  renewalCycleLabel,
} from "@crm/shared/renewals";
import { isIsoDate } from "@crm/shared/time";
import { db } from "../../db/client";
import { companies, renewalCycles, renewalEvents, renewalServices, users } from "../../db/schema";
import { logActivity } from "../../lib/audit";
import type { CurrentUser } from "../../lib/context";
import { badRequest } from "../../lib/errors";
import { transaction } from "../../lib/tx";
import { newCompanyStatus } from "../customize/service";

export const IMPORT_MAX_ROWS = 2000;
export const IMPORT_COLUMNS = [
  "client",
  "type",
  "service",
  "vendor",
  "quantity",
  "renews",
  "next_renewal_date",
  "client_price",
  "our_cost",
  "owner",
  "auto_renew",
  "notes",
] as const;

// Other headings people use for the same column.
const ALIASES: Record<string, (typeof IMPORT_COLUMNS)[number]> = {
  company: "client",
  "client name": "client",
  "company name": "client",
  name: "service",
  domain: "service",
  "service name": "service",
  qty: "quantity",
  cycle: "renews",
  "billing cycle": "renews",
  "next renewal": "next_renewal_date",
  "renewal date": "next_renewal_date",
  "expiry date": "next_renewal_date",
  "due date": "next_renewal_date",
  price: "client_price",
  amount: "client_price",
  cost: "our_cost",
  "vendor cost": "our_cost",
  "auto renew": "auto_renew",
};

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/** YYYY-MM-DD, or the Indian day-first forms DD-MM-YYYY and DD/MM/YYYY. */
export function readDate(text: string): string | null {
  const t = text.trim();
  if (isIsoDate(t)) return t;
  const m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(t);
  if (!m) return null;
  const iso = `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
  return isIsoDate(iso) ? iso : null;
}

/** "Yearly", "monthly", "2 years", "12", "every 3 months"… → months. */
export function readCycle(text: string): number | null {
  const t = norm(text);
  if (!t) return 12;
  const named = RENEWAL_CYCLES.find((c) => norm(c.label) === t);
  if (named) return named.months;
  const words: Record<string, number> = {
    annual: 12,
    annually: 12,
    year: 12,
    month: 1,
    quarter: 3,
    "half yearly": 6,
  };
  if (words[t]) return words[t];
  const m = /^(?:every )?(\d+)\s*(year|years|yr|yrs|month|months|mo)?$/.exec(t);
  if (!m) return null;
  const months = Number(m[1]) * (m[2]?.startsWith("y") ? 12 : 1);
  return RENEWAL_CYCLE_MONTHS.includes(months) ? months : null;
}

function readType(text: string): string | null {
  const t = norm(text);
  const hit = RENEWAL_TYPES.find((x) => x.key === t || norm(x.label) === t);
  if (hit) return hit.key;
  if (t === "mail" || t === "emails" || t === "mailbox" || t === "mailboxes") return "email";
  if (t === "domains") return "domain";
  if (t === "maintenance" || t === "annual maintenance") return "amc";
  return null;
}

function readMoney(text: string): number | null {
  const t = text.replace(/[₹,\s]/g, "");
  if (!t) return 0;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 && n < 1e11 ? Math.round(n * 100) / 100 : null;
}

export type ImportRow = {
  line: number;
  client: string;
  service: string;
  type: string | null;
  nextDue: string | null;
  clientPrice: number | null;
  /** Why the row cannot be imported, or null when it can. */
  error: string | null;
  /** The client is not a saved company yet. */
  newCompany: boolean;
};

export async function importRenewals(
  me: CurrentUser,
  raw: Array<Record<string, string>>,
  opts: { commit: boolean; createCompanies: boolean },
) {
  if (raw.length > IMPORT_MAX_ROWS)
    throw badRequest(`That file has ${raw.length} rows. Import up to ${IMPORT_MAX_ROWS} at a time.`);
  const manager = me.role === "manager";
  const [companyList, people, existing] = await Promise.all([
    db.select({ id: companies.id, name: companies.name }).from(companies),
    db.select({ id: users.id, name: users.name, email: users.email }).from(users),
    db
      .select({
        companyId: renewalServices.companyId,
        type: renewalServices.type,
        name: renewalServices.name,
      })
      .from(renewalServices),
  ]);
  const companyByName = new Map(companyList.map((c) => [norm(c.name), c.id]));
  const have = new Set(existing.map((e) => `${e.companyId}|${e.type}|${norm(e.name)}`));
  const seen = new Set<string>();

  const parsed = raw.map((record, i) => {
    const cell: Record<string, string> = {};
    for (const [key, value] of Object.entries(record)) {
      const k = norm(key).replace(/_/g, " ");
      const column = (IMPORT_COLUMNS as readonly string[]).includes(k.replace(/ /g, "_"))
        ? k.replace(/ /g, "_")
        : ALIASES[k];
      if (column && value.trim()) cell[column] = value.trim();
    }
    const client = cell.client ?? "";
    const service = cell.service ?? "";
    const type = readType(cell.type ?? "");
    const nextDue = readDate(cell.next_renewal_date ?? "");
    const cycleMonths = readCycle(cell.renews ?? "");
    const clientPrice = readMoney(cell.client_price ?? "");
    const vendorCost = readMoney(cell.our_cost ?? "");
    const quantity = cell.quantity ? Number(cell.quantity) : 1;
    const ownerText = norm(cell.owner ?? "");
    const owner = ownerText
      ? people.find((p) => norm(p.name) === ownerText || (p.email ?? "").toLowerCase() === ownerText)
      : { id: me.id };
    const companyId = companyByName.get(norm(client)) ?? null;
    const key = `${companyId ?? norm(client)}|${type}|${norm(service)}`;

    let error: string | null = null;
    if (!client) error = "The client is missing.";
    else if (!service) error = "The service (what is renewed) is missing.";
    else if (!type)
      error = `Type "${cell.type ?? ""}" is not one of: ${RENEWAL_TYPES.map((t) => t.label).join(", ")}.`;
    else if (!nextDue)
      error = "The next renewal date is missing or not a date (use YYYY-MM-DD or DD-MM-YYYY).";
    else if (cycleMonths === null)
      error = `Renews "${cell.renews}" is not one of: ${RENEWAL_CYCLE_MONTHS.map(renewalCycleLabel).join(", ")}.`;
    else if (clientPrice === null) error = "The client price is not an amount.";
    else if (vendorCost === null) error = "Our cost is not an amount.";
    else if (!Number.isInteger(quantity) || quantity < 1) error = "The quantity is not a whole number.";
    else if (!owner) error = `No employee is called "${cell.owner}".`;
    else if (companyId !== null && have.has(`${companyId}|${type}|${norm(service)}`))
      error = "Already in the register.";
    else if (seen.has(key)) error = "The same service appears earlier in this file.";
    else if (companyId === null && !opts.createCompanies) error = `"${client}" is not a saved company.`;
    if (!error) seen.add(key);

    return {
      row: {
        line: i + 2, // the heading is line 1
        client,
        service,
        type,
        nextDue,
        clientPrice,
        error,
        newCompany: !!client && companyId === null,
      } satisfies ImportRow,
      values: error
        ? null
        : {
            companyId,
            client,
            type: type!,
            name: service,
            vendor: cell.vendor ?? "",
            quantity,
            cycleMonths: cycleMonths!,
            nextDue: nextDue!,
            clientPrice: clientPrice!,
            // What a service costs us is a manager's to set.
            vendorCost: manager ? vendorCost! : 0,
            vendorAutoRenew: ["yes", "y", "true", "1"].includes(norm(cell.auto_renew ?? "")),
            ownerId: owner!.id,
            notes: cell.notes ?? "",
          },
    };
  });

  const rows = parsed.map((p) => p.row);
  const good = parsed.filter((p) => p.values);
  const newCompanies = [...new Set(rows.filter((r) => r.newCompany).map((r) => r.client))];
  const summary = {
    total: rows.length,
    valid: good.length,
    invalid: rows.length - good.length,
    newCompanies,
  };
  if (!opts.commit || !good.length) return { rows, summary, imported: 0 };

  await transaction(async (tx) => {
    const created = new Map<string, number>();
    for (const { values } of good) {
      const v = values!;
      let companyId = v.companyId ?? created.get(norm(v.client)) ?? null;
      if (companyId === null) {
        const now = new Date();
        const [row] = await tx
          .insert(companies)
          .values({
            name: v.client,
            status: await newCompanyStatus(tx),
            accountOwnerId: me.id,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: companies.id });
        companyId = row!.id;
        created.set(norm(v.client), companyId);
      }
      const { client: _client, ...fields } = v;
      const [service] = await tx
        .insert(renewalServices)
        .values({ ...fields, companyId, createdBy: me.id })
        .returning();
      const [cycle] = await tx
        .insert(renewalCycles)
        .values({ serviceId: service!.id, dueDate: service!.nextDue, amount: service!.clientPrice })
        .returning();
      await tx
        .insert(renewalEvents)
        .values({ cycleId: cycle!.id, userId: me.id, kind: "status", body: "Imported" });
    }
    await logActivity(tx, me, "Renewals Imported", "renewal", 0, `${good.length} services`, "");
  });
  return { rows, summary, imported: good.length };
}

/** A starter spreadsheet with the headings, two examples and the allowed values. */
export async function importTemplate(): Promise<ArrayBuffer> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Renewals");
  ws.addRow([...IMPORT_COLUMNS]).eachCell((cell) => {
    cell.font = { name: "Arial", bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF252D52" } };
  });
  const examples = [
    [
      "Acme Traders",
      "Domain",
      "acmetraders.in",
      "ResellerClub",
      1,
      "Yearly",
      "2027-03-15",
      1500,
      900,
      "",
      "no",
      "",
    ],
    [
      "Zen Clinic",
      "Email",
      "Google Workspace · zenclinic.com",
      "Google",
      8,
      "Monthly",
      "15-01-2027",
      2400,
      1900,
      "",
      "yes",
      "8 mailboxes",
    ],
  ];
  for (const example of examples)
    ws.addRow(example).eachCell((cell) => {
      cell.font = { name: "Arial", italic: true, color: { argb: "FF9497B5" } };
    });
  ws.columns.forEach((column, i) => {
    column.width = [22, 12, 34, 16, 10, 14, 18, 14, 12, 18, 12, 28][i] ?? 16;
  });
  const notes = wb.addWorksheet("How to fill it");
  for (const line of [
    "Replace the two example rows with your own. One row per service.",
    "client, type, service and next_renewal_date are required.",
    `type: ${RENEWAL_TYPES.map((t) => t.label).join(", ")}`,
    `renews: ${RENEWAL_CYCLE_MONTHS.map(renewalCycleLabel).join(", ")} (blank means Yearly)`,
    "next_renewal_date: YYYY-MM-DD or DD-MM-YYYY",
    "client_price is what the client pays per renewal; our_cost is what the vendor charges (managers only).",
    "owner: an employee's name or email; blank means you.",
    "auto_renew: yes if the vendor renews it automatically.",
    "client must match a saved company's name, or tick 'Create missing companies' when importing.",
  ])
    notes.addRow([line]);
  notes.getColumn(1).width = 110;
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}

export { RENEWAL_TYPE_KEYS };
