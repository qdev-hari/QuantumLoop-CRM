// Where the tracked time went (templates/tasks_time.html, SPEC 12.6). Managers see everyone and can
// narrow to one person with the assignee filter; everyone else sees their own time.
import { TIME_PERIODS, type TimePeriod } from "@crm/api/src/modules/tasks/logic";
import { durationLabel, shortDate } from "@crm/shared/time";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { motion } from "motion/react";
import { quick, useReducedMotion } from "@/components/motion";
import { Avatar, EmptyState, Panel, PanelHeader, Skeleton } from "@/components/ui/display";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/utils";
import { timeReportQuery } from "./api";
import { ProjectChip, TaskLink } from "./bits";
import { useTasksView } from "./layout";
import { useStored } from "./use-stored";

const PERIOD_KEYS = TIME_PERIODS.map(([k]) => k);

export function TimeView() {
  const { filters, term } = useTasksView();
  const [period, setPeriod] = useStored<TimePeriod>("tasks-time-period", PERIOD_KEYS, "week");
  const { data, isPending } = useQuery(
    timeReportQuery({
      period,
      assignee: filters.assignee,
      project: filters.project ? String(filters.project) : undefined,
    }),
  );
  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Segmented
          label="Period"
          size="sm"
          value={period}
          onChange={setPeriod}
          options={TIME_PERIODS.map(([value, label]) => ({ value, label }))}
        />
        {data && (
          <p className="text-[13.5px] text-soft">
            <strong className="text-ink">
              {data.totalSeconds ? durationLabel(data.totalSeconds) : "No time"}
            </strong>{" "}
            tracked, {shortDate(data.first)} to {shortDate(data.last)}.
            {data.ownOnly ? " This is your own time." : ""}
          </p>
        )}
      </div>
      {isPending || !data ? (
        <div className="grid gap-4 lg:grid-cols-[repeat(3,minmax(0,1fr))]">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-40 rounded-panel" />
          ))}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-[repeat(2,minmax(0,1fr))] xl:grid-cols-[repeat(3,minmax(0,1fr))]">
            <Ranking title="By person" rows={data.people} />
            <Ranking title="By project" rows={data.projects} />
            <Ranking title="By client" rows={data.clients} />
          </div>
          {data.tasks.length > 0 && (
            <Panel>
              <PanelHeader title="By task" />
              <div className="text-[13.5px]">
                <div
                  aria-hidden
                  className="hidden grid-cols-[minmax(0,1fr)_110px_110px_110px] gap-3 border-b border-line px-4 py-2 text-[12px] font-bold text-faint sm:grid"
                >
                  <span>Task</span>
                  <span>This period</span>
                  <span>All time</span>
                  <span>Estimate</span>
                </div>
                {data.tasks
                  .filter((t) => !term || t.title.toLowerCase().includes(term))
                  .map((t) => (
                    <div
                      key={t.id}
                      className="grid grid-cols-[repeat(3,minmax(0,1fr))] gap-x-3 gap-y-1 border-b border-line px-4 py-2.5 last:border-b-0 sm:grid-cols-[minmax(0,1fr)_110px_110px_110px]"
                    >
                      <span className="col-span-3 flex min-w-0 flex-wrap items-center gap-2 sm:col-span-1">
                        <TaskLink id={t.id} className="min-w-0 truncate font-semibold hover:text-link">
                          {t.title}
                        </TaskLink>
                        <ProjectChip project={t.project} />
                      </span>
                      <span className="tabular">
                        <span className="text-faint sm:hidden">Period </span>
                        {durationLabel(t.seconds)}
                      </span>
                      <span
                        className={cn(
                          "tabular inline-flex items-center gap-1",
                          t.over && "font-bold text-danger",
                        )}
                        title={t.over ? "More time tracked than estimated" : undefined}
                      >
                        <span className="text-faint sm:hidden">All </span>
                        {durationLabel(t.everSeconds)}
                        {t.over && <AlertTriangle className="size-3.5" aria-label="Over estimate" />}
                      </span>
                      <span className="tabular text-soft">
                        <span className="text-faint sm:hidden">Est. </span>
                        {t.estimateMinutes ? durationLabel(t.estimateMinutes * 60) : "—"}
                      </span>
                    </div>
                  ))}
              </div>
            </Panel>
          )}
          {data.days.map((d) => {
            const entries = d.entries.filter(
              (e) => !term || `${e.title} ${e.who}`.toLowerCase().includes(term),
            );
            if (!entries.length) return null;
            return (
              <Panel key={d.day}>
                <PanelHeader
                  title={d.label}
                  actions={
                    <span className="tabular text-[13px] font-bold text-soft">
                      {durationLabel(d.seconds)}
                    </span>
                  }
                />
                <ul className="divide-y divide-line">
                  {entries.map((e) => (
                    <li key={e.id} className="flex min-w-0 items-center gap-3 px-4 py-2.5">
                      <Avatar name={e.who} id={e.userId} size="sm" />
                      <span className="min-w-0 flex-1">
                        <TaskLink id={e.taskId} className="block truncate font-semibold hover:text-link">
                          {e.title}
                        </TaskLink>
                        <span className="block truncate text-[12.5px] text-soft">
                          {e.who} · {e.project}
                        </span>
                      </span>
                      <span className="tabular font-bold">{durationLabel(e.seconds)}</span>
                    </li>
                  ))}
                </ul>
              </Panel>
            );
          })}
          {!data.totalSeconds && (
            <Panel>
              <EmptyState title="Nothing tracked in this period." />
            </Panel>
          )}
        </>
      )}
    </div>
  );
}

function Ranking({
  title,
  rows,
}: {
  title: string;
  rows: Array<{ name: string; seconds: number; share: number }>;
}) {
  const reduce = useReducedMotion();
  return (
    <Panel>
      <PanelHeader title={title} />
      {rows.length ? (
        <ul className="grid gap-3 px-4 py-3">
          {rows.map((r, i) => (
            <li key={r.name} className="grid gap-1">
              <div className="flex min-w-0 items-baseline justify-between gap-3 text-[13.5px]">
                <span className="truncate font-semibold">{r.name}</span>
                <span className="tabular shrink-0 text-soft">{durationLabel(r.seconds)}</span>
              </div>
              <span className="h-2 overflow-hidden rounded-full bg-panel-tint" aria-hidden>
                <motion.span
                  className="block h-full origin-left rounded-full bg-accent"
                  initial={{ scaleX: reduce ? r.share / 100 : 0 }}
                  animate={{ scaleX: r.share / 100 }}
                  transition={{ ...quick, duration: 0.5, delay: reduce ? 0 : i * 0.04 }}
                />
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-4 py-3 text-[13.5px] text-soft">Nothing tracked in this period.</p>
      )}
    </Panel>
  );
}
