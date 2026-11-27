import { createFileRoute, redirect } from "@tanstack/react-router";

/** Flask /planner: the task board. */
export const Route = createFileRoute("/_app/planner")({
  beforeLoad: () => {
    throw redirect({ to: "/tasks/board", replace: true });
  },
});
