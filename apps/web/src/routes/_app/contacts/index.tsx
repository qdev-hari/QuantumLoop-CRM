import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { CompaniesPage } from "@/features/companies/companies-page";
import { companiesListQuery } from "@/features/companies/queries";

export const Route = createFileRoute("/_app/contacts/")({
  validateSearch: z.object({
    status: z.string().max(120).optional().catch(undefined),
    where: z.record(z.string(), z.string()).optional().catch(undefined),
    q: z.coerce.string().optional(),
  }),
  loaderDeps: ({ search }) => search,
  loader: async ({ context, deps }) => {
    const qc = context.queryClient;
    const opts = companiesListQuery(deps);
    // First visit waits for data; filter changes keep the previous list on screen while loading.
    if (qc.getQueriesData({ queryKey: ["companies", "list"] }).length === 0)
      await qc.ensureInfiniteQueryData(opts);
    else void qc.prefetchInfiniteQuery(opts);
  },
  component: CompaniesPage,
});
