import { isIsoDate } from "@crm/shared/time";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { DailyReportPage, type DailySearch } from "@/features/cases/daily-page";

const searchSchema = z.object({
  tab: z.enum(["day", "team", "totals"]).optional().catch(undefined),
  user: z.coerce.number().int().positive().optional().catch(undefined),
  // A day that is not on the calendar falls back to today.
  date: z.string().refine(isIsoDate).optional().catch(undefined),
});

export const Route = createFileRoute("/_app/cases/daily")({
  validateSearch: (s): DailySearch => searchSchema.parse(s),
  component: DailyRoute,
});

function DailyRoute() {
  return <DailyReportPage search={Route.useSearch()} />;
}
