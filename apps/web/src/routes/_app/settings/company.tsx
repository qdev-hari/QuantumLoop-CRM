import { createFileRoute } from "@tanstack/react-router";
import { requireManager, settingsQuery } from "@/features/invoices/queries";
import { CompanySettingsPage } from "@/features/invoices/settings-page";

export const Route = createFileRoute("/_app/settings/company")({
  beforeLoad: requireManager,
  loader: ({ context }) => context.queryClient.ensureQueryData(settingsQuery),
  component: CompanySettingsPage,
});
