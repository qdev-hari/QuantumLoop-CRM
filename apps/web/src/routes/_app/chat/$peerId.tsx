import { createFileRoute, Link } from "@tanstack/react-router";
import { UserX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, Panel } from "@/components/ui/display";
import { Conversation } from "@/features/chat/conversation";
import { messagesQuery } from "@/features/chat/queries";
import { errorMessage } from "@/lib/api";

export const Route = createFileRoute("/_app/chat/$peerId")({
  loader: ({ context, params }) =>
    context.queryClient.ensureInfiniteQueryData(messagesQuery({ kind: "user", id: Number(params.peerId) })),
  component: PeerRoute,
  errorComponent: ({ error }) => (
    <Panel className="grid h-full place-items-center">
      <EmptyState
        icon={<UserX />}
        title="This conversation can't be opened"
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

function PeerRoute() {
  const { peerId } = Route.useParams();
  const { view } = Route.useSearch();
  return <Conversation key={`u${peerId}`} target={{ kind: "user", id: Number(peerId) }} view={view} />;
}
