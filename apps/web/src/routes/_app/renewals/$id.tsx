import { createFileRoute, Link } from "@tanstack/react-router";
import { CalendarX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, Panel } from "@/components/ui/display";
import { renewalQuery } from "@/features/renewals/queries";
import { RenewalDetailPage } from "@/features/renewals/renewal-detail-page";
import { errorMessage } from "@/lib/api";

export const Route = createFileRoute("/_app/renewals/$id")({
  loader: ({ context, params }) => context.queryClient.ensureQueryData(renewalQuery(Number(params.id))),
  component: RenewalRoute,
  errorComponent: ({ error }) => (
    <Panel className="grid min-h-64 place-items-center">
      <EmptyState
        icon={<CalendarX />}
        title="This renewal can't be opened"
        action={
          <Button asChild variant="secondary" size="sm">
            <Link to="/renewals" search={{}}>
              All renewals
            </Link>
          </Button>
        }
      >
        {errorMessage(error)}
      </EmptyState>
    </Panel>
  ),
});

function RenewalRoute() {
  const { id } = Route.useParams();
  return <RenewalDetailPage key={id} id={Number(id)} />;
}
