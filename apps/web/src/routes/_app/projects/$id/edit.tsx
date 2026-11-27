import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { ProjectFormPage } from "@/features/projects/project-form";
import { projectFormOptionsQuery, projectQuery } from "@/features/projects/queries";

export const Route = createFileRoute("/_app/projects/$id/edit")({
  loader: async ({ context, params }) => {
    const [detail] = await Promise.all([
      context.queryClient.ensureQueryData(projectQuery(Number(params.id))),
      context.queryClient.ensureQueryData(projectFormOptionsQuery),
    ]);
    if (!detail.canManage) throw redirect({ to: "/projects/$id", params: { id: params.id } });
  },
  component: EditProject,
});

function EditProject() {
  const { id } = Route.useParams();
  const { data } = useSuspenseQuery(projectQuery(Number(id)));
  return <ProjectFormPage key={id} mode="edit" detail={data} />;
}
