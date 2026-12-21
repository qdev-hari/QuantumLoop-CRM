import {
  cleanValue,
  findField,
  findStage,
  hasOptions,
  isClosed,
  isShown,
  moveProblem,
  optionLabel,
  type RecordConfig,
  showValue,
  stageLabel,
} from "@crm/shared/records";
import { isIsoDate, todayIst } from "@crm/shared/time";
import { and, asc, desc, eq, inArray, isNull, ne, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { managerOnly } from "../../auth/middleware";
import { db } from "../../db/client";
import {
  callLogs,
  companies,
  contacts,
  leadActivities,
  leadShares,
  leads,
  notifications,
  users,
} from "../../db/schema";
import { logActivity, logLeadEvent } from "../../lib/audit";
import { router } from "../../lib/context";
import { badRequest, forbidden, found, notFound } from "../../lib/errors";
import { pushCounts } from "../../lib/realtime";
import { countInt, ilike } from "../../lib/sqlx";
import { afterCommit, transaction } from "../../lib/tx";
import { idParam, optId, str, v } from "../../lib/validate";
import { leadConfig, newCompanyStatus } from "../customize/service";
import { markRead, notify } from "../notifications/service";
import { visibleLeads } from "./policy";
import {
  addLead,
  csvCell,
  deleteLeadRow,
  getVisibleLead,
  importLeads,
  lostReasonFor,
  mover,
  parseSheet,
  updateLead,
} from "./service";

const owner = alias(users, "owner");
const followManager = alias(users, "follow_manager");

const leadFieldsSchema = {
  tags: str(500),
  followUpDate: str(10),
  industry: str(200),
  designation: str(200),
  alternatePhone: str(50),
  websiteStatus: str(100),
  websiteUrl: str(500),
  websiteQuality: str(100),
  googlePresence: str(100),
  socialPresence: str(100),
  servicesRequired: z.array(z.string()).max(300).default([]),
  otherServiceDescription: str(2000),
  decisionMaker: str(100),
  interestLevel: str(100),
  priority: str(100),
  budgetRange: str(100),
  estimatedProjectValue: str(200),
  expectedTimeline: str(200),
  qualificationNotes: str(10_000),
  requirementNotes: str(10_000),
  internalNotes: str(10_000),
  custom: z.record(z.string().max(120), z.unknown()).optional(),
};

const listQuery = z.object({
  stage: z.string().optional(),
  q: z.string().optional(),
  tag: z.string().optional(),
  interest: z.string().optional(),
  mine: z.string().optional(),
  // Other dropdowns shown in the list, as JSON: {"fieldKey":"option"}.
  where: z.string().max(2000).optional(),
  view: z.enum(["list", "kanban"]).default("list"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

const listColumns = {
  id: leads.id,
  name: leads.name,
  phone: leads.phone,
  email: leads.email,
  stage: leads.stage,
  tags: leads.tags,
  followUpDate: leads.followUpDate,
  interestLevel: leads.interestLevel,
  priority: leads.priority,
  budgetRange: leads.budgetRange,
  ownerId: leads.ownerId,
  ownerName: owner.name,
  companyId: leads.companyId,
  companyName: companies.name,
  followupManagerId: leads.followupManagerId,
  followupManagerName: followManager.name,
  createdAt: leads.createdAt,
};

/** Fields the company chose to show in the list, read from their columns or from `custom`. */
function extraColumns(config: RecordConfig) {
  const columns: Record<string, SQL> = {};
  for (const f of config.fields)
    if (f.inList && !f.hidden)
      columns[f.key] = f.builtIn
        ? sql`to_jsonb(${leads[f.key as "industry"]})`
        : sql`${leads.custom} -> ${f.key}::text`;
  const parts = Object.entries(columns).map(([k, value]) => sql`${k}::text, ${value}`);
  return parts.length
    ? sql<Record<string, unknown>>`jsonb_build_object(${sql.join(parts, sql`, `)})`
    : sql<Record<string, unknown>>`'{}'::jsonb`;
}

/** Filters on those fields. Anything that is not one of this company's listed dropdowns is ignored. */
function extraFilters(config: RecordConfig, text: string | undefined): SQL[] {
  if (!text) return [];
  let asked: unknown;
  try {
    asked = JSON.parse(text);
  } catch {
    throw badRequest("Those filters could not be read.");
  }
  if (!asked || typeof asked !== "object") return [];
  const out: SQL[] = [];
  for (const [key, value] of Object.entries(asked)) {
    const f = findField(config, key);
    if (!f || f.hidden || !f.inList || typeof value !== "string") continue;
    if (f.type === "yes_no" && !f.builtIn)
      out.push(sql`(${leads.custom} ->> ${key}::text) = ${value === "yes" ? "true" : "false"}`);
    else if (hasOptions(f.type) && f.builtIn) {
      const column = leads[f.key as "industry"];
      out.push(f.type === "multi_choice" ? sql`${value} = ANY(${column})` : eq(column, value));
    } else if (f.type === "choice") out.push(sql`(${leads.custom} ->> ${key}::text) = ${value}`);
    else if (f.type === "multi_choice") out.push(sql`(${leads.custom} -> ${key}::text) ? ${value}`);
  }
  return out;
}

export const leadsRoutes = router()
  .get("/", v("query", listQuery), async (c) => {
    const user = c.get("user");
    const q = c.req.valid("query");
    const config = await leadConfig();
    const scope: SQL[] = [visibleLeads(user), ...extraFilters(config, q.where)];
    if (q.mine === "1") scope.push(eq(leads.followupManagerId, user.id));
    if (q.interest?.trim()) scope.push(eq(leads.interestLevel, q.interest.trim()));
    const term = q.q?.trim();
    if (term)
      scope.push(
        sql`(${ilike(leads.name, term)} OR ${ilike(leads.phone, term)} OR ${ilike(leads.email, term)} OR ${ilike(companies.name, term)})`,
      );
    if (q.tag?.trim()) scope.push(ilike(leads.tags, q.tag.trim()));

    const base = () =>
      db
        .select({ ...listColumns, extra: extraColumns(config) })
        .from(leads)
        .leftJoin(owner, eq(owner.id, leads.ownerId))
        .leftJoin(companies, eq(companies.id, leads.companyId))
        .leftJoin(followManager, eq(followManager.id, leads.followupManagerId));

    if (q.view === "kanban") {
      const items = await base()
        .where(and(...scope))
        .orderBy(desc(leads.createdAt), desc(leads.id));
      return c.json({
        items,
        total: items.length,
        page: 1,
        pageSize: items.length,
        stageCounts: {},
        handedToMe: 0,
        totalAll: items.length,
      });
    }

    const counts = await db
      .select({ stage: leads.stage, n: countInt() })
      .from(leads)
      .leftJoin(companies, eq(companies.id, leads.companyId))
      .where(and(...scope))
      .groupBy(leads.stage);
    const stageCounts = Object.fromEntries(config.stages.map((s) => [s.key, 0])) as Record<string, number>;
    for (const r of counts) if (r.stage in stageCounts) stageCounts[r.stage] = r.n;
    const handedToMe = (
      await db
        .select({ n: countInt() })
        .from(leads)
        .where(and(visibleLeads(user), eq(leads.followupManagerId, user.id)))
    )[0]!.n;

    const where = q.stage ? and(...scope, eq(leads.stage, q.stage)) : and(...scope);
    const total = q.stage
      ? (stageCounts[q.stage] ?? 0)
      : Object.values(stageCounts).reduce((a, b) => a + b, 0);
    const items = await base()
      .where(where)
      .orderBy(desc(leads.createdAt), desc(leads.id))
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize);
    return c.json({
      items,
      total,
      page: q.page,
      pageSize: q.pageSize,
      stageCounts,
      totalAll: Object.values(stageCounts).reduce((a, b) => a + b, 0),
      handedToMe,
    });
  })

  .post(
    "/",
    v(
      "json",
      z.object({
        ...leadFieldsSchema,
        companyId: optId,
        companyName: str(300),
        contactId: optId,
        contactName: str(300),
        phone: str(50),
        email: str(300),
        source: str(200),
        gbpLink: str(1000),
      }),
    ),
    async (c) => c.json(await addLead(c.get("user"), c.req.valid("json"))),
  )

  .post(
    "/import",
    bodyLimit({
      maxSize: 12 * 1024 * 1024,
      onError: () => {
        throw badRequest("That file is larger than 12 MB.");
      },
    }),
    async (c) => {
      const form = await c.req.formData();
      const file = form.get("file");
      if (!(file instanceof File) || !file.name)
        throw badRequest("Please choose a CSV or Excel file to import.");
      const rows = await parseSheet(file);
      return c.json(await importLeads(c.get("user"), rows));
    },
  )

  .get("/import-template", async (c) => {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    const config = await leadConfig();
    const ws = wb.addWorksheet("Leads Template");
    const all = [
      "name",
      "phone",
      "company_name",
      "email",
      "source",
      "tags",
      "industry",
      "designation",
      "alternate_phone",
      "interest_level",
      "priority",
      "budget_range",
      "decision_maker",
      "follow_up_date",
      "expected_timeline",
      "estimated_project_value",
      "requirement_notes",
      "internal_notes",
      "qualification_notes",
    ];
    const samples = [
      "Ravi Kumar",
      "9876543210",
      "Acme Traders",
      "ravi@example.com",
      "Facebook",
      "hot, budget",
      "Retail",
      "Owner",
      "9876500000",
      "Hot",
      "High",
      "50k-1L",
      "Yes",
      "2026-08-20",
      "1-2 months",
      "75000",
      "Needs an online store",
      "Called twice, interested",
      "Budget confirmed",
    ];
    const own = config.fields.filter((f) => !f.builtIn && !f.hidden && f.type !== "file");
    const fieldOf = (header: string) =>
      findField(
        config,
        header.replace(/_(\w)/g, (_, ch: string) => ch.toUpperCase()),
      );
    const keep = all.map((h) => !fieldOf(h)?.hidden);
    const headers = [...all.filter((_, i) => keep[i]), ...own.map((f) => f.label)];
    const headerOf = (f: RecordConfig["fields"][number]) =>
      f.builtIn ? f.key.replace(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`) : f.label;
    const options = (f: RecordConfig["fields"][number]) =>
      f.options.filter((o) => !o.off).map((o) => o.label);
    const example = [
      ...samples
        .map((value, i) => {
          // A dropdown's example is one of the company's own options.
          const f = fieldOf(all[i]!);
          return f && hasOptions(f.type) && "problem" in cleanValue(f, value) ? (options(f)[0] ?? "") : value;
        })
        .filter((_, i) => keep[i]),
      ...own.map((f) =>
        hasOptions(f.type)
          ? (options(f)[0] ?? "")
          : f.type === "date"
            ? "2026-08-20"
            : f.type === "yes_no"
              ? "Yes"
              : f.type === "number" || f.type === "money"
                ? "100"
                : "",
      ),
    ];
    ws.addRow(headers).eachCell((cell) => {
      cell.font = { name: "Arial", bold: true, color: { argb: "FFFFFFFF" } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF252D52" } };
    });
    ws.addRow(example).eachCell((cell) => {
      cell.font = { name: "Arial", italic: true, color: { argb: "FF9497B5" } };
    });
    ws.addRow([]);
    const notes = [
      "name, phone, and company_name are required for every row.",
      ...config.fields
        .filter((f) => f.required && !["phone"].includes(f.key))
        .map((f) => `${headerOf(f)} is required too.`),
      ...config.fields
        .filter((f) => !f.hidden && hasOptions(f.type) && headers.includes(headerOf(f)))
        .map((f) => `${headerOf(f)} must be one of: ${options(f).join(", ")}`),
      "A company_name that already exists will be reused; otherwise a new company is created.",
      "Delete the example row (row 2) before importing your real leads.",
    ];
    for (const n of notes) ws.addRow([n]).getCell(1).font = { name: "Arial", size: 10, italic: true };
    headers.forEach((h, i) => {
      ws.getColumn(i + 1).width = Math.max(14, h.length + 4);
    });
    const buf = await wb.xlsx.writeBuffer();
    return c.body(buf as ArrayBuffer, 200, {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": "attachment; filename=leads_import_template.xlsx",
    });
  })

  .get("/export", async (c) => {
    const user = c.get("user");
    const rows = await db
      .select({ ...listColumns, source: leads.source, custom: leads.custom })
      .from(leads)
      .leftJoin(owner, eq(owner.id, leads.ownerId))
      .leftJoin(companies, eq(companies.id, leads.companyId))
      .leftJoin(followManager, eq(followManager.id, leads.followupManagerId))
      .where(visibleLeads(user))
      .orderBy(desc(leads.createdAt));
    await logActivity(db, user, "Report Exported", "lead", null, `${rows.length} leads`);
    const config = await leadConfig();
    const people = new Map(
      (await db.select({ id: users.id, name: users.name }).from(users)).map((u) => [u.id, u.name]),
    );
    const own = config.fields.filter((f) => !f.builtIn && !f.hidden && f.type !== "file");
    // Built-in columns keep their names, so spreadsheets made from this file keep working.
    const text = (key: string, value: string | null) => {
      const f = findField(config, key);
      return f ? showValue(f, value) : value;
    };
    const { istStamp } = await import("@crm/shared/time");
    type Row = (typeof rows)[number];
    const columns: Array<[head: string, read: (l: Row) => unknown, field?: string]> = [
      ["company", (l) => l.companyName],
      ["contact_name", (l) => l.name],
      ["phone", (l) => l.phone],
      ["email", (l) => l.email, "email"],
      ["source", (l) => l.source, "source"],
      ["stage", (l) => stageLabel(config, l.stage)],
      ["interest_level", (l) => text("interestLevel", l.interestLevel), "interestLevel"],
      ["priority", (l) => text("priority", l.priority), "priority"],
      ["budget_range", (l) => text("budgetRange", l.budgetRange), "budgetRange"],
      ["tags", (l) => l.tags, "tags"],
      ["follow_up_date", (l) => l.followUpDate],
      ["created_at", (l) => istStamp(l.createdAt)],
      ...own.map((f): [string, (l: Row) => unknown] => [
        f.label,
        // Plain numbers, so a spreadsheet can add them up.
        (l) =>
          f.type === "number" || f.type === "money"
            ? l.custom[f.key]
            : showValue(f, l.custom[f.key], (id) => people.get(id)),
      ]),
    ];
    const used = columns.filter(([, , field]) => !field || isShown(config, field));
    const lines = [used.map(([h]) => csvCell(h)).join(",")].concat(
      rows.map((l) => used.map(([, read]) => csvCell(read(l))).join(",")),
    );
    return c.body(`${lines.join("\r\n")}\r\n`, 200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": "attachment; filename=leads_export.csv",
    });
  })

  .get("/:id", v("param", idParam), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const row = (
      await db
        .select({ lead: leads, ownerName: owner.name })
        .from(leads)
        .leftJoin(owner, eq(owner.id, leads.ownerId))
        .where(and(eq(leads.id, id), visibleLeads(user)))
        .limit(1)
    )[0];
    if (!row) throw notFound("Lead not found, or it's not visible to your account.");
    const lead = row.lead;
    const config = await leadConfig();

    const [contact, company, companyContacts, calls, timeline, shares] = await Promise.all([
      lead.contactId
        ? db
            .select()
            .from(contacts)
            .where(eq(contacts.id, lead.contactId))
            .then((r) => r[0] ?? null)
        : null,
      lead.companyId
        ? db
            .select()
            .from(companies)
            .where(eq(companies.id, lead.companyId))
            .then((r) => r[0] ?? null)
        : null,
      lead.companyId
        ? db
            .select()
            .from(contacts)
            .where(eq(contacts.companyId, lead.companyId))
            .orderBy(desc(contacts.isPrimary), asc(contacts.name))
        : [],
      db
        .select({
          id: callLogs.id,
          outcome: callLogs.outcome,
          note: callLogs.note,
          createdAt: callLogs.createdAt,
          userName: users.name,
        })
        .from(callLogs)
        .leftJoin(users, eq(users.id, callLogs.userId))
        .where(eq(callLogs.leadId, id))
        .orderBy(desc(callLogs.createdAt), desc(callLogs.id)),
      db
        .select()
        .from(leadActivities)
        .where(eq(leadActivities.leadId, id))
        .orderBy(desc(leadActivities.createdAt), desc(leadActivities.id)),
      db
        .select({ userId: leadShares.userId, name: users.name, role: users.role })
        .from(leadShares)
        .innerJoin(users, eq(users.id, leadShares.userId))
        .where(eq(leadShares.leadId, id))
        .orderBy(asc(users.name)),
    ]);

    let followup: null | {
      manager: string;
      requester: string;
      forMe: boolean;
      byMe: boolean;
      note: string | null;
      date: string | null;
      managerId: number;
    } = null;
    if (lead.followupManagerId) {
      const people = await db
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(inArray(users.id, [lead.followupManagerId, lead.followupRequestedBy ?? 0]));
      const name = (uid: number | null) => people.find((p) => p.id === uid)?.name;
      followup = {
        managerId: lead.followupManagerId,
        manager: name(lead.followupManagerId) ?? "a manager",
        requester: name(lead.followupRequestedBy) ?? "A former user",
        forMe: lead.followupManagerId === user.id,
        byMe: lead.followupRequestedBy === user.id,
        note: lead.followupNote,
        date: lead.followUpDate,
      };
    }

    const isOwner = lead.ownerId === user.id;
    let shareable: Array<{ id: number; name: string; role: string }> = [];
    if (isOwner) {
      const sharedIds = new Set(shares.map((s) => s.userId));
      const pool = await db
        .select({ id: users.id, name: users.name, role: users.role })
        .from(users)
        .where(user.role === "manager" ? undefined : eq(users.role, "telecaller"))
        .orderBy(asc(users.name));
      shareable = pool.filter((u) => u.id !== user.id && !sharedIds.has(u.id));
    }
    const [followupManagers, telecallers] = await Promise.all([
      db
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(and(eq(users.role, "manager"), ne(users.id, user.id)))
        .orderBy(asc(users.name)),
      user.role === "manager" && !lead.ownerId
        ? db
            .select({ id: users.id, name: users.name })
            .from(users)
            .where(eq(users.role, "telecaller"))
            .orderBy(asc(users.name))
        : Promise.resolve([] as Array<{ id: number; name: string }>),
    ]);

    return c.json({
      lead: { ...lead, ownerName: row.ownerName },
      contact,
      company,
      companyContacts,
      calls,
      timeline,
      shares,
      shareable,
      followup,
      followupManagers,
      telecallers,
      can: {
        share: isOwner,
        delete: isOwner || user.role === "manager",
        assign: user.role === "manager" && !lead.ownerId,
        askManager: user.role !== "manager",
        closeFollowup:
          !!lead.followupManagerId && (user.role === "manager" || lead.followupRequestedBy === user.id),
        createProject:
          user.modules.includes("projects") &&
          user.role === "manager" &&
          findStage(config, lead.stage)?.kind === "won",
        visit:
          user.modules.includes("field_visits") && (user.role === "manager" || user.role === "field_sales"),
      },
    });
  })

  // Opening a lead clears its "asked you to follow up" notification. A separate call, so that
  // hover-preloading a lead page does not mark anything read.
  .post("/:id/seen", v("param", idParam), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    await getVisibleLead(db, user, id);
    await markRead(db, user.id, { leadId: id });
    return c.json({ ok: true });
  })

  .patch(
    "/:id",
    v("param", idParam),
    v("json", z.object({ ...leadFieldsSchema, stage: str(50), lostReason: str(100) })),
    async (c) => c.json(await updateLead(c.get("user"), c.req.valid("param").id, c.req.valid("json"))),
  )

  .delete("/:id", v("param", idParam), async (c) =>
    c.json(await deleteLeadRow(c.get("user"), c.req.valid("param").id)),
  )

  .post(
    "/:id/stage",
    v("param", idParam),
    v("json", z.object({ stage: z.string().max(120), lostReason: str(120) })),
    async (c) => {
      const user = c.get("user");
      const { id } = c.req.valid("param");
      const { stage, lostReason: reason } = c.req.valid("json");
      return c.json(
        await transaction(async (tx) => {
          const config = await leadConfig(tx);
          const lead = await getVisibleLead(tx, user, id);
          const problem = moveProblem(config, lead.stage, stage, mover(user));
          if (problem) throw badRequest(problem);
          // v2: no write and no log when the stage is unchanged (SPEC C8).
          if (lead.stage === stage) return { ok: true, changed: false };
          const lostReason = lostReasonFor(config, stage, reason, lead.lostReason);
          await tx.update(leads).set({ stage, lostReason, updatedAt: new Date() }).where(eq(leads.id, id));
          const why = lostReason ? ` (${optionLabel(config.lists.lostReasons, lostReason)})` : "";
          const detail = `${stageLabel(config, lead.stage)} → ${stageLabel(config, stage)}${why}`;
          await logLeadEvent(tx, user, id, "Stage Changed", detail);
          await logActivity(tx, user, "Stage Changed", "lead", id, lead.name, detail);
          return { ok: true, changed: true };
        }),
      );
    },
  )

  .post(
    "/:id/link-company",
    v("param", idParam),
    v("json", z.object({ companyId: optId, companyName: str(300) })),
    async (c) => {
      const user = c.get("user");
      const { id } = c.req.valid("param");
      const body = c.req.valid("json");
      if (!body.companyId && !body.companyName) throw badRequest("Enter a company name to link.");
      return c.json(
        await transaction(async (tx) => {
          const lead = await getVisibleLead(tx, user, id); // v2: visibility check (SPEC S3)
          let companyId = body.companyId;
          const now = new Date();
          if (companyId) {
            found(
              (await tx.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId)))[0],
              "Selected company not found.",
            );
          } else {
            const created = (
              await tx
                .insert(companies)
                .values({
                  name: body.companyName,
                  status: await newCompanyStatus(tx),
                  accountOwnerId: user.id,
                  createdAt: now,
                  updatedAt: now,
                })
                .returning({ id: companies.id })
            )[0]!;
            companyId = created.id;
            await logActivity(tx, user, "Company Created", "company", companyId, body.companyName);
          }
          let contactId = lead.contactId;
          if (!contactId) {
            const created = (
              await tx
                .insert(contacts)
                .values({
                  companyId,
                  name: lead.name,
                  designation: lead.designation,
                  phone: lead.phone,
                  alternatePhone: lead.alternatePhone,
                  email: lead.email,
                  isPrimary: true,
                  createdAt: now,
                })
                .returning({ id: contacts.id })
            )[0]!;
            contactId = created.id;
            await logActivity(tx, user, "Contact Created", "contact", contactId, lead.name);
          }
          await tx.update(leads).set({ companyId, contactId, updatedAt: now }).where(eq(leads.id, id));
          await logLeadEvent(tx, user, id, "Linked to Company", body.companyName);
          return { ok: true, message: "Lead linked to company." };
        }),
      );
    },
  )

  .post(
    "/:id/calls",
    v("param", idParam),
    v("json", z.object({ outcome: str(200), note: str(5000) })),
    async (c) => {
      const user = c.get("user");
      const { id } = c.req.valid("param");
      const { outcome, note } = c.req.valid("json");
      return c.json(
        await transaction(async (tx) => {
          const lead = await getVisibleLead(tx, user, id);
          await tx.insert(callLogs).values({ leadId: id, outcome, note, userId: user.id });
          await logLeadEvent(tx, user, id, "Called", `${outcome}${note ? ` — ${note}` : ""}`);
          await logActivity(tx, user, "Lead Edited", "lead", id, lead.name, `Call logged: ${outcome}`);
          return { ok: true, message: "Call logged." };
        }),
      );
    },
  )

  .post(
    "/:id/assign",
    managerOnly,
    v("param", idParam),
    v("json", z.object({ ownerId: optId })),
    async (c) => {
      const user = c.get("user");
      const { id } = c.req.valid("param");
      const { ownerId } = c.req.valid("json");
      return c.json(
        await transaction(async (tx) => {
          const lead = await getVisibleLead(tx, user, id);
          if (lead.ownerId)
            throw badRequest(
              "This lead already has an owner. Use “Share access” to give someone else access instead of reassigning it.",
            );
          let ownerName = "Unassigned";
          if (ownerId) {
            // v2: the new owner must exist (SPEC S9)
            const o = found(
              (await tx.select({ name: users.name }).from(users).where(eq(users.id, ownerId)))[0],
              "That user doesn't exist.",
            );
            ownerName = o.name;
          }
          await tx.update(leads).set({ ownerId }).where(eq(leads.id, id));
          await logLeadEvent(tx, user, id, "Lead Assigned", ownerName);
          await logActivity(tx, user, "Lead Assigned", "lead", id, lead.name, ownerName);
          if (ownerId && ownerId !== user.id)
            await notify(tx, {
              userId: ownerId,
              kind: "lead_assigned",
              leadId: id,
              actorId: user.id,
              title: `${user.name} gave you a lead`,
              body: lead.name,
            });
          return { ok: true, message: "Lead assignment updated." };
        }),
      );
    },
  )

  .post(
    "/:id/followup",
    v("param", idParam),
    v("json", z.object({ managerId: optId, followUpDate: str(10), note: z.string().default("") })),
    async (c) => {
      const user = c.get("user");
      const { id } = c.req.valid("param");
      const body = c.req.valid("json");
      return c.json(
        await transaction(async (tx) => {
          const lead = await getVisibleLead(tx, user, id);
          const manager = body.managerId
            ? (
                await tx
                  .select({ id: users.id, name: users.name })
                  .from(users)
                  .where(and(eq(users.id, body.managerId), eq(users.role, "manager")))
              )[0]
            : undefined;
          if (!manager || manager.id === user.id)
            throw badRequest("Choose a manager to follow up on this lead.");
          const when = body.followUpDate || todayIst();
          if (!isIsoDate(when)) throw badRequest("Enter a valid follow-up date.");
          if (when < todayIst()) throw badRequest("Choose a follow-up date of today or later.");
          const note = body.note.split(/\s+/).filter(Boolean).join(" ").slice(0, 500);
          const config = await leadConfig(tx);
          const stage = isClosed(config, lead.stage) ? lead.stage : (config.followUpStage ?? lead.stage);
          const now = new Date();
          await tx
            .update(leads)
            .set({
              stage,
              followUpDate: when,
              followupManagerId: manager.id,
              followupRequestedBy: user.id,
              followupNote: note,
              followupRequestedAt: now,
              updatedAt: now,
            })
            .where(eq(leads.id, id));
          // A new request replaces any earlier unread one for this lead.
          const cleared = await tx
            .delete(notifications)
            .where(and(eq(notifications.leadId, id), isNull(notifications.readAt)))
            .returning({ userId: notifications.userId });
          afterCommit(() => pushCounts(...cleared.map((r) => r.userId)));
          await notify(tx, {
            userId: manager.id,
            kind: "lead_followup",
            leadId: id,
            actorId: user.id,
            title: `${user.name} asked you to follow up`,
            body: note ? `${lead.name}: ${note}` : lead.name,
          });
          if (stage !== lead.stage) {
            // v2: the stage change is logged (SPEC C8).
            const detail = `${stageLabel(config, lead.stage)} → ${stageLabel(config, stage)}`;
            await logLeadEvent(tx, user, id, "Stage Changed", detail);
            await logActivity(tx, user, "Stage Changed", "lead", id, lead.name, detail);
          }
          const detail = `Handed to ${manager.name} for ${when}${note ? `: ${note}` : ""}`;
          await logLeadEvent(tx, user, id, "Follow-up Requested", detail);
          await logActivity(tx, user, "Follow-up Requested", "lead", id, lead.name, detail);
          return { ok: true, message: `${manager.name} has been asked to follow up on ${when}.` };
        }),
      );
    },
  )

  .delete("/:id/followup", v("param", idParam), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    return c.json(
      await transaction(async (tx) => {
        const lead = await getVisibleLead(tx, user, id);
        if (!lead.followupManagerId) return { ok: true, message: "" };
        if (user.role !== "manager" && lead.followupRequestedBy !== user.id)
          throw forbidden("Only a manager or the person who asked can close this follow-up request.");
        const done = user.role === "manager";
        await tx
          .update(leads)
          .set({
            followupManagerId: null,
            followupRequestedBy: null,
            followupNote: null,
            followupRequestedAt: null,
            updatedAt: new Date(),
          })
          .where(eq(leads.id, id));
        const read = await tx
          .update(notifications)
          .set({ readAt: new Date() })
          .where(and(eq(notifications.leadId, id), isNull(notifications.readAt)))
          .returning({ userId: notifications.userId });
        afterCommit(() => pushCounts(...read.map((r) => r.userId)));
        await logLeadEvent(tx, user, id, done ? "Follow-up Handled" : "Follow-up Request Withdrawn", "");
        return { ok: true, message: done ? "Follow-up marked as handled." : "Follow-up request withdrawn." };
      }),
    );
  })

  .post("/:id/shares", v("param", idParam), v("json", z.object({ userId: optId })), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const { userId } = c.req.valid("json");
    return c.json(
      await transaction(async (tx) => {
        const lead = found((await tx.select().from(leads).where(eq(leads.id, id)))[0], "Lead not found.");
        if (lead.ownerId !== user.id) throw forbidden("Only the lead's owner can share access to it.");
        if (!userId) throw badRequest("Choose a person to share this lead with.");
        if (userId === user.id) throw badRequest("You already have access to your own lead.");
        const grantee = found(
          (
            await tx
              .select({ id: users.id, name: users.name, role: users.role })
              .from(users)
              .where(eq(users.id, userId))
          )[0],
          "That user doesn't exist.",
        );
        if (user.role === "telecaller" && grantee.role === "manager")
          throw badRequest(
            "Telecallers can only share leads with other telecallers — managers already see every telecaller's leads.",
          );
        await tx.insert(leadShares).values({ leadId: id, userId, grantedBy: user.id }).onConflictDoNothing();
        await logLeadEvent(tx, user, id, "Access Granted", grantee.name);
        await logActivity(tx, user, "Access Granted", "lead", id, lead.name, `Shared with ${grantee.name}`);
        return { ok: true, message: `${grantee.name} can now see and edit this lead.` };
      }),
    );
  })

  .delete(
    "/:id/shares/:userId",
    v(
      "param",
      z.object({ id: z.coerce.number().int().positive(), userId: z.coerce.number().int().positive() }),
    ),
    async (c) => {
      const user = c.get("user");
      const { id, userId } = c.req.valid("param");
      return c.json(
        await transaction(async (tx) => {
          const lead = found((await tx.select().from(leads).where(eq(leads.id, id)))[0], "Lead not found.");
          if (lead.ownerId !== user.id) throw forbidden("Only the lead's owner can revoke access.");
          const removed = await tx
            .delete(leadShares)
            .where(and(eq(leadShares.leadId, id), eq(leadShares.userId, userId)))
            .returning({ id: leadShares.id });
          if (removed.length) {
            // v2: only logged when a share existed (SPEC C8)
            const revoked = (
              await tx.select({ name: users.name }).from(users).where(eq(users.id, userId))
            )[0];
            await logLeadEvent(tx, user, id, "Access Revoked", revoked?.name ?? "");
            await logActivity(
              tx,
              user,
              "Access Revoked",
              "lead",
              id,
              lead.name,
              revoked ? `Revoked from ${revoked.name}` : "",
            );
          }
          return { ok: true, message: "Access revoked." };
        }),
      );
    },
  );
