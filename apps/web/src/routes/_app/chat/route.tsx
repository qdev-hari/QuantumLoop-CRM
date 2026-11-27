import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ChatLayout } from "@/features/chat/chat-layout";
import { contactsQuery } from "@/features/chat/queries";

export const Route = createFileRoute("/_app/chat")({
  validateSearch: z.object({ view: z.enum(["recent", "people"]).optional().catch(undefined) }),
  loader: ({ context }) => context.queryClient.ensureQueryData(contactsQuery),
  component: ChatRoute,
});

function ChatRoute() {
  const { view } = Route.useSearch();
  return <ChatLayout view={view} />;
}
