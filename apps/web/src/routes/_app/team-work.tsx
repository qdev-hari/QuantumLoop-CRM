import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { TeamWorkPage, type TeamWorkSearch } from "@/features/teamwork/team-work-page";

const searchSchema = z.object({
  tab: z.enum(["now", "day", "digest", "projects"]).optional().catch(undefined),
  user: z.coerce.number().int().positive().optional().catch(undefined),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .catch(undefined),
});

export const Route = createFileRoute("/_app/team-work")({
  validateSearch: (s): TeamWorkSearch => searchSchema.parse(s),
  component: TeamWorkRoute,
});

function TeamWorkRoute() {
  return <TeamWorkPage search={Route.useSearch()} />;
}
