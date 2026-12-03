import { createFileRoute, redirect } from "@tanstack/react-router";
import { meQuery } from "@/lib/auth";

export const Route = createFileRoute("/_app/profile/")({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (!me.user) throw redirect({ to: "/" });
    throw redirect({ to: "/profile/$id", params: { id: String(me.user.id) }, replace: true });
  },
});
