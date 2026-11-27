import { createFileRoute } from "@tanstack/react-router";
import { ChatWelcome } from "@/features/chat/chat-layout";

export const Route = createFileRoute("/_app/chat/")({
  component: ChatWelcome,
});
