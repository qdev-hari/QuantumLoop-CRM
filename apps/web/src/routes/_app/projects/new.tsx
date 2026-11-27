import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { ProjectFormPage } from "@/features/projects/project-form";
import { projectFormOptionsQuery } from "@/features/projects/queries";
import { meQuery } from "@/lib/auth";

export const Route = createFileRoute("/_app/projects/new")({
  validateSearch: z.object({ leadId: z.coerce.number().int().positive().optional().catch(undefined) }),
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (me.user?.role !== "manager") throw redirect({ to: "/projects", search: {} });
  },
  loader: ({ context }) => context.queryClient.ensureQueryData(projectFormOptionsQuery),
  component: NewProject,
});

function NewProject() {
  const { leadId } = Route.useSearch();
  return <ProjectFormPage key={leadId ?? "none"} mode="new" leadId={leadId} />;
}
