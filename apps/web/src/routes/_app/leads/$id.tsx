import { createFileRoute } from "@tanstack/react-router";
import { LeadDetailPage, LeadDetailSkeleton } from "@/features/leads/lead-detail-page";
import { leadQuery } from "@/features/leads/queries";
import { RouteError } from "@/features/leads/route-error";

export const Route = createFileRoute("/_app/leads/$id")({
  loader: ({ context, params }) => context.queryClient.ensureQueryData(leadQuery(Number(params.id))),
  pendingComponent: LeadDetailSkeleton,
  errorComponent: ({ error }) => <RouteError error={error} backTo="/leads" backLabel="Back to leads" />,
  component: LeadDetailPage,
});
