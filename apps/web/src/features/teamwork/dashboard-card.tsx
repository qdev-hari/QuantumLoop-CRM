import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight } from "lucide-react";
import { Panel, PanelHeader } from "@/components/ui/display";
import { api, call } from "@/lib/api";
import { useMe } from "@/lib/auth";

/** Managers' dashboard: who is working on what, at a glance. */
export function TeamWorkToday() {
  const me = useMe();
  const allowed = me.role === "manager" && me.modules.includes("team_work");
  const { data } = useQuery({
    queryKey: ["team-work", "summary"],
    queryFn: () => call(api["team-work"].summary.$get()),
    enabled: allowed,
    refetchInterval: 60_000,
  });
  if (!allowed || !data) return null;
  const items: Array<[string, number, string]> = [
    ["Timing a task now", data.workingNow, "text-success"],
    ["On a project", data.onProject, "text-accent"],
    ["Idle 30+ min", data.idle, data.idle ? "text-warning" : "text-soft"],
  ];
  return (
    <Panel>
      <PanelHeader
        title="Team work"
        actions={
          <Link
            to="/team-work"
            className="inline-flex items-center gap-1 text-[13px] font-semibold text-link hover:underline"
          >
            Now board <ArrowUpRight className="size-3.5" aria-hidden />
          </Link>
        }
      />
      <div className="grid grid-cols-[repeat(3,minmax(0,1fr))] gap-px bg-line">
        {items.map(([label, n, tone]) => (
          <Link
            key={label}
            to="/team-work"
            className="bg-panel px-4 py-3 transition-colors hover:bg-panel-tint"
          >
            <div className="text-[12.5px] font-semibold text-soft">{label}</div>
            <div className={`text-[26px] font-bold tabular-nums ${tone}`}>{n}</div>
          </Link>
        ))}
      </div>
    </Panel>
  );
}
