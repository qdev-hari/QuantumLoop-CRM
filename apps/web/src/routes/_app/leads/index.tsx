import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { LeadListPage } from "@/features/leads/lead-list-page";
import { leadsListQuery } from "@/features/leads/queries";

const text = z.coerce.string().optional();

export const Route = createFileRoute("/_app/leads/")({
  validateSearch: z.object({
    stage: text,
    q: text,
    tag: text,
    interest: text,
    mine: z.boolean().optional().catch(undefined),
    where: z.record(z.string(), z.coerce.string()).optional().catch(undefined),
  }),
  loaderDeps: ({ search }) => search,
  loader: async ({ context, deps }) => {
    const qc = context.queryClient;
    const opts = leadsListQuery({ ...deps, mine: !!deps.mine });
    // First visit waits for data; filter changes keep the previous list on screen while loading.
    if (qc.getQueriesData({ queryKey: ["leads", "list"] }).length === 0)
      await qc.ensureInfiniteQueryData(opts);
    else void qc.prefetchInfiniteQuery(opts);
  },
  component: LeadListPage,
});
