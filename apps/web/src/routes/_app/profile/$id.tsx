import { createFileRoute, Link } from "@tanstack/react-router";
import { UserX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, Panel } from "@/components/ui/display";
import { ProfilePage, profileQuery } from "@/features/profile/profile-page";
import { errorMessage } from "@/lib/api";

export const Route = createFileRoute("/_app/profile/$id")({
  loader: ({ context, params }) => context.queryClient.ensureQueryData(profileQuery(Number(params.id))),
  component: ProfileRoute,
  errorComponent: ({ error }) => (
    <Panel className="grid min-h-64 place-items-center">
      <EmptyState
        icon={<UserX />}
        title="This profile can't be opened"
        action={
          <Button asChild variant="secondary" size="sm">
            <Link to="/">Back to the dashboard</Link>
          </Button>
        }
      >
        {errorMessage(error)}
      </EmptyState>
    </Panel>
  ),
});

function ProfileRoute() {
  const { id } = Route.useParams();
  return <ProfilePage key={id} id={Number(id)} />;
}
