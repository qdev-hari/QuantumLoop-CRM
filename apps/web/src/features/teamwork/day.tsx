import { addDays, todayIst } from "@crm/shared/time";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CheckCircle2, ChevronLeft, ChevronRight, MessageSquare } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge, EmptyState, Panel, PanelHeader, Skeleton } from "@/components/ui/display";
import { Field, Input, Textarea } from "@/components/ui/field";
import { api, call } from "@/lib/api";
import { useOptimistic } from "@/lib/query";
import { formatDay } from "@/lib/utils";
import { clock, type DaySummary, dayQuery, hours } from "./queries";

export function DayNav({ date, onChange }: { date: string; onChange: (d: string) => void }) {
  const today = todayIst();
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Button
        variant="ghost"
        size="icon"
        aria-label="Previous day"
        onClick={() => onChange(addDays(date, -1))}
      >
        <ChevronLeft />
      </Button>
      <Input
        type="date"
        className="h-8 w-40"
        value={date}
        max={today}
        onChange={(e) => e.target.value && onChange(e.target.value)}
      />
      <Button
        variant="ghost"
        size="icon"
        aria-label="Next day"
        disabled={date >= today}
        onClick={() => onChange(addDays(date, 1))}
      >
        <ChevronRight />
      </Button>
      <Button variant="secondary" size="sm" disabled={date === today} onClick={() => onChange(today)}>
        Today
      </Button>
    </div>
  );
}

/** Time per project as bars. */
export function ProjectBars({ projects, total }: { projects: DaySummary["projects"]; total: number }) {
  if (!projects.length) return <p className="text-[13px] text-soft">No task time recorded.</p>;
  return (
    <ul className="grid gap-2">
      {projects.map((p) => (
        <li key={p.projectId ?? p.name} className="grid gap-1">
          <div className="flex justify-between gap-2 text-[13px]">
            <span className="truncate font-semibold">{p.name}</span>
            <span className="tabular-nums text-soft">{hours(p.seconds)}</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-panel-tint">
            <div
              className="h-full rounded-full bg-primary"
              style={{ width: `${Math.max(3, (p.seconds / total) * 100)}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

function ReportForm({ report }: { report: DaySummary["report"] }) {
  const [done, setDone] = useState(report?.done ?? "");
  const [blockers, setBlockers] = useState(report?.blockers ?? "");
  const [plan, setPlan] = useState(report?.plan ?? "");
  useEffect(() => {
    setDone(report?.done ?? "");
    setBlockers(report?.blockers ?? "");
    setPlan(report?.plan ?? "");
  }, [report]);
  const save = useOptimistic({
    mutationFn: () => call(api["team-work"].day.report.$put({ json: { done, blockers, plan } })),
    invalidate: [["team-work"]],
    success: (r) => r.message,
  });
  return (
    <form
      className="grid gap-3 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined);
      }}
    >
      <Field label="What I did today" required>
        {(p) => (
          <Textarea {...p} rows={3} value={done} onChange={(e) => setDone(e.target.value)} maxLength={4000} />
        )}
      </Field>
      <Field label="Anything blocking me">
        {(p) => (
          <Textarea
            {...p}
            rows={2}
            value={blockers}
            onChange={(e) => setBlockers(e.target.value)}
            maxLength={4000}
          />
        )}
      </Field>
      <Field label="Plan for tomorrow">
        {(p) => (
          <Textarea {...p} rows={2} value={plan} onChange={(e) => setPlan(e.target.value)} maxLength={4000} />
        )}
      </Field>
      <div className="flex items-center justify-end gap-3">
        {report && <span className="text-[12.5px] text-soft">Saved · you can edit it until midnight</span>}
        <Button type="submit" loading={save.isPending}>
          {report ? "Update summary" : "Save summary"}
        </Button>
      </div>
    </form>
  );
}

export function DayView({
  date,
  userId,
  onDate,
}: {
  date: string;
  userId?: number;
  onDate: (d: string) => void;
}) {
  const { data } = useQuery(dayQuery(date, userId));
  if (!data) return <Skeleton className="h-96" />;
  const r = data.report;
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="min-w-0 flex-1 text-[17px] font-bold">
          {data.person.name} · {formatDay(data.day, { weekday: "long", day: "numeric", month: "long" })}
        </h2>
        <DayNav date={date} onChange={onDate} />
      </div>
      <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3 sm:grid-cols-[repeat(4,minmax(0,1fr))]">
        {(
          [
            ["Task time", hours(data.seconds)],
            ["Projects", data.projects.filter((p) => p.projectId).length],
            ["Tasks completed", data.completed.length],
            [
              "Attendance",
              data.attendance
                ? `${data.attendance.mode === "wfh" ? "WFH" : "Office"} ${clock(data.attendance.punchInAt)}${data.attendance.punchOutAt ? `–${clock(data.attendance.punchOutAt)}` : ""}`
                : "—",
            ],
          ] as const
        ).map(([label, value]) => (
          <Panel key={label} className="px-4 py-3">
            <p className="text-[12.5px] font-semibold text-soft">{label}</p>
            <p className="truncate text-[20px] font-bold tabular-nums">{value}</p>
          </Panel>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Panel>
          <PanelHeader
            title={data.editable ? "Today's summary" : "Summary"}
            description={
              data.editable
                ? "A few lines for your manager. The time and tasks below are filled in for you."
                : undefined
            }
          />
          {data.editable ? (
            <ReportForm report={r} />
          ) : r ? (
            <div className="grid gap-3 p-4 text-[14px]">
              {(
                [
                  ["Did", r.done],
                  ["Blocking", r.blockers],
                  ["Tomorrow", r.plan],
                ] as const
              ).map(([label, text]) =>
                text ? (
                  <div key={label}>
                    <p className="text-[12px] font-bold uppercase tracking-wide text-faint">{label}</p>
                    <p className="whitespace-pre-wrap">{text}</p>
                  </div>
                ) : null,
              )}
            </div>
          ) : (
            <p className="px-4 py-3 text-[13.5px] text-soft">No summary written for this day.</p>
          )}
        </Panel>
        <Panel>
          <PanelHeader title="Time by project" />
          <div className="p-4">
            <ProjectBars projects={data.projects} total={data.seconds} />
          </div>
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-[repeat(2,minmax(0,1fr))]">
        <Panel>
          <PanelHeader title="Tasks" />
          {data.tasks.length ? (
            <ul>
              {data.tasks.map((t) => (
                <li
                  key={t.taskId}
                  className="flex min-h-11 items-center gap-3 border-b border-line px-4 py-2 last:border-b-0"
                >
                  <span className="min-w-0 flex-1">
                    <Link
                      to="/tasks/$id"
                      params={{ id: String(t.taskId) }}
                      className="block truncate text-[13.5px] font-semibold hover:underline"
                    >
                      {t.title}
                    </Link>
                    <span className="block truncate text-[12px] text-soft">
                      {t.projectName ?? "No project"}
                    </span>
                  </span>
                  {data.completed.some((c) => c.taskId === t.taskId) && (
                    <Badge tone="success">Completed</Badge>
                  )}
                  <span className="text-[13px] tabular-nums text-soft">{hours(t.seconds)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-4 py-3 text-[13.5px] text-soft">No task timer used.</p>
          )}
        </Panel>
        <Panel>
          <PanelHeader title="Activity" />
          {data.events.length ? (
            <ul className="max-h-96 overflow-y-auto">
              {data.events.map((e) => (
                <li
                  key={e.id}
                  className="flex gap-3 border-b border-line px-4 py-2 text-[13px] last:border-b-0"
                >
                  <span className="w-11 shrink-0 tabular-nums text-faint">{clock(e.at)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{e.title}</span>
                    <span className="flex items-center gap-1 text-soft">
                      {e.kind === "comment" ? (
                        <MessageSquare className="size-3.5 shrink-0" aria-hidden />
                      ) : / to Complete$/.test(e.body) ? (
                        <CheckCircle2 className="size-3.5 shrink-0 text-success" aria-hidden />
                      ) : null}
                      <span className="truncate">{e.body}</span>
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState title="No task activity" className="py-8" />
          )}
        </Panel>
      </div>
    </div>
  );
}
