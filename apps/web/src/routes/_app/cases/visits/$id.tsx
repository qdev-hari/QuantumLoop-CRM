import { createFileRoute } from "@tanstack/react-router";
import { visitQuery } from "@/features/cases/queries";
import { VisitPage } from "@/features/cases/visit-page";
import { RouteError } from "@/features/leads/route-error";

export const Route = createFileRoute("/_app/cases/visits/$id")({
  loader: ({ context, params }) => context.queryClient.ensureQueryData(visitQuery(Number(params.id))),
  errorComponent: ({ error }) => <RouteError error={error} backTo="/cases" backLabel="Back" />,
  component: VisitPage,
});
