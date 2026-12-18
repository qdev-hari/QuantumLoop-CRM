// Global search (SPEC 7). v2: leads follow lead visibility (SPEC S1).
import type { ModuleKey } from "@crm/shared/access";
import { caseNumber } from "@crm/shared/records";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../../db/client";
import { borrowers, cases, companies, contacts, invoices, leads, lenders } from "../../db/schema";
import { type CurrentUser, router } from "../../lib/context";
import { ilike } from "../../lib/sqlx";
import { v } from "../../lib/validate";
import { visibleCases } from "../cases/policy";
import { caseMatchesText } from "../cases/search";
import { visibleLeads } from "../leads/policy";

/** Only cases the person may open: nobody finds a borrower by searching (BR-03). */
async function findCases(user: CurrentUser, q: string) {
  const rows = await db
    .select({
      id: cases.id,
      stage: cases.stage,
      reference: cases.reference,
      borrowerName: borrowers.name,
      area: borrowers.area,
      lenderName: lenders.name,
    })
    .from(cases)
    .innerJoin(borrowers, eq(borrowers.id, cases.borrowerId))
    .innerJoin(lenders, eq(lenders.id, cases.lenderId))
    .where(and(visibleCases(user), caseMatchesText(q)))
    .orderBy(desc(cases.updatedAt))
    .limit(25);
  return rows.map((r) => ({ ...r, number: caseNumber(r.id) }));
}

export const searchRoutes = router().get(
  "/",
  v("query", z.object({ q: z.string().default("") })),
  async (c) => {
    const user = c.get("user");
    const q = c.req.valid("query").q.trim();
    const empty = { q, companies: [], contacts: [], leads: [], invoices: [], cases: [] };
    const has = (m: ModuleKey) => user.modules.includes(m);
    // Adding a lead looks companies up too.
    const crm = has("companies") || has("leads");
    const none = sql`false`;
    if (q.length < 2) return c.json(empty);
    const [companyRows, contactRows, leadRows, invoiceRows, caseRows] = await Promise.all([
      db
        .select({
          id: companies.id,
          name: companies.name,
          city: companies.city,
          industry: companies.industry,
          gstin: companies.gstin,
          phone: companies.phone,
        })
        .from(companies)
        .where(
          crm
            ? sql`(${ilike(companies.name, q)} OR ${ilike(companies.gstin, q)} OR ${ilike(companies.email, q)} OR ${ilike(companies.phone, q)})`
            : none,
        )
        .orderBy(asc(companies.name))
        .limit(25),
      db
        .select({
          id: contacts.id,
          name: contacts.name,
          companyId: contacts.companyId,
          companyName: companies.name,
          phone: contacts.phone,
          email: contacts.email,
          designation: contacts.designation,
        })
        .from(contacts)
        .leftJoin(companies, eq(companies.id, contacts.companyId))
        .where(
          crm
            ? sql`(${ilike(contacts.name, q)} OR ${ilike(contacts.phone, q)} OR ${ilike(contacts.email, q)})`
            : none,
        )
        .orderBy(asc(contacts.name))
        .limit(25),
      db
        .select({
          id: leads.id,
          name: leads.name,
          phone: leads.phone,
          stage: leads.stage,
          companyName: companies.name,
          createdAt: leads.createdAt,
        })
        .from(leads)
        .leftJoin(companies, eq(companies.id, leads.companyId))
        .where(
          and(
            has("leads") ? visibleLeads(user) : none,
            sql`(${ilike(leads.name, q)} OR ${ilike(leads.phone, q)} OR ${ilike(leads.email, q)} OR ${ilike(companies.name, q)})`,
          ),
        )
        .orderBy(desc(leads.createdAt))
        .limit(25),
      user.role === "manager" && has("invoices")
        ? db
            .select({
              id: invoices.id,
              invoiceNo: invoices.invoiceNo,
              billName: invoices.billName,
              invoiceDate: invoices.invoiceDate,
              totalAmount: invoices.totalAmount,
            })
            .from(invoices)
            .where(sql`(${ilike(invoices.invoiceNo, q)} OR ${ilike(invoices.billName, q)})`)
            .orderBy(desc(invoices.id))
            .limit(25)
        : Promise.resolve([]),
      has("cases") ? findCases(user, q) : Promise.resolve([]),
    ]);
    return c.json({
      q,
      companies: companyRows,
      contacts: contactRows,
      leads: leadRows,
      invoices: invoiceRows,
      cases: caseRows,
    });
  },
);
