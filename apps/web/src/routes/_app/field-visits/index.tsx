import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { visitsQuery } from "@/features/field/api";
import { VisitsPage } from "@/features/field/visits-page";
import { isFieldOrManager, meQuery } from "@/lib/auth";

export const Route = createFileRoute("/_app/field-visits/")({
  validateSearch: z.object({
    status: z.string().optional().catch(undefined),
    session: z.coerce.number().int().positive().optional().catch(undefined),
  }),
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (!isFieldOrManager(me.user)) throw redirect({ to: "/" });
  },
  loaderDeps: ({ search }) => ({ session: search.session }),
  loader: ({ context, deps }) => context.queryClient.ensureQueryData(visitsQuery(deps)),
  component: VisitsPage,
});
