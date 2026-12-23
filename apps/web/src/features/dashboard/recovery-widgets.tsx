// Recovery panels: the day's visits, follow-ups, stages, people, trend and the cases that matter most.
import { shortDate } from "@crm/shared/time";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader, Skeleton, StageBadge } from "@/components/ui/display";
import { shortDay, VisitStatus } from "@/features/cases/bits";
import { can, useMe } from "@/lib/auth";
import { useNames } from "@/lib/setup";
import { cn, plural } from "@/lib/utils";
import { type DashboardFilters, type Recovery, recoveryQuery } from "./queries";

type P = { filters: DashboardFilters };
const useRecovery = (f: DashboardFilters) => useQuery(recoveryQuery(f)).data;

function Shell({
  title,
  description,
  tab,
  data,
  empty,
  children,
}: {
  title: string;
  description?: string;
  tab?: "visits" | "cases" | "followups";
  data: Recovery | undefined;
  /** Said instead of the content when there is none. */
  empty?: string | false;
  children: React.ReactNode;
}) {
  const me = useMe();
  return (
    <Panel>
      <PanelHeader
        title={title}
        description={description}
        actions={
          tab && (
            <>
              {tab === "visits" && (me.worksCases || can(me, "cases.manage")) && (
                <Button asChild variant="secondary" size="sm">
                  <Link to="/cases" search={{ tab: "visits", add: true }}>
                    <Plus /> Add
                  </Link>
                </Button>
              )}
              <Button asChild variant="ghost" size="sm">
                <Link to="/cases" search={{ tab }}>
                  All <ArrowUpRight />
                </Link>
              </Button>
            </>
          )
        }
      />
      {!data ? (
        <Skeleton className="m-4 h-24" />
      ) : empty ? (
        <p className="px-4 py-6 text-center text-[13.5px] text-faint">{empty}</p>
      ) : (
        children
      )}
    </Panel>
  );
}

const rowClass = "flex min-w-0 items-center gap-3 px-4 py-2.5 transition-colors hover:bg-panel-tint";

export function VisitsWidget({ filters }: P) {
  const data = useRecovery(filters);
  return (
    <Shell
      title={filters.day ? `Visits on ${shortDate(filters.day)}` : "Visits today"}
      tab="visits"
      data={data}
      empty={!data?.visits.length && "No visits."}
    >
      <ul className="divide-y divide-line">
        {data?.visits.map((v) => (
          <li key={v.id}>
            <Link to="/cases/visits/$id" params={{ id: String(v.id) }} className={rowClass}>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px] font-semibold">{v.borrowerName}</p>
                <p className="truncate text-[12.5px] text-soft">
                  {[v.timeFrom, v.area, v.personName].filter(Boolean).join(" · ")}
                </p>
              </div>
              <VisitStatus status={v.status} />
            </Link>
          </li>
        ))}
      </ul>
    </Shell>
  );
}

export function CaseFollowUpsWidget({ filters }: P) {
  const data = useRecovery(filters);
  return (
    <Shell
      title="Case follow-ups"
      description="Due and overdue"
      tab="followups"
      data={data}
      empty={!data?.followUps.length && "Nothing to follow up on."}
    >
      <ul className="divide-y divide-line">
        {data?.followUps.map((f) => (
          <li key={f.id}>
            <Link to="/cases/$id" params={{ id: String(f.caseId) }} className={rowClass}>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px] font-semibold">{f.borrowerName}</p>
                <p className="truncate text-[12.5px] text-soft">
                  {[f.reason, f.personName].filter(Boolean).join(" · ")}
                </p>
              </div>
              <span className="shrink-0 text-[12.5px] font-semibold text-warning">{shortDay(f.day)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </Shell>
  );
}

export function CaseStagesWidget({ filters }: P) {
  const names = useNames("case");
  const data = useRecovery(filters);
  const max = Math.max(1, ...(data?.stages.map((s) => s.n) ?? []));
  return (
    <Shell title={`${names.Many} by stage`} data={data}>
      <ul className="grid gap-1.5 p-4">
        {data?.stages.map((s) => (
          <li key={s.key}>
            <Link
              to="/cases"
              search={{ tab: "cases", stage: s.key }}
              className="group grid grid-cols-[minmax(0,8rem)_minmax(0,1fr)_2.5rem] items-center gap-3 rounded-md px-1 py-0.5 hover:bg-panel-tint"
            >
              <span className="truncate text-[13px] font-semibold text-soft group-hover:text-ink">
                {s.label}
              </span>
              <span className="h-2 overflow-hidden rounded-full bg-panel-tint">
                <span
                  className="block h-full rounded-full bg-accent transition-[width] duration-500"
                  style={{ width: `${(s.n / max) * 100}%` }}
                />
              </span>
              <span className="tabular text-right text-[13px] font-bold">{s.n}</span>
            </Link>
          </li>
        ))}
      </ul>
    </Shell>
  );
}

export function CaseTeamWidget({ filters }: P) {
  const data = useRecovery(filters);
  const columns = [
    ["Planned", "planned", ""],
    ["Completed", "done", ""],
    ["Unsuccessful", "failed", ""],
    ["Missed visits", "missed", "text-danger font-semibold"],
    ["Late follow-ups", "late", "text-danger font-semibold"],
  ] as const;
  return (
    <Shell
      title="Team activity"
      description={filters.day ? shortDate(filters.day) : "Today"}
      data={data}
      empty={!data?.team.length && "Nothing planned or overdue."}
    >
      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] text-[13.5px]">
          <thead>
            <tr className="text-left text-[12px] font-semibold text-faint">
              <th className="px-4 py-2">Name</th>
              {columns.map(([label]) => (
                <th key={label} className="px-2 py-2 text-right last:pr-4">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {data?.team.map((t) => (
              <tr key={t.id} className="tabular">
                <td className="max-w-40 truncate px-4 py-2 font-semibold">{t.name}</td>
                {columns.map(([label, key, tone]) => (
                  <td
                    key={label}
                    className={cn("px-2 py-2 text-right last:pr-4", t[key] ? tone : "text-faint")}
                  >
                    {t[key]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Shell>
  );
}

export function CaseTrendWidget({ filters }: P) {
  const data = useRecovery(filters);
  const trend = data?.trend ?? [];
  const max = Math.max(1, ...trend.map((t) => t.done + t.failed));
  const total = (k: "done" | "failed") => trend.reduce((n, t) => n + t[k], 0);
  return (
    <Shell
      title="Visits over 14 days"
      description={data && `${total("done")} completed, ${total("failed")} unsuccessful`}
      data={data}
    >
      <div className="p-4">
        <ul className="flex h-32 items-end gap-1">
          {trend.map((t) => (
            <li
              key={t.day}
              className="flex h-full min-w-0 flex-1 flex-col justify-end"
              title={`${shortDate(t.day)}: ${t.done} completed, ${t.failed} unsuccessful`}
            >
              <span className="sr-only">
                {shortDate(t.day)}: {t.done} completed, {t.failed} unsuccessful
              </span>
              <span className="rounded-t-sm bg-warning" style={{ height: `${(t.failed / max) * 100}%` }} />
              <span
                className={cn("bg-success", !t.failed && "rounded-t-sm")}
                style={{ height: `${(t.done / max) * 100}%` }}
              />
              {t.done + t.failed === 0 && <span className="h-0.5 bg-line" />}
            </li>
          ))}
        </ul>
        <div className="mt-1.5 flex justify-between text-[11.5px] text-faint">
          <span>{shortDate(trend[0]?.day)}</span>
          <span className="flex items-center gap-3">
            <span className="flex items-center gap-1">
              <span className="size-2 rounded-sm bg-success" /> Completed
            </span>
            <span className="flex items-center gap-1">
              <span className="size-2 rounded-sm bg-warning" /> Unsuccessful
            </span>
          </span>
          <span>{shortDate(trend.at(-1)?.day)}</span>
        </div>
      </div>
    </Shell>
  );
}

export function PriorityCasesWidget({ filters }: P) {
  const names = useNames("case");
  const data = useRecovery(filters);
  return (
    <Shell
      title={`${data?.priorityLabel ?? "High"}-priority ${names.many}`}
      description={data?.priority.length ? plural(data.priority.length, "shown") : undefined}
      tab="cases"
      data={data}
      empty={!data?.priority.length && `No open ${names.many} with this priority.`}
    >
      <ul className="divide-y divide-line">
        {data?.priority.map((c) => (
          <li key={c.id}>
            <Link to="/cases/$id" params={{ id: String(c.id) }} className={rowClass}>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px] font-semibold">{c.borrowerName}</p>
                <p className="truncate text-[12.5px] text-soft">
                  {c.lenderName} · {c.personName ?? "Not assigned"}
                </p>
              </div>
              <StageBadge type="case" stage={c.stage} className="shrink-0" />
            </Link>
          </li>
        ))}
      </ul>
    </Shell>
  );
}
