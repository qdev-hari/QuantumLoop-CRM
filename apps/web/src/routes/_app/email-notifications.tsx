import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { EMAIL_TABS, EmailPage } from "@/features/email/email-page";
import { meQuery } from "@/lib/auth";

export const Route = createFileRoute("/_app/email-notifications")({
  validateSearch: z.object({
    tab: z.enum(EMAIL_TABS).optional().catch(undefined),
    /** The email being edited. */
    email: z.string().max(60).optional().catch(undefined),
  }),
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (me.user?.role !== "manager") throw redirect({ to: "/" });
  },
  component: EmailNotifications,
});

function EmailNotifications() {
  return <EmailPage {...Route.useSearch()} />;
}
