import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { TeamAttendancePage, type TeamTab } from "@/features/attendance/team-page";
import { meQuery, oversees } from "@/lib/auth";

const TABS = [
  "today",
  "locations",
  "approvals",
  "register",
  "holidays",
  "settings",
] as const satisfies readonly TeamTab[];

export const Route = createFileRoute("/_app/attendance/team")({
  validateSearch: z.object({ tab: z.enum(TABS).optional().catch(undefined) }),
  // For people whose roles show them others' attendance.
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (!oversees(me.user, "attendance")) throw redirect({ to: "/attendance" });
  },
  component: TeamRoute,
});

function TeamRoute() {
  const { tab } = Route.useSearch();
  return <TeamAttendancePage tab={tab ?? "today"} />;
}
