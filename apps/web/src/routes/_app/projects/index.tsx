import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ProjectsPage } from "@/features/projects/projects-page";
import { projectsListQuery } from "@/features/projects/queries";

export const Route = createFileRoute("/_app/projects/")({
  validateSearch: z.object({
    type: z.string().optional().catch(undefined),
    client: z.coerce.string().optional().catch(undefined),
  }),
  loaderDeps: ({ search }) => ({ type: search.type, client: search.client }),
  loader: ({ context, deps }) => context.queryClient.ensureQueryData(projectsListQuery(deps)),
  component: ProjectsPage,
});
