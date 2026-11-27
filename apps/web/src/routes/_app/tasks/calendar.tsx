import { createFileRoute } from "@tanstack/react-router";
import { CalendarView } from "@/features/tasks/calendar-view";

export const Route = createFileRoute("/_app/tasks/calendar")({
  validateSearch: (s: Record<string, unknown>): { month?: string } =>
    typeof s.month === "string" && /^\d{4}-\d{2}$/.test(s.month) ? { month: s.month } : {},
  component: CalendarPage,
});

function CalendarPage() {
  const { month } = Route.useSearch();
  return <CalendarView month={month} />;
}
