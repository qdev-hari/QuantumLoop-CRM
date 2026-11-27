import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { AddLeadPage } from "@/features/leads/add-lead-page";

export const Route = createFileRoute("/_app/leads/add")({
  validateSearch: z.object({ next: z.enum(["field_visit"]).optional().catch(undefined) }),
  component: AddLeadPage,
});
