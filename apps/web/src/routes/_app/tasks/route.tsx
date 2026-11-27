import { createFileRoute } from "@tanstack/react-router";
import { tasksQuery } from "@/features/tasks/api";
import { TasksLayout } from "@/features/tasks/layout";
import { parseTaskSearch } from "@/features/tasks/search";

export const Route = createFileRoute("/_app/tasks")({
  validateSearch: parseTaskSearch,
  loader: ({ context }) => context.queryClient.ensureQueryData(tasksQuery),
  component: TasksLayout,
});
