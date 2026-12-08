// Keeps a renewal in step with the invoice raised for it. Called by the invoices module whenever
// an invoice is created or saved; it does nothing for invoices that are not linked to a renewal.
import { and, eq, isNull } from "drizzle-orm";
import { renewalCycles, renewalEvents } from "../../db/schema";
import type { CurrentUser } from "../../lib/context";
import type { Tx } from "../../lib/tx";

export async function syncRenewalInvoice(
  tx: Tx,
  me: CurrentUser,
  invoice: { id: number; invoiceNo: string; total: number; received: number },
  /** Set when the invoice was started from a renewal's "Create invoice". */
  renewalId?: number | null,
) {
  const say = (cycleId: number, body: string) =>
    tx.insert(renewalEvents).values({ cycleId, userId: me.id, kind: "status", body });

  if (renewalId && me.modules.includes("renewals")) {
    const [cycle] = await tx
      .select()
      .from(renewalCycles)
      .where(and(eq(renewalCycles.serviceId, renewalId), isNull(renewalCycles.closedAt)));
    if (cycle && cycle.invoiceId !== invoice.id) {
      const early = cycle.status === "upcoming" || cycle.status === "contacted";
      await tx
        .update(renewalCycles)
        .set({ invoiceId: invoice.id, ...(early ? { status: "invoiced" } : {}) })
        .where(eq(renewalCycles.id, cycle.id));
      await say(cycle.id, `Invoice ${invoice.invoiceNo} created`);
    }
  }

  // Paid in full: the renewal shows Paid. Renewing with the vendor is still a person's step.
  if (invoice.total > 0 && invoice.received >= invoice.total) {
    const open = await tx
      .select()
      .from(renewalCycles)
      .where(and(eq(renewalCycles.invoiceId, invoice.id), isNull(renewalCycles.closedAt)));
    for (const cycle of open) {
      if (cycle.status === "paid") continue;
      await tx.update(renewalCycles).set({ status: "paid" }).where(eq(renewalCycles.id, cycle.id));
      await say(cycle.id, `Invoice ${invoice.invoiceNo} paid in full`);
    }
  }
}
