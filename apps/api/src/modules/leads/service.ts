// Lead business logic (SPEC 5, app.py L1356-2296).
import { seesOthers } from "@crm/shared/access";
import {
  type CustomValues,
  cleanValue,
  customFields,
  findField,
  findStage,
  firstStage,
  missingFields,
  moveProblem,
  offered,
  optionLabel,
  type RecordConfig,
  showValue,
  stageLabel,
} from "@crm/shared/records";
import { isIsoDate } from "@crm/shared/time";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { db, type Tx } from "../../db/client";
import { companies, contacts, leads, users } from "../../db/schema";
import { changesIn, logActivity, logLeadEvent } from "../../lib/audit";
import type { CurrentUser } from "../../lib/context";
import { badRequest, found, notFound } from "../../lib/errors";
import { sameText } from "../../lib/sqlx";
import { transaction } from "../../lib/tx";
import { cleanBuiltIn, cleanCustom, leadConfig, newCompanyStatus } from "../customize/service";
import { dropFilesOf, tieFiles } from "../files/service";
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

/** Who is asking, for the rules about moving a lead between stages. */
export const mover = (user: CurrentUser) => ({
  manager: user.role === "manager",
  oversees: seesOthers(user.grants, "leads"),
});

/** A stage that closes the lead as lost needs a reason, as long as the company has reasons to give. */
export function lostReasonFor(
  config: RecordConfig,
  stage: string,
  reason: string,
  existing: string | null | undefined,
) {
  const target = findStage(config, stage);
  const reasons = offered(config.lists.lostReasons, existing);
  if (target?.kind !== "lost" || !reasons.length) return "";
  if (!reason)
    throw badRequest(`Please choose a reason before setting this lead to ${target.label}.`, {
      lostReason: "Choose a reason.",
    });
  if (!reasons.some((r) => r.value === reason))
    throw badRequest("Choose a valid lost reason.", { lostReason: "Choose a valid lost reason." });
  return reason;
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
  /** Fields the company added. Left out: they stay as they are. */
  custom?: Record<string, unknown>;
};

/** Validate the editable lead fields shared by Add lead and the edit dialog, as this company set them up. */
export async function cleanLeadFields(
  tx: Tx,
  config: RecordConfig,
  f: LeadFields,
  existing?: typeof leads.$inferSelect,
  me?: Pick<CurrentUser, "id">,
) {
  if (f.followUpDate && !isIsoDate(f.followUpDate)) throw badRequest("Enter a valid follow-up date.");
  const { custom, ...builtIns } = f;
  const set = cleanBuiltIn("lead", config, builtIns, existing) as Omit<LeadFields, "custom">;
  const customValues = await cleanCustom(tx, config, custom, existing?.custom, me && { me, type: "lead" });
  return { ...set, followUpDate: set.followUpDate || null, custom: customValues };
}

/** Refuse a save that leaves a required field empty. `skip`: already known from the company or contact. */
function assertRequired(
  config: RecordConfig,
  values: Record<string, unknown> & { custom: CustomValues },
  adding: boolean,
  skip: string[] = [],
) {
  const missing = missingFields("lead", config, (k) => values[k] ?? values.custom[k], adding);
  for (const k of skip) delete missing[k];
  const first = Object.values(missing)[0];
  if (first) throw badRequest(first, missing);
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

  return transaction(async (tx) => {
    const now = new Date();
    const config = await leadConfig(tx);
    const { companyId: _c, companyName: _n, contactId: _i, contactName: _t, ...rest } = input;
    const { phone: givenPhone, email: givenEmail, source, gbpLink, ...editable } = rest;
    const fields = await cleanLeadFields(tx, config, editable, undefined, user);
    const extra = cleanBuiltIn(
      "lead",
      config,
      { phone: givenPhone, email: givenEmail, source, gbpLink },
      undefined,
    ) as { phone: string; email: string; source: string; gbpLink: string };
    assertRequired(config, { ...fields, ...extra }, true, [
      ...(input.companyId ? ["industry", "gbpLink"] : []),
      ...(input.contactId ? ["phone", "email", "designation", "alternatePhone"] : []),
    ]);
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
      if (extra.gbpLink && !company.gbpLink)
        await tx.update(companies).set({ gbpLink: extra.gbpLink }).where(eq(companies.id, company.id));
    } else {
      company = (
        await tx
          .insert(companies)
          .values({
            name: input.companyName,
            industry: fields.industry,
            gbpLink: extra.gbpLink,
            status: await newCompanyStatus(tx),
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
    let phone = extra.phone;
    let email = extra.email;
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
          source: extra.source,
          stage: firstStage(config),
          ownerId: user.id,
          companyId: company.id,
          contactId,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: leads.id })
    )[0]!;
    await tieFiles(tx, "lead", lead.id, config, fields.custom);
    await logLeadEvent(tx, user, lead.id, "Lead Created");
    await logActivity(tx, user, "Lead Created", "lead", lead.id, contactName, `Company: ${company.name}`);
    return { id: lead.id, reused: false, message: `${config.names.one} for '${contactName}' added.` };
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
    const config = await leadConfig(tx);
    const stage = input.stage || lead.stage;
    const problem = moveProblem(config, lead.stage, stage, mover(user));
    if (problem) throw badRequest(problem, { stage: problem });
    const lostReason = lostReasonFor(config, stage, input.lostReason, lead.lostReason);
    const { stage: _s, lostReason: _r, ...editable } = input;
    const fields = await cleanLeadFields(tx, config, editable, lead, user);
    assertRequired(config, fields, false);
    await tx
      .update(leads)
      .set({ ...fields, stage, lostReason, updatedAt: new Date() })
      .where(eq(leads.id, id));
    await tieFiles(tx, "lead", id, config, fields.custom);
    if (stage !== lead.stage) {
      const why = lostReason ? ` (${optionLabel(config.lists.lostReasons, lostReason)})` : "";
      const detail = `${stageLabel(config, lead.stage)} → ${stageLabel(config, stage)}${why}`;
      await logLeadEvent(tx, user, id, "Stage Changed", detail);
      await logActivity(tx, user, "Stage Changed", "lead", id, lead.name, detail);
    } else {
      await logLeadEvent(tx, user, id, "Lead Edited");
      await logActivity(
        tx,
        user,
        "Lead Edited",
        "lead",
        id,
        lead.name,
        "",
        leadChanges(config, lead, fields) ?? {},
      );
    }
    return { ok: true, message: `${config.names.one} updated.` };
  });
}

/** Before and after, with field names and option labels as the company has them. */
function leadChanges(
  config: RecordConfig,
  old: typeof leads.$inferSelect,
  set: Awaited<ReturnType<typeof cleanLeadFields>>,
) {
  const { custom, ...builtIns } = set;
  const read = (values: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(values).map(([k, value]) => {
        const f = findField(config, k);
        return [f?.label ?? k, f ? showValue(f, value) : (value ?? "")];
      }),
    );
  const all = customFields(config).map((f) => f.key);
  const blank = Object.fromEntries(all.map((k) => [k, null]));
  return changesIn(read({ ...blank, ...old, ...old.custom }), read({ ...blank, ...builtIns, ...custom }));
}

// ---------- Import (SPEC 5.4) ----------

const camel = (k: string) => k.replace(/_(\w)/g, (_, c: string) => c.toUpperCase());
const snake = (k: string) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const firstFew = (list: string[]) =>
  list.slice(0, 5).join("; ") + (list.length > 5 ? `; and ${list.length - 5} more` : "");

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
    const config = await leadConfig(tx);
    const shown = config.fields.filter((f) => !f.hidden);
    // A file cannot travel in a spreadsheet cell.
    const own = shown.filter((f) => !f.builtIn && f.type !== "file");
    // A colleague is written by name or email in a spreadsheet.
    const people = own.some((f) => f.type === "person")
      ? await tx
          .select({ id: users.id, name: users.name, email: users.email })
          .from(users)
          .where(isNull(users.deactivatedAt))
      : [];
    const incomplete: string[] = [];
    const unread: string[] = [];
    const skipped: number[] = [];
    const badDates: number[] = [];
    const now = new Date();
    for (const [i, row] of rows.entries()) {
      const line = i + 2; // row 1 is the header
      // A column may carry the template's name for it or what the company calls the field.
      const get = (k: string) => {
        const f = findField(config, camel(k));
        if (f?.hidden) return "";
        return (row[k] ?? (f ? row[f.label.toLowerCase()] : undefined) ?? "").trim();
      };
      const listed = (k: string) => {
        const f = findField(config, camel(k))!;
        const r = cleanValue(f, get(k));
        if ("problem" in r) unread.push(`row ${line}: ${f.label}`);
        return "value" in r ? String(r.value ?? "") : "";
      };
      const name = get("name");
      const phone = get("phone");
      const companyName = get("company_name");
      if (!name || !phone || !companyName) {
        skipped.push(line);
        continue;
      }
      const custom: CustomValues = {};
      for (const f of own) {
        let raw: unknown = (row[f.label.toLowerCase()] ?? row[f.key.toLowerCase()] ?? "").trim();
        if (f.type === "person" && raw) {
          const who = String(raw).toLowerCase();
          const match = people.filter((p) => p.name.toLowerCase() === who || p.email?.toLowerCase() === who);
          raw = match.length === 1 ? match[0]!.id : "?";
        }
        const r = cleanValue(f, raw);
        if ("problem" in r) unread.push(`row ${line}: ${f.label}`);
        else if (r.value !== null) custom[f.key] = r.value;
      }
      const missing = missingFields("lead", config, (k) => custom[k] ?? get(snake(k)), true);
      if (Object.keys(missing).length) {
        const labels = Object.keys(missing).map((k) => findField(config, k)!.label);
        incomplete.push(`row ${line}: ${labels.join(", ")}`);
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
              status: await newCompanyStatus(tx),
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
            stage: firstStage(config),
            custom,
            tags: get("tags"),
            followUpDate: followUp,
            ownerId: user.id,
            companyId: company.id,
            contactId: contact.id,
            industry: get("industry"),
            designation: get("designation"),
            alternatePhone: get("alternate_phone"),
            decisionMaker: listed("decision_maker"),
            interestLevel: listed("interest_level"),
            priority: listed("priority"),
            budgetRange: listed("budget_range"),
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
        incomplete.length
          ? `No leads imported. Required fields are empty (${firstFew(incomplete)}).`
          : `No leads imported — every row was missing a name, phone, or company_name (rows ${skipped.join(", ")}).`,
      );
    await logActivity(tx, user, "Lead Created", "lead", null, "", `Imported ${imported} lead(s) via CSV`);
    let message = `Imported ${imported} lead(s).`;
    if (skipped.length)
      message += ` Skipped ${skipped.length} row(s) missing name/phone/company_name (row ${skipped.join(", ")}).`;
    if (incomplete.length)
      message += ` Skipped ${incomplete.length} row(s) with required fields empty (${firstFew(incomplete)}).`;
    if (unread.length) message += ` Values that could not be read were left empty (${firstFew(unread)}).`;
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
    await dropFilesOf(tx, "lead", [id]);
    await tx.delete(leads).where(eq(leads.id, id));
    await logActivity(tx, user, "Lead Deleted", "lead", id, lead.name);
    return { ok: true, message: "Lead deleted." };
  });
}

export { db, found };
