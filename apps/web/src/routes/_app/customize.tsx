import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { CustomizePage } from "@/features/customize/customize-page";
import { meQuery } from "@/lib/auth";

export const CUSTOMIZE_TABS = ["fields", "stages", "lists", "company"] as const;

export const Route = createFileRoute("/_app/customize")({
  validateSearch: z.object({ tab: z.enum(CUSTOMIZE_TABS).optional().catch(undefined) }),
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (me.user?.role !== "manager") throw redirect({ to: "/" });
  },
  component: Customize,
});

function Customize() {
  return <CustomizePage tab={Route.useSearch().tab ?? "fields"} />;
}
