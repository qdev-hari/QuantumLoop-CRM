import { createFileRoute, redirect } from "@tanstack/react-router";
import { UsersPage, usersQuery } from "@/features/users/users-page";
import { can, meQuery } from "@/lib/auth";

export const Route = createFileRoute("/_app/users")({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (!can(me.user, "people.manage")) throw redirect({ to: "/" });
  },
  loader: ({ context }) => context.queryClient.ensureQueryData(usersQuery),
  component: UsersPage,
});
