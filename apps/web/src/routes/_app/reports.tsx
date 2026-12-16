import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ReportsPage } from "@/features/reports/reports-page";

const text = z.coerce.string().optional().catch(undefined);

export const Route = createFileRoute("/_app/reports")({
  validateSearch: z.object({
    report: text,
    from: text,
    to: text,
    place: text,
    person: text,
    lender: z.coerce.number().int().positive().optional().catch(undefined),
    priority: text,
    stage: text,
    status: text,
    outcome: text,
  }),
  component: ReportsPage,
});
