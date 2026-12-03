import { createFileRoute, Link } from "@tanstack/react-router";
import { UsersRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, Panel } from "@/components/ui/display";
import { Conversation } from "@/features/chat/conversation";
import { messagesQuery } from "@/features/chat/queries";
import { errorMessage } from "@/lib/api";

export const Route = createFileRoute("/_app/chat/group/$groupId")({
  loader: ({ context, params }) =>
    context.queryClient.ensureInfiniteQueryData(messagesQuery({ kind: "group", id: Number(params.groupId) })),
  component: GroupRoute,
  errorComponent: ({ error }) => (
    <Panel className="grid h-full place-items-center">
      <EmptyState
        icon={<UsersRound />}
        title="This group can't be opened"
        action={
          <Button asChild variant="secondary" size="sm">
            <Link to="/chat">Back to chat</Link>
          </Button>
        }
      >
        {errorMessage(error)}
      </EmptyState>
    </Panel>
  ),
});

function GroupRoute() {
  const { groupId } = Route.useParams();
  const { view } = Route.useSearch();
  return <Conversation key={`g${groupId}`} target={{ kind: "group", id: Number(groupId) }} view={view} />;
}
