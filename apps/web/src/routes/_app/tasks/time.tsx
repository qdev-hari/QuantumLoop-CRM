import { createFileRoute } from "@tanstack/react-router";
import { TimeView } from "@/features/tasks/time-view";

export const Route = createFileRoute("/_app/tasks/time")({ component: TimeView });
