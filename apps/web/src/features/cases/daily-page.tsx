// Recovery → Daily report: each person's day worked out from their visits, payments, promises, closed
// cases and follow-ups, with a few lines they write. Managers see their team's day and totals over dates.
import { optionLabel, stageLabel } from "@crm/shared/records";
import { addDays, todayIst } from "@crm/shared/time";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { AlertTriangle, Download } from "lucide-react";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { Button } from "@/components/ui/button";
import { Avatar, Badge, EmptyState, Panel, PanelHeader, Skeleton } from "@/components/ui/display";
import { Field, Input, Textarea } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { DayNav } from "@/features/teamwork/day";
import { clock } from "@/features/teamwork/queries";
import { api, call, errorMessage } from "@/lib/api";
import { can, oversees, useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import { useNames, useSetup } from "@/lib/setup";
import { cn, formatDay, formatMoney, plural } from "@/lib/utils";
import { payStatus, VisitStatus } from "./bits";

export type DailyTab = "day" | "team" | "totals";
export type DailySearch = { tab?: DailyTab; user?: number; date?: string };

const fetchDay = (date: string, userId?: number) =>
  call(api.cases.daily.day.$get({ query: { date, ...(userId ? { userId: String(userId) } : {}) } }));
type Day = Awaited<ReturnType<typeof fetchDay>>;
type Figures = Day["figures"];

// Under "cases": a change to any case, visit or payment refreshes them.
const dayQuery = (date: string, userId?: number) =>
  queryOptions({
    queryKey: ["cases", "daily", "day", date, userId ?? "me"],
    queryFn: () => fetchDay(date, userId),
  });
const teamQuery = (date: string) =>
  queryOptions({
    queryKey: ["cases", "daily", "team", date],
    queryFn: () => call(api.cases.daily.team.$get({ query: { date } })),
  });
const rangeQuery = (from: string, to: string) =>
  queryOptions({
    queryKey: ["cases", "daily", "range", from, to],
    queryFn: () => call(api.cases.daily.range.$get({ query: { from, to } })),
  });

const money = (n: number) => formatMoney(n).replace(/\.00$/, "");

export function DailyReportPage({ search }: { search: DailySearch }) {
  const me = useMe();
  const navigate = useNavigate();
  const manager = oversees(me, "cases");
  // Someone who oversees cases lands on the team; the reminder opens their own day.
  const tab = manager ? (search.tab ?? "team") : "day";
  const date = search.date ?? todayIst();
  const go = (next: DailySearch) => navigate({ to: "/cases/daily", search: next, replace: true });
  const someoneElse = search.user && search.user !== me.id ? search.user : undefined;
  return (
    <div className="grid gap-4">
      <PageHeader
        title="Daily report"
        subtitle="Visits, collections and cases closed, filled in from what was recorded."
      />
      {manager && (
        <Segmented
          label="Daily report views"
          value={tab}
          onChange={(t) => go({ tab: t, date: t === "totals" ? undefined : search.date })}
          options={[
            { value: "day", label: someoneElse ? "Their day" : "My day" },
            { value: "team", label: "Team" },
            { value: "totals", label: "Totals" },
          ]}
        />
      )}
      {tab === "day" && (
        <DayView date={date} userId={someoneElse} onDate={(d) => go({ ...search, date: d })} />
      )}
      {tab === "team" && <TeamView date={date} onDate={(d) => go({ tab: "team", date: d })} />}
      {tab === "totals" && <TotalsView />}
    </div>
  );
}

function Tiles({ f, attendance }: { f: Figures; attendance?: Day["attendance"] }) {
  const names = useNames("case");
  const tiles: Array<[string, string | number, string?, boolean?]> = [
    ["Visits made", f.visits, f.unsuccessful ? `and ${f.unsuccessful} unsuccessful` : undefined],
    [
      "Amount reported",
      money(f.collected),
      f.payments ? `${f.payments} paid · ${money(f.verified)} verified` : undefined,
    ],
    ["Promises", f.promises, f.promises ? `${money(f.promised)} promised` : undefined],
    [`${names.Many} closed`, f.closed],
    ["Follow-ups set", f.followUps],
    ["Planned, not made", f.notMade],
  ];
  // The times as the value and the mode under it, so a phone shows it whole. Visits with no punch are
  // shown, not blocked.
  if (attendance !== undefined)
    tiles.push(
      attendance
        ? [
            "Attendance",
            `${clock(attendance.punchInAt)}${attendance.punchOutAt ? `–${clock(attendance.punchOutAt)}` : "–…"}`,
            attendance.mode === "wfh" ? "Work from home" : "Office",
          ]
        : f.visits || f.unsuccessful
          ? ["Attendance", "No punch", "Visits made without punching in", true]
          : ["Attendance", "—"],
    );
  return (
    <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3 sm:grid-cols-[repeat(3,minmax(0,1fr))] lg:grid-cols-[repeat(4,minmax(0,1fr))]">
      {tiles.map(([label, value, more, warn]) => (
        <Panel key={label} className="px-4 py-3">
          <p className="text-[12.5px] font-semibold text-soft">{label}</p>
          <p className={cn("truncate text-[20px] font-bold tabular-nums", warn && "text-warning")}>{value}</p>
          {more && <p className="truncate text-[12px] text-faint">{more}</p>}
        </Panel>
      ))}
    </div>
  );
}

function NoteForm({ report }: { report: Day["report"] }) {
  const [done, setDone] = useState(report?.done ?? "");
  const [blockers, setBlockers] = useState(report?.blockers ?? "");
  const [plan, setPlan] = useState(report?.plan ?? "");
  useEffect(() => {
    setDone(report?.done ?? "");
    setBlockers(report?.blockers ?? "");
    setPlan(report?.plan ?? "");
  }, [report]);
  const save = useOptimistic({
    mutationFn: () => call(api.cases.daily.day.report.$put({ json: { done, blockers, plan } })),
    invalidate: [["cases", "daily"], ["team-work"]],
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
      <Field label="How the day went" required>
        {(p) => (
          <Textarea {...p} rows={3} value={done} onChange={(e) => setDone(e.target.value)} maxLength={4000} />
        )}
      </Field>
      <Field label="Problems or help needed">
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
      <div className="flex flex-wrap items-center justify-end gap-3">
        {report && <span className="text-[12.5px] text-soft">Saved · you can edit it until midnight</span>}
        <Button type="submit" loading={save.isPending}>
          {report ? "Update report" : "Save report"}
        </Button>
      </div>
    </form>
  );
}

function Note({ report }: { report: { done: string; blockers: string; plan: string } }) {
  return (
    <div className="grid gap-3 p-4 text-[14px]">
      {(
        [
          ["The day", report.done],
          ["Problems", report.blockers],
          ["Tomorrow", report.plan],
        ] as const
      ).map(([label, text]) =>
        text ? (
          <div key={label}>
            <p className="text-[12px] font-bold uppercase tracking-wide text-faint">{label}</p>
            <p className="whitespace-pre-wrap break-words">{text}</p>
          </div>
        ) : null,
      )}
    </div>
  );
}

function CaseLink({ id, number, borrower }: { id: number; number: string; borrower: string }) {
  return (
    <Link to="/cases/$id" params={{ id: String(id) }} className="block min-w-0 truncate hover:underline">
      <span className="font-semibold">{borrower}</span> <span className="text-soft">· {number}</span>
    </Link>
  );
}

function DayView({ date, userId, onDate }: { date: string; userId?: number; onDate: (d: string) => void }) {
  const { data, error } = useQuery(dayQuery(date, userId));
  const config = useSetup("case");
  const names = useNames("case");
  if (error) return <p className="text-danger">{errorMessage(error)}</p>;
  if (!data) return <Skeleton className="h-96" />;
  const r = data.report;
  const pays = data.payments.filter((p) => p.kind === "reported");
  const promises = data.payments.filter((p) => p.kind !== "reported");
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="min-w-0 basis-full text-[17px] font-bold sm:basis-0 sm:flex-1">
          {data.person.name} · {formatDay(data.day, { weekday: "long", day: "numeric", month: "long" })}
        </h2>
        <DayNav date={date} onChange={onDate} />
      </div>
      <Tiles f={data.figures} attendance={data.attendance} />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Panel>
          <PanelHeader
            title="Visits"
            description={data.visits.length ? undefined : "No visits ended or were planned on this day."}
          />
          {data.visits.length > 0 && (
            <ul>
              {data.visits.map((v) => (
                <li
                  key={v.id}
                  className="flex min-h-12 items-center gap-3 border-b border-line px-4 py-2 last:border-b-0"
                >
                  <span className="w-11 shrink-0 text-[12.5px] tabular-nums text-faint">
                    {clock(v.endedAt)}
                  </span>
                  <span className="min-w-0 flex-1 text-[13.5px]">
                    <CaseLink id={v.caseId} number={v.number} borrower={v.borrower} />
                    <span className="block truncate text-[12.5px] text-soft">
                      {v.status === "completed"
                        ? optionLabel(config.lists.visitOutcomes, v.outcome)
                        : v.status === "unsuccessful"
                          ? optionLabel(config.lists.failReasons, v.failReason)
                          : "Not made yet"}
                    </span>
                  </span>
                  <VisitStatus status={v.status} />
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel>
          <PanelHeader
            title={data.editable ? "Today's report" : userId ? "Their note" : "Your note"}
            description={
              data.editable ? "A few lines for your manager. The figures are filled in for you." : undefined
            }
          />
          {data.editable ? (
            <NoteForm report={r} />
          ) : r ? (
            <Note report={r} />
          ) : (
            <p className="px-4 py-3 text-[13.5px] text-soft">No note written for this day.</p>
          )}
        </Panel>
      </div>
      <div className="grid gap-4 lg:grid-cols-[repeat(2,minmax(0,1fr))]">
        <Panel>
          <PanelHeader title="Payments and promises" />
          {pays.length + promises.length ? (
            <ul>
              {[...pays, ...promises].map((p) => {
                const [label, tone] = payStatus(p.status);
                return (
                  <li
                    key={p.id}
                    className="flex min-h-12 items-center gap-3 border-b border-line px-4 py-2 last:border-b-0"
                  >
                    <span className="min-w-0 flex-1 text-[13.5px]">
                      <CaseLink id={p.caseId} number={p.number} borrower={p.borrower} />
                      <span className="block truncate text-[12.5px] text-soft">
                        {p.kind === "reported"
                          ? `Paid${p.extent ? ` · ${p.extent === "full" ? "full" : "part"}` : ""}`
                          : `Promised for ${formatDay(p.day)}`}
                      </span>
                    </span>
                    <span className="text-[13.5px] font-bold tabular-nums">{money(p.amount)}</span>
                    <Badge tone={tone}>{label}</Badge>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="px-4 py-3 text-[13.5px] text-soft">None recorded.</p>
          )}
        </Panel>
        <Panel>
          <PanelHeader title={`${names.Many} closed`} />
          {data.closed.length ? (
            <ul>
              {data.closed.map((c) => (
                <li
                  key={c.id}
                  className="flex min-h-12 items-center gap-3 border-b border-line px-4 py-2 text-[13.5px] last:border-b-0"
                >
                  <span className="min-w-0 flex-1">
                    <CaseLink id={c.id} number={c.number} borrower={c.borrower} />
                  </span>
                  <Badge>{stageLabel(config, c.stage)}</Badge>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-4 py-3 text-[13.5px] text-soft">None closed.</p>
          )}
        </Panel>
      </div>
    </div>
  );
}

/** The figures as table cells, in the order of FIGURE_HEADS. */
const FIGURE_HEADS = ["Visits", "Unsuccessful", "Not made", "Reported", "Verified", "Promises", "Closed"];
const cells = (f: Figures) => [
  f.visits,
  f.unsuccessful,
  f.notMade,
  money(f.collected),
  money(f.verified),
  f.promises ? `${f.promises} · ${money(f.promised)}` : 0,
  f.closed,
];

function FigureTable({
  rows,
  totals,
  last,
  open,
  tag,
}: {
  rows: Array<{ id: number; name: string; figures: Figures }>;
  /** Said beside the name: someone who has left, or visits with no punch. */
  tag?: (id: number) => React.ReactNode;
  totals: Figures;
  last: { head: string; cell: (id: number) => React.ReactNode; total?: React.ReactNode };
  open: (id: number) => void;
}) {
  const td = "px-3 py-2 text-right tabular-nums whitespace-nowrap";
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-[13px]">
        <thead>
          <tr className="bg-panel-tint text-[12px] text-soft">
            <th className="sticky left-0 z-10 min-w-40 bg-panel-tint px-3 py-2 text-left font-bold">
              Person
            </th>
            {FIGURE_HEADS.map((h) => (
              <th key={h} className="px-3 py-2 text-right font-bold whitespace-nowrap">
                {h}
              </th>
            ))}
            <th className="px-3 py-2 text-left font-bold">{last.head}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.id} className="border-t border-line hover:bg-panel-tint/60">
              <td className="sticky left-0 z-10 bg-panel px-3 py-2">
                <button
                  type="button"
                  onClick={() => open(p.id)}
                  className="flex max-w-56 items-center gap-2 text-left font-semibold hover:underline"
                >
                  <Avatar id={p.id} name={p.name} size="xs" />
                  <span className="truncate">{p.name}</span>
                </button>
                {tag?.(p.id)}
              </td>
              {cells(p.figures).map((v, i) => (
                <td key={FIGURE_HEADS[i]} className={cn(td, !v && "text-faint")}>
                  {v}
                </td>
              ))}
              <td className="px-3 py-2">{last.cell(p.id)}</td>
            </tr>
          ))}
          <tr className="border-t-2 border-line-strong font-bold">
            <td className="sticky left-0 z-10 bg-panel px-3 py-2">Total</td>
            {cells(totals).map((v, i) => (
              <td key={FIGURE_HEADS[i]} className={td}>
                {v}
              </td>
            ))}
            <td className="px-3 py-2">{last.total}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function TeamView({ date, onDate }: { date: string; onDate: (d: string) => void }) {
  const navigate = useNavigate();
  const { data, error } = useQuery(teamQuery(date));
  if (error) return <p className="text-danger">{errorMessage(error)}</p>;
  if (!data) return <Skeleton className="h-96" />;
  // The note is owed by those out working who can be given cases (D9).
  const owed = data.people.filter((p) => p.owes);
  const byId = new Map(data.people.map((p) => [p.id, p]));
  const open = (id: number) => navigate({ to: "/cases/daily", search: { tab: "day", user: id, date } });
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="min-w-0 basis-full text-[17px] font-bold sm:basis-0 sm:flex-1">
          {`${owed.length - data.notSubmitted.length} of ${plural(owed.length, "report")} in · ${plural(data.totals.visits, "visit")} · ${money(data.totals.collected)} reported`}
        </h2>
        <DayNav date={date} onChange={onDate} />
      </div>
      <Tiles f={data.totals} />
      {!data.people.length ? (
        <Panel>
          <EmptyState title="Nothing recorded on this day" />
        </Panel>
      ) : (
        <Panel className="overflow-hidden">
          <FigureTable
            rows={data.people}
            totals={data.totals}
            open={open}
            tag={(id) => {
              const p = byId.get(id)!;
              if (!p.active) return <span className="text-[12px] font-semibold text-warning">Left</span>;
              if ((p.figures.visits || p.figures.unsuccessful) && !p.attendance)
                return <span className="text-[12px] font-semibold text-warning">No punch</span>;
              return null;
            }}
            last={{
              head: "Note",
              cell: (id) => {
                const p = byId.get(id)!;
                if (p.report)
                  return p.report.blockers ? (
                    <Badge tone="warning">
                      <AlertTriangle className="size-3" aria-hidden /> Problem
                    </Badge>
                  ) : (
                    <Badge tone="success">Written</Badge>
                  );
                return p.owes ? <Badge tone="warning">Not yet</Badge> : <span className="text-faint">—</span>;
              },
            }}
          />
        </Panel>
      )}
      {data.people.some((p) => p.report) && (
        <div className="grid gap-3 lg:grid-cols-[repeat(2,minmax(0,1fr))]">
          {data.people
            .filter((p) => p.report)
            .map((p) => (
              <Panel key={p.id}>
                <button
                  type="button"
                  onClick={() => open(p.id)}
                  className="flex w-full items-center gap-2 px-4 pt-3 text-left text-[14px] font-bold hover:underline"
                >
                  <Avatar id={p.id} name={p.name} size="xs" /> {p.name}
                </button>
                <Note report={p.report!} />
              </Panel>
            ))}
        </div>
      )}
    </div>
  );
}

function TotalsView() {
  const me = useMe();
  const navigate = useNavigate();
  const today = todayIst();
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const { data, error } = useQuery(rangeQuery(from, to));
  const byId = new Map(data?.people.map((p) => [p.id, p]) ?? []);
  return (
    <div className="grid gap-4">
      <Panel className="flex flex-wrap items-end gap-3 p-4">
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
        <div className="flex flex-wrap gap-1">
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
        {can(me, "reports.export") && (
          <Button asChild variant="secondary" className="ml-auto">
            <a href={`/api/cases/daily/range.xlsx?from=${from}&to=${to}`} download>
              <Download aria-hidden /> Download Excel
            </a>
          </Button>
        )}
      </Panel>
      {error ? (
        <p className="text-danger">{errorMessage(error)}</p>
      ) : !data ? (
        <Skeleton className="h-64" />
      ) : !data.people.length ? (
        <Panel>
          <EmptyState title="Nothing recorded in these dates" />
        </Panel>
      ) : (
        <>
          <Tiles f={data.totals} />
          <Panel className="overflow-hidden">
            <PanelHeader
              title={`${data.days} ${data.days === 1 ? "day" : "days"}`}
              description="Amounts are as reported by staff; verified is what has been checked."
            />
            <FigureTable
              rows={data.people}
              totals={data.totals}
              open={(id) => navigate({ to: "/cases/daily", search: { tab: "day", user: id, date: to } })}
              tag={(id) =>
                byId.get(id)?.active === false && (
                  <span className="text-[12px] font-semibold text-warning">Left</span>
                )
              }
              last={{
                head: "Notes",
                cell: (id) => <span className="tabular-nums">{byId.get(id)?.notes ?? 0}</span>,
                total: data.people.reduce((n, p) => n + p.notes, 0),
              }}
            />
          </Panel>
        </>
      )}
    </div>
  );
}
