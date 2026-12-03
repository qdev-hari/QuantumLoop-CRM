import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { ActivityPage, activityFiltersQuery, activityQuery } from "@/features/activity/activity-page";
import { meQuery } from "@/lib/auth";

export const Route = createFileRoute("/_app/activity-logs")({
  validateSearch: z.object({
    user: z.coerce.string().optional(),
    action: z.coerce.string().optional(),
    date: z.coerce.string().optional(),
  }),
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (!me.user?.modules.includes("activity_logs")) throw redirect({ to: "/" });
  },
  loaderDeps: ({ search }) => search,
  loader: async ({ context, deps }) => {
    const qc = context.queryClient;
    const list = activityQuery(deps);
    if (qc.getQueriesData({ queryKey: ["activity"] }).length === 0) await qc.ensureInfiniteQueryData(list);
    else void qc.prefetchInfiniteQuery(list);
    await qc.ensureQueryData(activityFiltersQuery);
  },
  component: ActivityPage,
});
