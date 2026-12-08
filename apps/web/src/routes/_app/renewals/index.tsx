import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { renewalOptionsQuery } from "@/features/renewals/queries";
import { RenewalsPage } from "@/features/renewals/renewals-page";

export const Route = createFileRoute("/_app/renewals/")({
  validateSearch: z.object({
    view: z.enum(["list", "calendar"]).optional().catch(undefined),
    month: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
      .optional()
      .catch(undefined),
    type: z.string().optional().catch(undefined),
    owner: z.coerce.number().int().positive().optional().catch(undefined),
    status: z.enum(["paused", "cancelled"]).optional().catch(undefined),
    q: z.string().optional().catch(undefined),
  }),
  loader: ({ context }) => context.queryClient.ensureQueryData(renewalOptionsQuery),
  component: RenewalsRoute,
});

function RenewalsRoute() {
  return <RenewalsPage search={Route.useSearch()} />;
}
