import { renewalTypeLabel } from "@crm/shared/renewals";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";
import { InvoiceForm, newInvoiceState } from "@/features/invoices/invoice-form";
import {
  companyOptionsQuery,
  nextNumberQuery,
  requireManager,
  settingsQuery,
} from "@/features/invoices/queries";
import { renewalPeriod } from "@/features/renewals/extras";
import { renewalQuery } from "@/features/renewals/queries";

export const Route = createFileRoute("/_app/invoices/new")({
  // ?renewal=<id> starts the invoice from a renewal: the client and one line are filled in.
  validateSearch: z.object({ renewal: z.coerce.number().int().positive().optional().catch(undefined) }),
  beforeLoad: requireManager,
  loaderDeps: ({ search }) => ({ renewal: search.renewal }),
  loader: ({ context, deps }) =>
    Promise.all([
      context.queryClient.fetchQuery(nextNumberQuery),
      context.queryClient.ensureQueryData(settingsQuery),
      deps.renewal
        ? Promise.all([
            context.queryClient.ensureQueryData(renewalQuery(deps.renewal)),
            context.queryClient.ensureQueryData(companyOptionsQuery),
          ]).catch(() => null) // no access to renewals, or it is gone: a plain new invoice
        : null,
    ]),
  component: NewInvoiceRoute,
});

function NewInvoiceRoute() {
  const { renewal: renewalId } = Route.useSearch();
  const qc = useQueryClient();
  const { data: next } = useSuspenseQuery(nextNumberQuery);
  const { data: settings } = useSuspenseQuery(settingsQuery);
  // The suggestion is taken once, when the form opens (as in Flask).
  const [initial] = useState(() => {
    const state = newInvoiceState(next.invoiceNo, settings.settings);
    const renewal = renewalId ? qc.getQueryData(renewalQuery(renewalId).queryKey)?.renewal : undefined;
    if (!renewal) return state;
    const company = qc
      .getQueryData(companyOptionsQuery.queryKey)
      ?.items.find((c) => c.id === renewal.companyId);
    return {
      ...state,
      ...(company
        ? {
            companyId: company.id,
            companyLabel: company.name,
            billName: company.name,
            billAddress: company.billingAddress || company.address || "",
            billGstin: company.gstin ?? "",
            billPan: company.pan ?? "",
            billWebsite: company.website ?? "",
          }
        : {}),
      items: [
        {
          ...state.items[0]!,
          name: `${renewalTypeLabel(renewal.type)} renewal: ${renewal.name} (${renewalPeriod(renewal)})`,
          qty: "1",
          rate: String(renewal.cycle?.amount ?? renewal.clientPrice),
        },
      ],
    };
  });
  return (
    <InvoiceForm
      initial={initial}
      homeState={next.homeState}
      renewalId={initial.items[0]?.name && renewalId ? renewalId : undefined}
    />
  );
}
