import { createFileRoute } from "@tanstack/react-router";
import { ListView } from "@/features/tasks/list-view";

export const Route = createFileRoute("/_app/tasks/")({ component: ListView });
