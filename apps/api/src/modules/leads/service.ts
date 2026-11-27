// Lead business logic (SPEC 5, app.py L1356-2296).
import {
  BUDGET_RANGES,
  DECISION_MAKER_OPTIONS,
  GOOGLE_PRESENCE,
  INTEREST_LEVELS,
  LOST_REASONS,
  matchOption,
  PRIORITIES,
  SERVICES,
  SOCIAL_PRESENCE,
  STAGES,
  WEBSITE_QUALITY,
  WEBSITE_STATUS,
} from "@crm/shared/enums";
import { isIsoDate } from "@crm/shared/time";
import { and, desc, eq, or, sql } from "drizzle-orm";
import { db, type Tx } from "../../db/client";
import { companies, contacts, leads } from "../../db/schema";
import { logActivity, logLeadEvent } from "../../lib/audit";
import type { CurrentUser } from "../../lib/context";
import { badRequest, found, notFound } from "../../lib/errors";
import { sameText } from "../../lib/sqlx";
import { transaction } from "../../lib/tx";
import { visibleLeads } from "./policy";

export async function getVisibleLead(tx: Tx, user: CurrentUser, id: number) {
  const row = (
    await tx
      .select()
      .from(leads)
      .where(and(eq(leads.id, id), visibleLeads(user)))
      .limit(1)
  )[0];
  if (!row) throw notFound("Lead not found, or it's not visible to your account.");
  return row;
}

/** Accept a listed option or blank; keep an old unlisted value only if it is unchanged (SPEC 1.3). */
export function option(
  list: readonly string[],
  value: string,
  existing: string | null | undefined,
  label: string,
) {
  if (!value) return "";
  if (list.includes(value)) return value;
  if (existing && value === existing) return value;
  throw badRequest(`Choose a valid ${label}.`, { [label]: `Choose a valid ${label}.` });
}

export type LeadFields = {
  tags: string;
  followUpDate: string;
  industry: string;
  designation: string;
  alternatePhone: string;
  websiteStatus: string;
  websiteUrl: string;
  websiteQuality: string;
  googlePresence: string;
  socialPresence: string;
  servicesRequired: string[];
  otherServiceDescription: string;
  decisionMaker: string;
  interestLevel: string;
  priority: string;
  budgetRange: string;
  estimatedProjectValue: string;
  expectedTimeline: string;
  qualificationNotes: string;
  requirementNotes: string;
  internalNotes: string;
};

/** Validate the editable lead fields shared by Add lead and the edit dialog. */
export function cleanLeadFields(f: LeadFields, existing?: Partial<typeof leads.$inferSelect>) {
  if (f.followUpDate && !isIsoDate(f.followUpDate)) throw badRequest("Enter a valid follow-up date.");
  const services = f.servicesRequired.filter((s) => (SERVICES as readonly string[]).includes(s));
  return {
    tags: f.tags,
    followUpDate: f.followUpDate || null,
    industry: f.industry,
    designation: f.designation,
    alternatePhone: f.alternatePhone,
    websiteStatus: option(WEBSITE_STATUS, f.websiteStatus, existing?.websiteStatus, "website status"),
    websiteUrl: f.websiteUrl,
    websiteQuality: option(WEBSITE_QUALITY, f.websiteQuality, existing?.websiteQuality, "website quality"),
    googlePresence: option(GOOGLE_PRESENCE, f.googlePresence, existing?.googlePresence, "Google presence"),
    socialPresence: option(SOCIAL_PRESENCE, f.socialPresence, existing?.socialPresence, "social presence"),
    servicesRequired: services,
    otherServiceDescription: services.includes("Other") ? f.otherServiceDescription : "",
    decisionMaker: option(DECISION_MAKER_OPTIONS, f.decisionMaker, existing?.decisionMaker, "decision maker"),
    interestLevel: option(INTEREST_LEVELS, f.interestLevel, existing?.interestLevel, "interest level"),
    priority: option(PRIORITIES, f.priority, existing?.priority, "priority"),
    budgetRange: option(BUDGET_RANGES, f.budgetRange, existing?.budgetRange, "budget range"),
    estimatedProjectValue: f.estimatedProjectValue,
    expectedTimeline: f.expectedTimeline,
    qualificationNotes: f.qualificationNotes,
    requirementNotes: f.requirementNotes,
    internalNotes: f.internalNotes,
  };
}

// ---------- Add lead (SPEC 5.3) ----------

export type AddLeadInput = LeadFields & {
  companyId: number | null;
  companyName: string;
  contactId: number | null;
  contactName: string;
  phone: string;
  email: string;
  source: string;
  gbpLink: string;
};

export async function addLead(user: CurrentUser, input: AddLeadInput) {
  if (!input.companyId && !input.companyName)
    throw badRequest("Company name is required.", { companyName: "Company name is required." });
  if (!input.contactId && !input.contactName)
    throw badRequest("Contact name is required.", { contactName: "Contact name is required." });
  const fields = cleanLeadFields(input);

  return transaction(async (tx) => {
    const now = new Date();
    // 1. Company: chosen, or matched by trimmed case-insensitive name, or created.
    let company: typeof companies.$inferSelect | undefined;
    if (input.companyId) {
      company = (await tx.select().from(companies).where(eq(companies.id, input.companyId)))[0];
      if (!company) throw badRequest("Selected company not found.");
    } else {
      company = (
        await tx.select().from(companies).where(sameText(companies.name, input.companyName)).limit(1)
      )[0];
    }
    if (company) {
      if (input.gbpLink && !company.gbpLink)
        await tx.update(companies).set({ gbpLink: input.gbpLink }).where(eq(companies.id, company.id));
    } else {
      company = (
        await tx
          .insert(companies)
          .values({
            name: input.companyName,
            industry: input.industry,
            gbpLink: input.gbpLink,
            status: "Prospect",
            accountOwnerId: user.id,
            createdAt: now,
            updatedAt: now,
          })
          .returning()
      )[0]!;
      await logActivity(tx, user, "Company Created", "company", company.id, company.name);
    }

    // 2. Contact: chosen, or matched by name / phone / email within the company, or created.
    let contactName = input.contactName;
    let phone = input.phone;
    let email = input.email;
    let designation = fields.designation;
    let contactId: number;
    if (input.contactId) {
      const contact = (
        await tx
          .select()
          .from(contacts)
          .where(and(eq(contacts.id, input.contactId), eq(contacts.companyId, company.id)))
      )[0];
      if (!contact) throw badRequest("Selected contact not found for this company.");
      contactId = contact.id;
      contactName = contact.name;
      phone = phone || contact.phone || "";
      email = email || contact.email || "";
      designation = designation || contact.designation || "";
    } else {
      const matches = await tx
        .select()
        .from(contacts)
        .where(
          and(
            eq(contacts.companyId, company.id),
            or(
              sameText(contacts.name, contactName),
              phone ? eq(contacts.phone, phone) : sql`false`,
              email ? sql`lower(${contacts.email}) = lower(${email})` : sql`false`,
            ),
          ),
        )
        .orderBy(desc(contacts.isPrimary))
        .limit(1);
      const contact = matches[0];
      if (contact) {
        contactId = contact.id;
        contactName = contact.name;
        phone = phone || contact.phone || "";
        email = email || contact.email || "";
        designation = designation || contact.designation || "";
        await tx
          .update(contacts)
          .set({
            designation,
            phone,
            alternatePhone: fields.alternatePhone || contact.alternatePhone,
            email,
            updatedAt: now,
          })
          .where(eq(contacts.id, contact.id));
      } else {
        const created = (
          await tx
            .insert(contacts)
            .values({
              companyId: company.id,
              name: contactName,
              designation,
              phone,
              alternatePhone: fields.alternatePhone,
              email,
              isPrimary: false,
              createdAt: now,
            })
            .returning({ id: contacts.id })
        )[0]!;
        contactId = created.id;
        await logActivity(tx, user, "Contact Created", "contact", contactId, contactName);
      }
    }

    // 3. Reuse an existing lead for this company and contact (or exact phone).
    const existing = (
      await tx
        .select({ id: leads.id, name: leads.name })
        .from(leads)
        .where(
          and(
            eq(leads.companyId, company.id),
            or(eq(leads.contactId, contactId), phone ? eq(leads.phone, phone) : sql`false`),
          ),
        )
        .orderBy(desc(leads.id))
        .limit(1)
    )[0];
    if (existing) {
      return {
        id: existing.id,
        reused: true,
        message: `An existing lead for '${existing.name}' was reused to avoid a duplicate.`,
      };
    }

    // 4. New lead.
    const lead = (
      await tx
        .insert(leads)
        .values({
          ...fields,
          designation,
          name: contactName,
          phone,
          email,
          source: input.source,
          stage: "New",
          ownerId: user.id,
          companyId: company.id,
          contactId,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: leads.id })
    )[0]!;
    await logLeadEvent(tx, user, lead.id, "Lead Created");
    await logActivity(tx, user, "Lead Created", "lead", lead.id, contactName, `Company: ${company.name}`);
    return { id: lead.id, reused: false, message: `Lead for '${contactName}' added.` };
  });
}

// ---------- Update ----------

export async function updateLead(
  user: CurrentUser,
  id: number,
  input: LeadFields & { stage: string; lostReason: string },
) {
  return transaction(async (tx) => {
    const lead = await getVisibleLead(tx, user, id);
    const stage = input.stage || lead.stage;
    if (!(STAGES as readonly string[]).includes(stage)) throw badRequest("Choose a valid stage.");
    let lostReason = input.lostReason;
    if (stage === "Lost") {
      if (!lostReason)
        throw badRequest("Please choose a Lost reason before setting this lead to Lost.", {
          lostReason: "Choose a Lost reason.",
        });
      lostReason = option(LOST_REASONS, lostReason, lead.lostReason, "lost reason");
    } else lostReason = "";
    const fields = cleanLeadFields(input, lead);
    await tx
      .update(leads)
      .set({ ...fields, stage, lostReason, updatedAt: new Date() })
      .where(eq(leads.id, id));
    if (stage !== lead.stage) {
      const detail = `${lead.stage} → ${stage}${stage === "Lost" ? ` (${lostReason})` : ""}`;
      await logLeadEvent(tx, user, id, "Stage Changed", detail);
      await logActivity(tx, user, "Stage Changed", "lead", id, lead.name, detail);
    } else {
      await logLeadEvent(tx, user, id, "Lead Edited");
      await logActivity(tx, user, "Lead Edited", "lead", id, lead.name);
    }
    return { ok: true, message: "Lead updated." };
  });
}

// ---------- Import (SPEC 5.4) ----------

const REQUIRED = ["name", "phone", "company_name"] as const;

export async function importLeads(user: CurrentUser, rows: Array<Record<string, string>>) {
  const headers = new Set(Object.keys(rows[0] ?? {}));
  const missing = REQUIRED.filter((c) => !headers.has(c));
  if (!rows.length) throw badRequest("That file looks empty.");
  if (missing.length)
    throw badRequest(
      `The file is missing required column(s): ${missing.join(", ")}. Download the template to see the expected format.`,
    );

  return transaction(async (tx) => {
    let imported = 0;
    const skipped: number[] = [];
    const badDates: number[] = [];
    const now = new Date();
    for (const [i, row] of rows.entries()) {
      const line = i + 2; // row 1 is the header
      const get = (k: string) => (row[k] ?? "").trim();
      const name = get("name");
      const phone = get("phone");
      const companyName = get("company_name");
      if (!name || !phone || !companyName) {
        skipped.push(line);
        continue;
      }
      let company = (
        await tx.select().from(companies).where(sameText(companies.name, companyName)).limit(1)
      )[0];
      if (!company) {
        company = (
          await tx
            .insert(companies)
            .values({
              name: companyName,
              industry: get("industry"),
              status: "Prospect",
              accountOwnerId: user.id,
              createdAt: now,
              updatedAt: now,
            })
            .returning()
        )[0]!;
        await logActivity(
          tx,
          user,
          "Company Created",
          "company",
          company.id,
          companyName,
          "Imported via CSV",
        );
      }
      const contact = (
        await tx
          .insert(contacts)
          .values({
            companyId: company.id,
            name,
            designation: get("designation"),
            phone,
            alternatePhone: get("alternate_phone"),
            email: get("email"),
            isPrimary: false,
            createdAt: now,
          })
          .returning({ id: contacts.id })
      )[0]!;
      let followUp: string | null = get("follow_up_date") || null;
      if (followUp && !isIsoDate(followUp)) {
        badDates.push(line);
        followUp = null;
      }
      const lead = (
        await tx
          .insert(leads)
          .values({
            name,
            phone,
            email: get("email"),
            source: get("source"),
            stage: "New",
            tags: get("tags"),
            followUpDate: followUp,
            ownerId: user.id,
            companyId: company.id,
            contactId: contact.id,
            industry: get("industry"),
            designation: get("designation"),
            alternatePhone: get("alternate_phone"),
            decisionMaker: matchOption(DECISION_MAKER_OPTIONS, get("decision_maker")),
            interestLevel: matchOption(INTEREST_LEVELS, get("interest_level")),
            priority: matchOption(PRIORITIES, get("priority")),
            budgetRange: matchOption(BUDGET_RANGES, get("budget_range")),
            estimatedProjectValue: get("estimated_project_value"),
            expectedTimeline: get("expected_timeline"),
            qualificationNotes: get("qualification_notes"),
            requirementNotes: get("requirement_notes"),
            internalNotes: get("internal_notes"),
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: leads.id })
      )[0]!;
      await logLeadEvent(tx, user, lead.id, "Lead Created", "Imported via CSV");
      imported += 1;
    }
    if (!imported)
      throw badRequest(
        `No leads imported — every row was missing a name, phone, or company_name (rows ${skipped.join(", ")}).`,
      );
    await logActivity(tx, user, "Lead Created", "lead", null, "", `Imported ${imported} lead(s) via CSV`);
    let message = `Imported ${imported} lead(s).`;
    if (skipped.length)
      message += ` Skipped ${skipped.length} row(s) missing name/phone/company_name (row ${skipped.join(", ")}).`;
    if (badDates.length)
      message += ` Unreadable follow-up dates were left empty (row ${badDates.join(", ")}).`;
    return { imported, skipped, message };
  });
}

/** Parse an uploaded .csv or .xlsx into rows keyed by trimmed, lowercased header. */
export async function parseSheet(file: File): Promise<Array<Record<string, string>>> {
  const name = file.name.toLowerCase();
  if (name.endsWith(".csv")) {
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()).replace(/^﻿/, "");
    } catch {
      throw badRequest("Couldn't read that file — please save it as UTF-8 CSV and try again.");
    }
    const records = parseCsv(text);
    const [head, ...body] = records;
    if (!head) return [];
    const keys = head.map((h) => h.trim().toLowerCase());
    return body
      .filter((r) => r.some((c) => c.trim() !== ""))
      .map((r) => Object.fromEntries(keys.map((k, i) => [k, r[i] ?? ""])));
  }
  if (name.endsWith(".xlsx")) {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await file.arrayBuffer());
    const ws = wb.worksheets[0];
    if (!ws) return [];
    const keys: string[] = [];
    ws.getRow(1).eachCell({ includeEmpty: true }, (cell, col) => {
      keys[col - 1] = String(cell.text ?? "")
        .trim()
        .toLowerCase();
    });
    const out: Array<Record<string, string>> = [];
    for (let r = 2; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const rec: Record<string, string> = {};
      let any = false;
      keys.forEach((k, i) => {
        const cell = row.getCell(i + 1);
        let v = "";
        if (cell.value instanceof Date) v = cell.value.toISOString().slice(0, 10);
        else v = String(cell.text ?? "").trim();
        if (v) any = true;
        rec[k] = v;
      });
      if (any) out.push(rec);
    }
    return out;
  }
  throw badRequest("Choose a .csv or .xlsx file.");
}

/** RFC 4180 CSV parser (quoted fields, escaped quotes, CRLF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export function csvCell(v: unknown) {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function deleteLeadRow(user: CurrentUser, id: number) {
  return transaction(async (tx) => {
    // v2: the lead must be one the user can see (SPEC S4).
    const lead = await getVisibleLead(tx, user, id);
    if (lead.ownerId !== user.id && user.role !== "manager")
      throw badRequest("Only the owner or a manager can delete this lead.");
    await tx.delete(leads).where(eq(leads.id, id));
    await logActivity(tx, user, "Lead Deleted", "lead", id, lead.name);
    return { ok: true, message: "Lead deleted." };
  });
}

export { db, found };
