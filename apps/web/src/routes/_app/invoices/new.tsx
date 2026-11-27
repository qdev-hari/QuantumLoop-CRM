import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { InvoiceForm, newInvoiceState } from "@/features/invoices/invoice-form";
import { nextNumberQuery, requireManager, settingsQuery } from "@/features/invoices/queries";

export const Route = createFileRoute("/_app/invoices/new")({
  beforeLoad: requireManager,
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.fetchQuery(nextNumberQuery),
      context.queryClient.ensureQueryData(settingsQuery),
    ]),
  component: NewInvoiceRoute,
});

function NewInvoiceRoute() {
  const { data: next } = useSuspenseQuery(nextNumberQuery);
  const { data: settings } = useSuspenseQuery(settingsQuery);
  // The suggestion is taken once, when the form opens (as in Flask).
  const [initial] = useState(() => newInvoiceState(next.invoiceNo, settings.settings));
  return <InvoiceForm initial={initial} />;
}
