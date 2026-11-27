import { createFileRoute } from "@tanstack/react-router";
import { CompanyDetailPage, CompanyDetailSkeleton } from "@/features/companies/company-detail-page";
import { companyQuery } from "@/features/companies/queries";
import { RouteError } from "@/features/leads/route-error";

export const Route = createFileRoute("/_app/contacts/companies/$id")({
  loader: ({ context, params }) => context.queryClient.ensureQueryData(companyQuery(Number(params.id))),
  pendingComponent: CompanyDetailSkeleton,
  errorComponent: ({ error }) => (
    <RouteError error={error} backTo="/contacts" backLabel="Back to companies" />
  ),
  component: CompanyDetailPage,
});
