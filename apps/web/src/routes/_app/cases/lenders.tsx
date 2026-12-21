import { createFileRoute, redirect } from "@tanstack/react-router";
import { LendersPage } from "@/features/cases/lenders-page";
import { meQuery } from "@/lib/auth";

export const Route = createFileRoute("/_app/cases/lenders")({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (me.user?.role !== "manager") throw redirect({ to: "/cases" });
  },
  component: LendersPage,
});
