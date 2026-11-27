// Global search (SPEC 7). v2: leads follow lead visibility (SPEC S1).
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../../db/client";
import { companies, contacts, invoices, leads } from "../../db/schema";
import { router } from "../../lib/context";
import { ilike } from "../../lib/sqlx";
import { v } from "../../lib/validate";
import { visibleLeads } from "../leads/policy";

export const searchRoutes = router().get(
  "/",
  v("query", z.object({ q: z.string().default("") })),
  async (c) => {
    const user = c.get("user");
    const q = c.req.valid("query").q.trim();
    const empty = { q, companies: [], contacts: [], leads: [], invoices: [] };
    if (q.length < 2) return c.json(empty);
    const [companyRows, contactRows, leadRows, invoiceRows] = await Promise.all([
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
          sql`(${ilike(companies.name, q)} OR ${ilike(companies.gstin, q)} OR ${ilike(companies.email, q)} OR ${ilike(companies.phone, q)})`,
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
          sql`(${ilike(contacts.name, q)} OR ${ilike(contacts.phone, q)} OR ${ilike(contacts.email, q)})`,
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
            visibleLeads(user),
            sql`(${ilike(leads.name, q)} OR ${ilike(leads.phone, q)} OR ${ilike(leads.email, q)} OR ${ilike(companies.name, q)})`,
          ),
        )
        .orderBy(desc(leads.createdAt))
        .limit(25),
      user.role === "manager"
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
    ]);
    return c.json({
      q,
      companies: companyRows,
      contacts: contactRows,
      leads: leadRows,
      invoices: invoiceRows,
    });
  },
);
