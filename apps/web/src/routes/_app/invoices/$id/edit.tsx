import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { editInvoiceState, InvoiceForm } from "@/features/invoices/invoice-form";
import { invoiceQuery, requireManager } from "@/features/invoices/queries";

export const Route = createFileRoute("/_app/invoices/$id/edit")({
  beforeLoad: requireManager,
  // Always load fresh data into the form.
  loader: ({ context, params }) => context.queryClient.fetchQuery(invoiceQuery(Number(params.id))),
  component: EditInvoiceRoute,
});

function EditInvoiceRoute() {
  const id = Number(Route.useParams().id);
  const { data } = useSuspenseQuery(invoiceQuery(id));
  const [initial] = useState(() => editInvoiceState(data));
  return <InvoiceForm key={id} initial={initial} homeState={data.homeState} invoiceId={id} />;
}
