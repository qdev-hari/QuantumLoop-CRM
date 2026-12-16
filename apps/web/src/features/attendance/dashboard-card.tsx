import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight } from "lucide-react";
import { Panel, PanelHeader } from "@/components/ui/display";
import { api, call } from "@/lib/api";
import { can, oversees, useMe } from "@/lib/auth";
import { cn } from "@/lib/utils";

const summaryQuery = {
  queryKey: ["attendance", "summary"],
  queryFn: () => call(api.attendance.summary.$get()),
} as const;

/** Managers' dashboard: today's attendance at a glance. */
export function AttendanceToday() {
  const me = useMe();
  const allowed = oversees(me, "attendance");
  const { data } = useQuery({ ...summaryQuery, enabled: allowed });
  if (!allowed || !data) return null;
  const items: Array<readonly [string, number, string, "today" | "approvals"]> = [
    ["In office", data.office, "text-success", "today"],
    ["Work from home", data.wfh, "text-accent", "today"],
    ["On leave", data.onLeave, "text-[#b85f1c] dark:text-[#f0a060]", "today"],
    ["Not in yet", data.notIn, "text-soft", "today"],
    ...(can(me, "attendance.approve")
      ? ([
          ["Waiting for approval", data.waiting, data.waiting ? "text-warning" : "text-soft", "approvals"],
        ] as const)
      : []),
  ];
  return (
    <Panel>
      <PanelHeader
        title="Attendance today"
        actions={
          <Link
            to="/attendance/team"
            className="inline-flex items-center gap-1 text-[13px] font-semibold text-link hover:underline"
          >
            Team attendance <ArrowUpRight className="size-3.5" aria-hidden />
          </Link>
        }
      />
      <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-px bg-line sm:grid-cols-[repeat(5,minmax(0,1fr))]">
        {items.map(([label, n, tone, tab]) => (
          <Link
            key={label}
            to="/attendance/team"
            search={{ tab }}
            className="bg-panel px-4 py-3 transition-colors hover:bg-panel-tint"
          >
            <div className="text-[12.5px] font-semibold text-soft">{label}</div>
            <div className={cn("text-[26px] font-bold tabular-nums", tone)}>{n}</div>
          </Link>
        ))}
      </div>
    </Panel>
  );
}
