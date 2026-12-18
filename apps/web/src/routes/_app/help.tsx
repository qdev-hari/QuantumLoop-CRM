import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { HelpPage } from "@/features/help/help-page";
import { meQuery } from "@/lib/auth";

export const Route = createFileRoute("/_app/help")({
  validateSearch: z.object({ id: z.coerce.number().int().positive().optional().catch(undefined) }),
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (me.user?.role !== "manager") throw redirect({ to: "/" });
  },
  component: Help,
});

function Help() {
  const { id } = Route.useSearch();
  return <HelpPage key={id ?? 0} id={id} />;
}
