import { createFileRoute } from "@tanstack/react-router";
import { KanbanPage } from "@/features/leads/kanban-page";
import { kanbanQuery } from "@/features/leads/queries";

export const Route = createFileRoute("/_app/leads/kanban")({
  loader: ({ context }) => context.queryClient.ensureQueryData(kanbanQuery),
  component: KanbanPage,
});
