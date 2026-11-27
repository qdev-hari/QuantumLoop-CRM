import { createFileRoute } from "@tanstack/react-router";
import { InvoiceDetailPage } from "@/features/invoices/invoice-detail";
import { invoiceQuery, requireManager } from "@/features/invoices/queries";

export const Route = createFileRoute("/_app/invoices/$id/")({
  beforeLoad: requireManager,
  loader: ({ context, params }) => context.queryClient.ensureQueryData(invoiceQuery(Number(params.id))),
  component: function InvoiceRoute() {
    const { id } = Route.useParams();
    return <InvoiceDetailPage id={Number(id)} />;
  },
});
