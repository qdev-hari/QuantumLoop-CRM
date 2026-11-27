import { createFileRoute } from "@tanstack/react-router";
import { InvoicesPage } from "@/features/invoices/invoices-page";
import { type InvoiceListSearch, invoicesQuery, requireManager } from "@/features/invoices/queries";

export const Route = createFileRoute("/_app/invoices/")({
  validateSearch: (s: Record<string, unknown>): InvoiceListSearch => {
    const q = typeof s.q === "string" && s.q.trim() ? s.q.trim() : undefined;
    const page = Number(s.page);
    return { q, page: Number.isInteger(page) && page > 1 ? page : undefined };
  },
  beforeLoad: requireManager,
  loaderDeps: ({ search }) => search,
  loader: ({ context, deps }) => context.queryClient.ensureQueryData(invoicesQuery(deps)),
  component: function InvoicesRoute() {
    return <InvoicesPage search={Route.useSearch()} />;
  },
});
