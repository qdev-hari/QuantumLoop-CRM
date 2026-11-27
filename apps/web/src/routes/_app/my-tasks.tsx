import { createFileRoute, redirect } from "@tanstack/react-router";

/** Flask /my-tasks: the task list, assigned to me. */
export const Route = createFileRoute("/_app/my-tasks")({
  beforeLoad: () => {
    throw redirect({ to: "/tasks", search: { assignee: "me" }, replace: true });
  },
});
