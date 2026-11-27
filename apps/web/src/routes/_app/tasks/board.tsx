import { createFileRoute } from "@tanstack/react-router";
import { BoardView } from "@/features/tasks/board-view";

export const Route = createFileRoute("/_app/tasks/board")({ component: BoardView });
