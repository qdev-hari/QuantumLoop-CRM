import { createFileRoute, notFound } from "@tanstack/react-router";
import { taskQuery } from "@/features/tasks/api";
import { TaskPage } from "@/features/tasks/task-panel";

export const Route = createFileRoute("/_app/tasks/$id")({
  params: {
    parse: (p) => {
      const id = Number(p.id);
      if (!Number.isInteger(id) || id <= 0) throw notFound();
      return { id: String(id) };
    },
    stringify: (p) => ({ id: p.id }),
  },
  // Preload, but let the page show its own "not found" state for a task that is not visible.
  loader: ({ context, params }) => context.queryClient.prefetchQuery(taskQuery(Number(params.id))),
  component: TaskRoute,
});

function TaskRoute() {
  const { id } = Route.useParams();
  return <TaskPage id={Number(id)} />;
}
