import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { DashboardPage } from "@/features/dashboard/dashboard-page";
import { layoutQuery } from "@/features/dashboard/queries";

const text = z.coerce.string().optional().catch(undefined);

export const Route = createFileRoute("/_app/")({
  validateSearch: z.object({
    day: text,
    place: text,
    person: text,
    lender: z.coerce.number().int().positive().optional().catch(undefined),
    priority: text,
    edit: z.boolean().optional().catch(undefined),
  }),
  loader: ({ context }) => context.queryClient.ensureQueryData(layoutQuery),
  component: DashboardPage,
});
