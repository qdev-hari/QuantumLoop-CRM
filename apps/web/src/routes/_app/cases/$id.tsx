import { createFileRoute } from "@tanstack/react-router";
import { CasePage } from "@/features/cases/case-page";
import { caseQuery } from "@/features/cases/queries";
import { RouteError } from "@/features/leads/route-error";

export const Route = createFileRoute("/_app/cases/$id")({
  loader: ({ context, params }) => context.queryClient.ensureQueryData(caseQuery(Number(params.id))),
  errorComponent: ({ error }) => <RouteError error={error} backTo="/cases" backLabel="Back" />,
  component: CasePage,
});
