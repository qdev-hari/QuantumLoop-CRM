import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { optionsQuery } from "@/features/field/api";
import { NewVisitPage } from "@/features/field/new-visit-page";
import { isFieldOrManager, meQuery } from "@/lib/auth";

export const Route = createFileRoute("/_app/field-visits/new")({
  validateSearch: z.object({
    leadId: z.coerce.number().int().positive().optional().catch(undefined),
    companyId: z.coerce.number().int().positive().optional().catch(undefined),
  }),
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (!isFieldOrManager(me.user)) throw redirect({ to: "/" });
  },
  loader: ({ context }) => context.queryClient.ensureQueryData(optionsQuery),
  component: NewVisitPage,
});
