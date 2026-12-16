import { createFileRoute, redirect } from "@tanstack/react-router";
import { BranchesPage, branchesQuery } from "@/features/branches/branches-page";
import { meQuery } from "@/lib/auth";

export const Route = createFileRoute("/_app/branches")({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (me.user?.role !== "manager") throw redirect({ to: "/" });
  },
  loader: ({ context }) => context.queryClient.ensureQueryData(branchesQuery),
  component: BranchesPage,
});
