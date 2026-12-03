import { createFileRoute, redirect } from "@tanstack/react-router";
import { RolesPage, rolesQuery } from "@/features/roles/roles-page";
import { meQuery } from "@/lib/auth";

export const Route = createFileRoute("/_app/roles")({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (me.user?.role !== "manager") throw redirect({ to: "/" });
  },
  loader: ({ context }) => context.queryClient.ensureQueryData(rolesQuery),
  component: RolesPage,
});
