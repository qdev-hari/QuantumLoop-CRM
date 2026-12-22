import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { DailyReportPage, type DailySearch } from "@/features/cases/daily-page";

const searchSchema = z.object({
  tab: z.enum(["day", "team", "totals"]).optional().catch(undefined),
  user: z.coerce.number().int().positive().optional().catch(undefined),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .catch(undefined),
});

export const Route = createFileRoute("/_app/cases/daily")({
  validateSearch: (s): DailySearch => searchSchema.parse(s),
  component: DailyRoute,
});

function DailyRoute() {
  return <DailyReportPage search={Route.useSearch()} />;
}
