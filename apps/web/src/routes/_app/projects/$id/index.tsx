import { createFileRoute } from "@tanstack/react-router";
import { ProjectDetailPage } from "@/features/projects/project-detail-page";
import { projectFormOptionsQuery, projectQuery } from "@/features/projects/queries";

export const Route = createFileRoute("/_app/projects/$id/")({
  loader: async ({ context, params }) => {
    const detail = await context.queryClient.ensureQueryData(projectQuery(Number(params.id)));
    // The client-and-type editor needs the company list.
    if (detail.canManage) void context.queryClient.prefetchQuery(projectFormOptionsQuery);
    return detail;
  },
  component: ProjectRoute,
});

function ProjectRoute() {
  const { id } = Route.useParams();
  return <ProjectDetailPage key={id} id={Number(id)} />;
}
