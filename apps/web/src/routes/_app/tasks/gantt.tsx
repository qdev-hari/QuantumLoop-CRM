import { isIsoDate } from "@crm/shared/time";
import { createFileRoute } from "@tanstack/react-router";
import { GanttView } from "@/features/tasks/gantt-view";

export const Route = createFileRoute("/_app/tasks/gantt")({
  // ?start= pages the day scale's two-week window.
  validateSearch: (s: Record<string, unknown>): { start?: string } =>
    isIsoDate(s.start) ? { start: s.start } : {},
  component: GanttPage,
});

function GanttPage() {
  const { start } = Route.useSearch();
  return <GanttView start={start} />;
}
