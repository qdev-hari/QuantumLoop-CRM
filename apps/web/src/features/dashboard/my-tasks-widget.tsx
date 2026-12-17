import { isFinished } from "@crm/shared/records";
import { dueView } from "@crm/shared/time";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge, Panel, PanelHeader, Skeleton } from "@/components/ui/display";
import { tasksQuery } from "@/features/tasks/api";
import { useMe } from "@/lib/auth";
import { useNames } from "@/lib/setup";

/** Open tasks given to this person, soonest first. */
export function MyTasksWidget() {
  const me = useMe();
  const { data } = useQuery(tasksQuery);
  const names = useNames("task");
  const mine = (data?.items ?? [])
    .filter((t) => !isFinished(t) && t.assignees.some((a) => a.id === me.id))
    .sort((a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999"));
  return (
    <Panel>
      <PanelHeader
        title={`My ${names.many}`}
        description={data && `${mine.length} open`}
        actions={
          <Button asChild variant="ghost" size="sm">
            <Link to="/tasks" search={{ assignee: "me" }}>
              All <ArrowUpRight />
            </Link>
          </Button>
        }
      />
      {!data ? (
        <Skeleton className="m-4 h-24" />
      ) : mine.length ? (
        <ul className="divide-y divide-line">
          {mine.slice(0, 12).map((t) => {
            const due = dueView(t.dueDate, false);
            return (
              <li key={t.id}>
                <Link
                  to="/tasks/$id"
                  params={{ id: String(t.id) }}
                  className="flex min-w-0 items-center gap-3 px-4 py-2.5 transition-colors hover:bg-panel-tint"
                >
                  <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">{t.title}</span>
                  {due && <Badge tone={due.overdue ? "danger" : "neutral"}>{due.label}</Badge>}
                </Link>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="px-4 py-6 text-center text-[13.5px] text-faint">Nothing on your list.</p>
      )}
    </Panel>
  );
}
