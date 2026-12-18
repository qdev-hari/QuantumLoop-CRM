// Companies and contacts (SPEC 6, app.py L3059-3265). Shared by every role; no row-level rules
// on companies themselves, but the leads listed on them follow lead visibility.
import { seesOthers } from "@crm/shared/access";
import { matchState } from "@crm/shared/enums";
import {
  COMPANY_BUILT_INS,
  cleanValue,
  findStage,
  firstStage,
  hasOptions,
  isBlank,
  missingFields,
  moveProblem,
  type RecordConfig,
} from "@crm/shared/records";
import { and, asc, desc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../../db/client";
import { activityLogs, companies, contacts, invoices, leads, projects, users } from "../../db/schema";
import { logActivity } from "../../lib/audit";
import { type CurrentUser, router } from "../../lib/context";
import { badRequest, found } from "../../lib/errors";
import { countInt, ilike, outer } from "../../lib/sqlx";
import { transaction } from "../../lib/tx";
import { idParam, optId, str, v } from "../../lib/validate";
import { cleanCustom, companyConfig } from "../customize/service";
import { dropFilesOf, tieFiles } from "../files/service";
import { visibleLeads } from "../leads/policy";
import { visibleProjects } from "../projects/policy";

const companyFields = z.object({
  name: str(300),
  industry: str(200),
  phone: str(50),
  alternatePhone: str(50),
  email: str(300),
  website: str(500),
  gbpLink: str(1000),
  notes: str(10_000),
  billingAddress: str(2000),
  address: str(2000),
  city: str(200),
  state: str(200),
  pincode: str(20),
  country: str(100),
  gstin: str(50),
  pan: str(50),
  cin: str(50),
  status: str(50),
  accountOwnerId: optId,
  custom: z.record(z.string(), z.unknown()).optional(),
});

/** Editing: an owner left out stays; null takes them away. */
const companyEdit = companyFields.extend({
  accountOwnerId: z.number().int().positive().nullable().optional(),
});
type CompanyRecord = typeof companies.$inferSelect;

function statusOrKeep(me: CurrentUser, config: RecordConfig, value: string, existing?: string | null) {
  if (!value) return existing || firstStage(config);
  if (value === existing) return value;
  if (!findStage(config, value)) throw badRequest("Choose a valid status.");
  const problem =
    existing &&
    moveProblem(config, existing, value, {
      manager: me.role === "manager",
      oversees: seesOthers(me.grants, "companies"),
    });
  if (problem) throw badRequest(problem, { status: problem });
  return value;
}

/** The company's own fields that show in the list, as filters: {"fieldKey":"option"}. */
function extraFilters(config: RecordConfig, given: string | undefined): SQL[] {
  if (!given) return [];
  let asked: Record<string, unknown>;
  try {
    asked = JSON.parse(given);
  } catch {
    throw badRequest("Those filters could not be read.");
  }
  const out: SQL[] = [];
  for (const f of config.fields) {
    const value = asked?.[f.key];
    if (f.builtIn || !f.inList || f.hidden || typeof value !== "string") continue;
    if (f.type === "yes_no")
      out.push(sql`(${companies.custom} ->> ${f.key}::text) = ${value === "yes" ? "true" : "false"}`);
    else if (hasOptions(f.type))
      out.push(
        f.type === "choice"
          ? sql`(${companies.custom} ->> ${f.key}::text) = ${value}`
          : sql`(${companies.custom} -> ${f.key}::text) ? ${value}`,
      );
  }
  return out;
}

function cleanCompany(
  me: CurrentUser,
  config: RecordConfig,
  given: Omit<z.infer<typeof companyFields>, "accountOwnerId">,
  existing?: CompanyRecord,
) {
  // A hidden field keeps what it had, whatever is sent.
  const f = { ...given };
  for (const b of config.fields)
    if (b.builtIn && b.hidden) Object.assign(f, { [b.key]: existing?.[b.key as "phone"] ?? "" });
  if (!f.name) throw badRequest("Company name is required.", { name: "Company name is required." });
  return {
    name: f.name,
    industry: f.industry,
    phone: f.phone,
    alternatePhone: f.alternatePhone,
    email: f.email,
    website: f.website,
    gbpLink: f.gbpLink,
    notes: f.notes,
    billingAddress: f.billingAddress,
    address: f.address,
    city: f.city,
    state: matchState(f.state, existing?.state ?? ""),
    pincode: f.pincode,
    country: f.country || "India",
    gstin: f.gstin.toUpperCase(),
    pan: f.pan.toUpperCase(),
    cin: f.cin.toUpperCase(),
    status: statusOrKeep(me, config, f.status, existing?.status),
  };
}

/** Required fields left empty. One that was already empty before it became required may stay so. */
function assertFilled(
  config: RecordConfig,
  now: Record<string, unknown>,
  custom: CompanyRecord["custom"],
  old?: CompanyRecord,
) {
  const was: Record<string, unknown> = { ...old?.custom, ...old };
  const missing = missingFields(
    "company",
    config,
    (k) => {
      const value = BUILT_IN.has(k) ? now[k] : custom[k];
      return old && isBlank(value) && isBlank(was[k]) ? "-" : value;
    },
    !old,
  );
  const first = Object.values(missing)[0];
  if (first) throw badRequest(first, missing);
  // The one built-in link: never an address that could run in a colleague's browser.
  const link = config.fields.find((f) => f.key === "gbpLink")!;
  if (now.gbpLink && now.gbpLink !== old?.gbpLink) {
    const r = cleanValue(link, now.gbpLink);
    if ("problem" in r) throw badRequest(r.problem, { gbpLink: r.problem });
  }
}
const BUILT_IN = new Set(COMPANY_BUILT_INS.map((b) => b.key));

const contactFields = z.object({
  name: str(300),
  designation: str(200),
  phone: str(50),
  alternatePhone: str(50),
  email: str(300),
  linkedin: str(500),
  notes: str(5000),
  isPrimary: z.boolean().default(false),
});

export const companiesRoutes = router()
  .get(
    "/",
    v(
      "query",
      z.object({
        q: z.string().optional(),
        status: z.string().optional(),
        where: z.string().max(2000).optional(),
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(200).default(50),
      }),
    ),
    async (c) => {
      const user = c.get("user");
      const q = c.req.valid("query");
      const term = q.q?.trim();
      const config = await companyConfig();
      const extra = extraFilters(config, q.where);
      const words = term
        ? sql`(${ilike(companies.name, term)} OR ${ilike(companies.industry, term)} OR ${ilike(companies.city, term)})`
        : undefined;
      const search = and(words, ...extra);
      const statusExpr = sql<string>`coalesce(${companies.status}, ${firstStage(config)}::text)`;
      const counts = await db
        .select({ s: statusExpr, n: countInt() })
        .from(companies)
        .where(search)
        .groupBy(sql`1`);
      const statusCounts = Object.fromEntries(config.stages.map((s) => [s.key, 0])) as Record<string, number>;
      for (const r of counts) statusCounts[r.s] = r.n;
      const statusFilter = q.status && findStage(config, q.status) ? q.status : undefined;
      const listed = config.fields.filter((f) => f.inList && !f.hidden && !f.builtIn);
      const where = and(search, statusFilter ? sql`${statusExpr} = ${statusFilter}` : undefined);
      const total = statusFilter
        ? (statusCounts[statusFilter] ?? 0)
        : Object.values(statusCounts).reduce((a, b) => a + b, 0);
      const items = await db
        .select({
          id: companies.id,
          name: companies.name,
          industry: companies.industry,
          city: companies.city,
          state: companies.state,
          phone: companies.phone,
          email: companies.email,
          status: statusExpr,
          custom: companies.custom,
          ownerId: companies.accountOwnerId,
          ownerName: users.name,
          contactCount: sql<number>`(SELECT count(*)::int FROM ${contacts} WHERE ${contacts.companyId} = ${outer(companies.id)})`,
          leadCount: sql<number>`(SELECT count(*)::int FROM ${leads} WHERE ${leads.companyId} = ${outer(companies.id)} AND ${visibleLeads(user)})`,
        })
        .from(companies)
        .leftJoin(users, eq(users.id, companies.accountOwnerId))
        .where(where)
        .orderBy(sql`lower(${companies.name})`, asc(companies.id))
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize);
      return c.json({
        items: items.map(({ custom, ...r }) => ({
          ...r,
          extra: Object.fromEntries(listed.map((f) => [f.key, custom[f.key] ?? null])),
        })),
        total,
        page: q.page,
        pageSize: q.pageSize,
        statusCounts,
        totalAll: Object.values(statusCounts).reduce((a, b) => a + b, 0),
      });
    },
  )

  // Add-lead duplicate check: at least 2 characters, name contains, up to 8 (SPEC 5.2).
  .get("/suggest", v("query", z.object({ q: z.string().default("") })), async (c) => {
    const term = c.req.valid("query").q.trim();
    if (term.length < 2) return c.json({ matches: [] });
    const matches = await db
      .select({
        id: companies.id,
        name: companies.name,
        industry: companies.industry,
        city: companies.city,
        address: companies.address,
        billingAddress: companies.billingAddress,
        state: companies.state,
      })
      .from(companies)
      .where(ilike(companies.name, term))
      .orderBy(asc(companies.name))
      .limit(8);
    return c.json({ matches });
  })

  // Lightweight list for pickers (visit form, invoice form, project form).
  .get("/options", async (c) => {
    const items = await db
      .select({
        id: companies.id,
        name: companies.name,
        city: companies.city,
        state: companies.state,
        address: companies.address,
        billingAddress: companies.billingAddress,
        gstin: companies.gstin,
        pan: companies.pan,
        website: companies.website,
      })
      .from(companies)
      .orderBy(sql`lower(${companies.name})`);
    return c.json({ items });
  })

  .get("/:id/contacts", v("param", idParam), async (c) => {
    const rows = await db
      .select({
        id: contacts.id,
        name: contacts.name,
        designation: contacts.designation,
        phone: contacts.phone,
        email: contacts.email,
        isPrimary: contacts.isPrimary,
      })
      .from(contacts)
      .where(eq(contacts.companyId, c.req.valid("param").id))
      .orderBy(desc(contacts.isPrimary), asc(contacts.name));
    return c.json({ contacts: rows });
  })

  .get("/:id", v("param", idParam), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const company = found(
      (
        await db
          .select({ company: companies, ownerName: users.name })
          .from(companies)
          .leftJoin(users, eq(users.id, companies.accountOwnerId))
          .where(eq(companies.id, id))
      )[0],
      "Company not found.",
    );
    const [contactRows, leadRows, invoiceRows, activity, projectRows] = await Promise.all([
      db
        .select()
        .from(contacts)
        .where(eq(contacts.companyId, id))
        .orderBy(desc(contacts.isPrimary), asc(contacts.name)),
      // v2: only leads the user can see (SPEC S2)
      db
        .select({
          id: leads.id,
          name: leads.name,
          stage: leads.stage,
          phone: leads.phone,
          interestLevel: leads.interestLevel,
          followUpDate: leads.followUpDate,
          ownerName: users.name,
          createdAt: leads.createdAt,
        })
        .from(leads)
        .leftJoin(users, eq(users.id, leads.ownerId))
        .where(and(eq(leads.companyId, id), visibleLeads(user)))
        .orderBy(desc(leads.createdAt)),
      user.role === "manager"
        ? db
            .select({
              id: invoices.id,
              invoiceNo: invoices.invoiceNo,
              invoiceDate: invoices.invoiceDate,
              totalAmount: invoices.totalAmount,
              receivedAmount: invoices.receivedAmount,
            })
            .from(invoices)
            .where(eq(invoices.companyId, id))
            .orderBy(desc(invoices.id))
        : Promise.resolve([]),
      db
        .select()
        .from(activityLogs)
        .where(and(eq(activityLogs.entityType, "company"), eq(activityLogs.entityId, id)))
        .orderBy(desc(activityLogs.createdAt))
        .limit(50),
      db
        .select({
          id: projects.id,
          name: projects.name,
          projectType: projects.projectType,
          status: projects.status,
          targetDate: projects.targetDate,
        })
        .from(projects)
        .where(and(eq(projects.companyId, id), visibleProjects(user)))
        .orderBy(desc(projects.id)),
    ]);
    return c.json({
      company: { ...company.company, ownerName: company.ownerName },
      contacts: contactRows,
      leads: leadRows,
      invoices: invoiceRows,
      activity,
      projects: projectRows,
    });
  })

  .post("/", v("json", companyFields), async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");
    return c.json(
      await transaction(async (tx) => {
        const config = await companyConfig(tx);
        const values = cleanCompany(user, config, body);
        const custom = await cleanCustom(tx, config, body.custom, {}, { me: user, type: "company" });
        assertFilled(config, values, custom);
        if (body.accountOwnerId)
          found(
            (await tx.select({ id: users.id }).from(users).where(eq(users.id, body.accountOwnerId)))[0],
            "That user doesn't exist.",
          );
        const now = new Date();
        const [row] = await tx
          .insert(companies)
          .values({
            ...values,
            custom,
            accountOwnerId: body.accountOwnerId ?? user.id,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: companies.id });
        await tieFiles(tx, "company", row!.id, config, custom);
        await logActivity(tx, user, "Company Created", "company", row!.id, values.name);
        return { id: row!.id, message: `${config.names.one} '${values.name}' added.` };
      }),
    );
  })

  .patch("/:id", v("param", idParam), v("json", companyEdit), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    return c.json(
      await transaction(async (tx) => {
        const existing = found(
          (await tx.select().from(companies).where(eq(companies.id, id)))[0],
          "Company not found.",
        );
        const config = await companyConfig(tx);
        const body = c.req.valid("json");
        const values = cleanCompany(user, config, body, existing);
        const custom = await cleanCustom(tx, config, body.custom, existing.custom, {
          me: user,
          type: "company",
        });
        assertFilled(config, values, custom, existing);
        // Left out: it stays. An empty one takes the owner away.
        const given = body.accountOwnerId;
        const accountOwnerId = given === undefined ? existing.accountOwnerId : given;
        if (accountOwnerId && accountOwnerId !== existing.accountOwnerId)
          found(
            (await tx.select({ id: users.id }).from(users).where(eq(users.id, accountOwnerId)))[0],
            "That user doesn't exist.",
          );
        await tx
          .update(companies)
          .set({ ...values, custom, accountOwnerId, updatedAt: new Date() })
          .where(eq(companies.id, id));
        await tieFiles(tx, "company", id, config, custom);
        await logActivity(tx, user, "Company Updated", "company", id, values.name);
        return { ok: true, message: `${config.names.one} updated.` };
      }),
    );
  })

  .delete("/:id", v("param", idParam), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    return c.json(
      await transaction(async (tx) => {
        const company = found(
          (await tx.select({ name: companies.name }).from(companies).where(eq(companies.id, id)))[0],
          "Company not found.",
        );
        const ids = (
          await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.companyId, id))
        ).map((r) => r.id);
        // v2: clear leads.contact_id for the deleted contacts too (SPEC 6)
        if (ids.length) await tx.update(leads).set({ contactId: null }).where(inArray(leads.contactId, ids));
        await dropFilesOf(tx, "company", [id]);
        await tx.delete(companies).where(eq(companies.id, id)); // contacts cascade; leads/visits/projects/invoices set null
        await logActivity(tx, user, "Company Deleted", "company", id, company.name);
        return { ok: true, message: `${(await companyConfig(tx)).names.one} and its contacts deleted.` };
      }),
    );
  })

  .post("/:id/contacts", v("param", idParam), v("json", contactFields), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const f = c.req.valid("json");
    if (!f.name) throw badRequest("Contact name is required.", { name: "Contact name is required." });
    return c.json(
      await transaction(async (tx) => {
        found(
          (await tx.select({ id: companies.id }).from(companies).where(eq(companies.id, id)))[0],
          "Company not found.",
        );
        if (f.isPrimary)
          await tx.update(contacts).set({ isPrimary: false }).where(eq(contacts.companyId, id));
        const [row] = await tx
          .insert(contacts)
          .values({ companyId: id, ...f })
          .returning({ id: contacts.id });
        await logActivity(tx, user, "Contact Created", "contact", row!.id, f.name);
        return { id: row!.id, message: `Contact '${f.name}' added.` };
      }),
    );
  });

export const contactsRoutes = router().delete("/:id", v("param", idParam), async (c) => {
  const user = c.get("user");
  const { id } = c.req.valid("param");
  return c.json(
    await transaction(async (tx) => {
      const row = (await tx.select({ name: contacts.name }).from(contacts).where(eq(contacts.id, id)))[0];
      await tx.update(leads).set({ contactId: null }).where(eq(leads.contactId, id));
      await tx.delete(contacts).where(eq(contacts.id, id));
      if (row) await logActivity(tx, user, "Contact Deleted", "contact", id, row.name);
      return { ok: true, message: "Contact deleted." };
    }),
  );
});
