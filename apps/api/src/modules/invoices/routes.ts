// Invoices and invoice/company settings (SPEC 9, app.py L3918-4122). Manager only throughout.
import { INVOICE_STATES } from "@crm/shared/enums";
import { asc, desc, eq, sql } from "drizzle-orm";
import { db } from "../../db/client";
import { companies, companySettings, invoiceItems, invoices, users } from "../../db/schema";
import { logActivity } from "../../lib/audit";
import { router } from "../../lib/context";
import { badRequest, conflict, forbidden, found } from "../../lib/errors";
import { attachment, renderPdf } from "../../lib/pdf";
import { countInt, ilike } from "../../lib/sqlx";
import { transaction } from "../../lib/tx";
import { idParam, v } from "../../lib/validate";
import { syncRenewalInvoice } from "../renewals/invoice-link";
import { invoiceBody, listQuery, settingsBody } from "./schemas";
import {
  assertCompany,
  assertNumberFree,
  DUPLICATE_NUMBER,
  defaultPrefix,
  getSettings,
  homeState,
  invoiceSummary,
  isUniqueViolation,
  lockNumbering,
  nextInvoiceNo,
  pdfFileName,
  pdfPayload,
  readInvoiceForm,
  settingsView,
} from "./service";

const NOT_FOUND = "Invoice not found.";

/** Run a write, turning a unique violation on invoice_no into the Flask message (409). */
async function guardNumber<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict(DUPLICATE_NUMBER);
    throw err;
  }
}

async function loadItems(invoiceId: number) {
  return db
    .select({
      id: invoiceItems.id,
      itemName: invoiceItems.itemName,
      code: invoiceItems.code,
      qty: invoiceItems.qty,
      rate: invoiceItems.rate,
      taxPct: invoiceItems.taxPct,
    })
    .from(invoiceItems)
    .where(eq(invoiceItems.invoiceId, invoiceId))
    .orderBy(asc(invoiceItems.id));
}

const balanceExpr = sql<number>`(${invoices.totalAmount} - ${invoices.receivedAmount})::float8`;

// Access is decided by the Invoices module (app.ts), not by level.
export const invoicesRoutes = router()

  // Newest first (Flask: ORDER BY id DESC). v2: optional search by number, bill name or company.
  .get("/", v("query", listQuery), async (c) => {
    const q = c.req.valid("query");
    const term = q.q?.trim();
    const where = term
      ? sql`(${ilike(invoices.invoiceNo, term)} OR ${ilike(invoices.billName, term)} OR ${ilike(companies.name, term)})`
      : undefined;
    const [items, [count]] = await Promise.all([
      db
        .select({
          id: invoices.id,
          invoiceNo: invoices.invoiceNo,
          invoiceDate: invoices.invoiceDate,
          billName: invoices.billName,
          companyId: invoices.companyId,
          companyName: companies.name,
          totalAmount: invoices.totalAmount,
          receivedAmount: invoices.receivedAmount,
          balance: balanceExpr,
          createdAt: invoices.createdAt,
        })
        .from(invoices)
        .leftJoin(companies, eq(companies.id, invoices.companyId))
        .where(where)
        .orderBy(desc(invoices.id))
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize),
      db
        .select({ n: countInt() })
        .from(invoices)
        .leftJoin(companies, eq(companies.id, invoices.companyId))
        .where(where),
    ]);
    return c.json({ items, total: count?.n ?? 0, page: q.page, pageSize: q.pageSize });
  })

  // Offered when the form opens; the number is generated again on save if left blank.
  .get("/next-number", async (c) => {
    const settings = await getSettings(db);
    return c.json({
      invoiceNo: await nextInvoiceNo(db, settings.invoicePrefix),
      // The form shows which tax applies as the shipping state is chosen.
      homeState: homeState(settings),
    });
  })

  .post("/", v("json", invoiceBody), async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");
    const { fields, items } = readInvoiceForm(body, "", homeState(await getSettings(db)));
    const result = await guardNumber(() =>
      transaction(async (tx) => {
        await assertCompany(tx, fields.companyId);
        // One numbering at a time: the next number is read and inserted under the same lock (SPEC C6).
        await lockNumbering(tx);
        const settings = await getSettings(tx);
        const invoiceNo = fields.invoiceNo || (await nextInvoiceNo(tx, settings.invoicePrefix));
        await assertNumberFree(tx, invoiceNo);
        const [row] = await tx
          .insert(invoices)
          .values({ ...fields, invoiceNo, createdBy: user.id })
          .returning({ id: invoices.id });
        const id = row!.id;
        await tx.insert(invoiceItems).values(items.map((x) => ({ ...x, invoiceId: id })));
        await logActivity(tx, user, "Invoice Created", "invoice", id, invoiceNo, fields.billName);
        await syncRenewalInvoice(
          tx,
          user,
          { id, invoiceNo, total: fields.totalAmount, received: fields.receivedAmount },
          body.renewalId,
        );
        return { id, invoiceNo };
      }),
    );
    return c.json({ ...result, message: `Invoice ${result.invoiceNo} created.` });
  })

  .get("/:id", v("param", idParam), async (c) => {
    const { id } = c.req.valid("param");
    const row = found(
      (
        await db
          .select({ invoice: invoices, companyName: companies.name, createdByName: users.name })
          .from(invoices)
          .leftJoin(companies, eq(companies.id, invoices.companyId))
          .leftJoin(users, eq(users.id, invoices.createdBy))
          .where(eq(invoices.id, id))
      )[0],
      NOT_FOUND,
    );
    const items = await loadItems(id);
    const summary = invoiceSummary(row.invoice, items);
    return c.json({
      invoice: { ...row.invoice, companyName: row.companyName, createdByName: row.createdByName },
      items: items.map((it, i) => ({ ...it, amount: summary.lineAmounts[i] ?? 0 })),
      summary: {
        inter: summary.inter,
        taxable: summary.taxable,
        cgst: summary.cgst,
        sgst: summary.sgst,
        igst: summary.igst,
        taxTotal: summary.taxTotal,
        grandTotal: summary.grandTotal,
        received: summary.received,
        balance: summary.balance,
        headerPct: summary.headerPct,
        mixedRates: summary.mixedRates,
      },
      /** The stored ship state is not one of the listed states (kept from before the list existed). */
      legacyShipState:
        !!row.invoice.shipState && !(INVOICE_STATES as readonly string[]).includes(row.invoice.shipState),
      homeState: homeState(await getSettings(db)),
    });
  })

  // Replaces every field and every item. A blank number keeps the old one.
  .patch("/:id", v("param", idParam), v("json", invoiceBody), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const result = await guardNumber(() =>
      transaction(async (tx) => {
        const existing = found(
          (await tx.select().from(invoices).where(eq(invoices.id, id)).for("update"))[0],
          NOT_FOUND,
        );
        const { fields, items } = readInvoiceForm(
          body,
          existing.shipState ?? "",
          homeState(await getSettings(tx)),
        );
        await assertCompany(tx, fields.companyId);
        const invoiceNo = fields.invoiceNo || existing.invoiceNo;
        await assertNumberFree(tx, invoiceNo, id);
        await tx
          .update(invoices)
          .set({ ...fields, invoiceNo })
          .where(eq(invoices.id, id));
        await tx.delete(invoiceItems).where(eq(invoiceItems.invoiceId, id));
        await tx.insert(invoiceItems).values(items.map((x) => ({ ...x, invoiceId: id })));
        await logActivity(tx, user, "Invoice Updated", "invoice", id, invoiceNo, fields.billName);
        await syncRenewalInvoice(tx, user, {
          id,
          invoiceNo,
          total: fields.totalAmount,
          received: fields.receivedAmount,
        });
        return { id, invoiceNo };
      }),
    );
    return c.json({ ...result, message: `Invoice ${result.invoiceNo} updated.` });
  })

  .delete("/:id", v("param", idParam), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const invoiceNo = await transaction(async (tx) => {
      const inv = found(
        (await tx.select({ invoiceNo: invoices.invoiceNo }).from(invoices).where(eq(invoices.id, id)))[0],
        NOT_FOUND,
      );
      await tx.delete(invoices).where(eq(invoices.id, id)); // items cascade
      await logActivity(tx, user, "Invoice Deleted", "invoice", id, inv.invoiceNo);
      return inv.invoiceNo;
    });
    return c.json({ ok: true, message: `Invoice ${invoiceNo} deleted.` });
  })

  // ?inline=1 opens it in the browser instead of downloading.
  .get("/:id/pdf", v("param", idParam), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const inv = found((await db.select().from(invoices).where(eq(invoices.id, id)))[0], NOT_FOUND);
    const [items, settings] = await Promise.all([loadItems(id), getSettings(db)]);
    const pdf = await renderPdf("invoice", pdfPayload(inv, items, settingsView(settings)));
    await logActivity(db, user, "Invoice Downloaded", "invoice", id, inv.invoiceNo);
    const inline = c.req.query("inline") === "1";
    return c.body(pdf as Uint8Array<ArrayBuffer>, 200, {
      "Content-Type": "application/pdf",
      "Content-Disposition": attachment(pdfFileName(inv.invoiceNo), inline),
      "Cache-Control": "private, no-store",
    });
  });

export const settingsRoutes = router()

  .get("/company", async (c) => {
    return c.json({ settings: settingsView(await getSettings(db)) });
  })

  .put("/company", v("json", settingsBody), async (c) => {
    const user = c.get("user");
    const f = c.req.valid("json");
    if (!f.name) throw badRequest("Company name is required.", { name: "Company name is required." });
    const values = {
      name: f.name,
      addressLines: f.addressLines,
      website: f.website,
      gstin: f.gstin.toUpperCase(),
      pan: f.pan.toUpperCase(),
      bankName: f.bankName,
      ifsc: f.ifsc.toUpperCase(),
      accountNo: f.accountNo,
      bankBranch: f.bankBranch,
      upiId: f.upiId,
      defaultTerms: f.defaultTerms,
      defaultNotes: f.defaultNotes,
      invoicePrefix: f.invoicePrefix.toUpperCase() || defaultPrefix(),
    };
    const saved = await transaction(async (tx) => {
      const before = await getSettings(tx);
      if (values.name !== before.name && user.role !== "manager")
        throw forbidden("Only a manager can change the company name.");
      const [row] = await tx.update(companySettings).set(values).where(eq(companySettings.id, 1)).returning();
      // v2: Flask does not log settings changes.
      await logActivity(tx, user, "Company Settings Updated", "company_settings", 1, values.name);
      return row!;
    });
    return c.json({ settings: settingsView(saved), message: "Company invoice settings saved." });
  });
