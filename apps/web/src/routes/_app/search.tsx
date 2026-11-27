import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { SearchPage, searchQuery } from "@/features/search/search-page";

export const Route = createFileRoute("/_app/search")({
  validateSearch: z.object({ q: z.coerce.string().optional() }),
  loaderDeps: ({ search }) => ({ q: search.q?.trim() ?? "" }),
  loader: ({ context, deps }) => {
    if (deps.q.length >= 2) void context.queryClient.prefetchQuery(searchQuery(deps.q));
  },
  component: SearchPage,
});
