import { addDays, todayIst } from "@crm/shared/time";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, Download } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Avatar, Badge, EmptyState, Panel, PanelHeader, Skeleton } from "@/components/ui/display";
import { Field, Input, Select } from "@/components/ui/field";
import { cn } from "@/lib/utils";
import { DayNav, ProjectBars } from "./day";
import { clock, digestQuery, hours, projectHoursQuery, statusQuery } from "./queries";

export function DigestView({ date, onDate }: { date: string; onDate: (d: string) => void }) {
  const { data } = useQuery(digestQuery(date));
  if (!data) return <Skeleton className="h-96" />;
  const worked = data.people.filter((p) => p.worked);
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="min-w-0 flex-1 text-[17px] font-bold">
          {worked.length - data.notSubmitted.length} of {worked.length} summaries in · {hours(data.seconds)}{" "}
          logged
          {data.blockers ? ` · ${data.blockers} ${data.blockers === 1 ? "blocker" : "blockers"}` : ""}
        </h2>
        <DayNav date={date} onChange={onDate} />
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="grid content-start gap-3">
          {!worked.length && (
            <Panel>
              <EmptyState title="Nobody worked on this day" />
            </Panel>
          )}
          {worked.map((p) => (
            <Panel key={p.id} className="p-4">
              <div className="mb-2 flex flex-wrap items-center gap-3">
                <Avatar id={p.id} name={p.name} size="sm" />
                <Link
                  to="/team-work"
                  search={{ tab: "day", user: p.id, date }}
                  className="min-w-0 flex-1 truncate text-[14.5px] font-bold hover:underline"
                >
                  {p.name}
                </Link>
                {p.attendance && (
                  <span className="text-[12.5px] text-soft">
                    {p.attendance.mode === "wfh" ? "WFH" : "Office"} {clock(p.attendance.punchInAt)}
                    {p.attendance.punchOutAt ? `–${clock(p.attendance.punchOutAt)}` : ""}
                  </span>
                )}
                <Badge tone="neutral">{hours(p.seconds)}</Badge>
                {p.completed > 0 && <Badge tone="success">{p.completed} done</Badge>}
                {!p.report && <Badge tone="warning">No summary</Badge>}
              </div>
              {p.projects.length > 0 && (
                <p className="mb-2 text-[12.5px] text-soft">
                  {p.projects.map((x) => `${x.name} ${hours(x.seconds)}`).join(" · ")}
                </p>
              )}
              {p.report && (
                <div className="grid gap-1.5 text-[13.5px]">
                  {p.report.done && <p className="whitespace-pre-wrap">{p.report.done}</p>}
                  {p.report.blockers && (
                    <p className="flex gap-1.5 whitespace-pre-wrap text-warning">
                      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                      {p.report.blockers}
                    </p>
                  )}
                  {p.report.plan && (
                    <p className="whitespace-pre-wrap text-soft">Tomorrow: {p.report.plan}</p>
                  )}
                </div>
              )}
            </Panel>
          ))}
        </div>
        <div className="grid content-start gap-4">
          <Panel>
            <PanelHeader title="Not written yet" />
            {data.notSubmitted.length ? (
              <ul>
                {data.notSubmitted.map((p) => (
                  <li
                    key={p.id}
                    className="flex items-center gap-2 border-b border-line px-4 py-2 text-[13.5px] last:border-b-0"
                  >
                    <Avatar id={p.id} name={p.name} size="xs" />
                    {p.name}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-4 py-3 text-[13.5px] text-soft">Everyone who worked has written one.</p>
            )}
          </Panel>
          <Panel>
            <PanelHeader title="Hours by project" />
            <div className="p-4">
              <ProjectBars projects={data.projects} total={data.seconds} />
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}

export function ProjectHoursView() {
  const today = todayIst();
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [projectId, setProjectId] = useState("");
  const { data: choices } = useQuery(statusQuery);
  const { data } = useQuery(projectHoursQuery(from, to, projectId ? Number(projectId) : undefined));
  const max = Math.max(1, ...(data?.people.flatMap((p) => Object.values(p.days)) ?? [1]));
  return (
    <div className="grid gap-4">
      <Panel className="flex flex-wrap items-end gap-3 p-4">
        <Field label="Project">
          {(p) => (
            <Select {...p} className="w-60" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">All projects</option>
              {choices?.projects.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="From">
          {(p) => (
            <Input
              {...p}
              type="date"
              value={from}
              max={to}
              onChange={(e) => e.target.value && setFrom(e.target.value)}
            />
          )}
        </Field>
        <Field label="To">
          {(p) => (
            <Input
              {...p}
              type="date"
              value={to}
              min={from}
              max={today}
              onChange={(e) => e.target.value && setTo(e.target.value)}
            />
          )}
        </Field>
        <div className="flex gap-1">
          {(
            [
              ["This week", addDays(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7))],
              ["This month", `${today.slice(0, 7)}-01`],
              ["Last 30 days", addDays(today, -29)],
            ] as const
          ).map(([label, start]) => (
            <Button
              key={label}
              size="sm"
              variant="ghost"
              onClick={() => {
                setFrom(start);
                setTo(today);
              }}
            >
              {label}
            </Button>
          ))}
        </div>
        <Button asChild variant="secondary" className="ml-auto">
          <a href={`/api/team-work/hours.xlsx?from=${from}&to=${to}`} download>
            <Download aria-hidden /> Download Excel
          </a>
        </Button>
      </Panel>
      {!data ? (
        <Skeleton className="h-64" />
      ) : !data.people.length ? (
        <Panel>
          <EmptyState title="No task time in this range" />
        </Panel>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <Panel className="overflow-hidden">
            <PanelHeader title={`${hours(data.seconds)} in total`} />
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[12.5px]">
                <thead>
                  <tr className="bg-panel-tint">
                    <th className="sticky left-0 z-10 min-w-36 bg-panel-tint px-3 py-2 text-left font-bold">
                      Person
                    </th>
                    {data.days.map((d) => (
                      <th key={d} className="min-w-9 px-0.5 py-2 text-center font-semibold text-faint">
                        {Number(d.slice(8))}
                      </th>
                    ))}
                    <th className="px-3 py-2 text-right font-bold">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {data.people.map((p) => (
                    <tr key={p.id} className="border-t border-line">
                      <td className="sticky left-0 z-10 truncate bg-panel px-3 py-1.5 font-semibold">
                        {p.name}
                      </td>
                      {data.days.map((d) => {
                        const s = p.days[d] ?? 0;
                        return (
                          <td
                            key={d}
                            className="px-0.5 py-1 text-center"
                            title={s ? `${d}: ${hours(s)}` : undefined}
                          >
                            {s > 0 && (
                              <span
                                className={cn("inline-block size-6 rounded bg-primary")}
                                style={{ opacity: 0.2 + 0.8 * (s / max) }}
                              />
                            )}
                          </td>
                        );
                      })}
                      <td className="px-3 text-right tabular-nums">{hours(p.seconds)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
          <Panel>
            <PanelHeader title="By project" />
            <div className="p-4">
              <ProjectBars
                projects={data.projects.map((p) => ({ projectId: null, name: p.name, seconds: p.seconds }))}
                total={data.seconds}
              />
            </div>
          </Panel>
        </div>
      )}
    </div>
  );
}
