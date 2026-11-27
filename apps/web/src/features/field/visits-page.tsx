import { VISIT_STATUS_LABELS, VISIT_STATUSES, type VisitStatus } from "@crm/shared/enums";
import { initials } from "@crm/shared/time";
import { useSuspenseQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Camera, LayoutGrid, List, MapPin, Plus, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { AnimatePresence, ListItem } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Avatar, Badge, EmptyState, Panel, PanelHeader } from "@/components/ui/display";
import { Segmented } from "@/components/ui/segmented";
import { useMe } from "@/lib/auth";
import { cn, formatDay, formatTime, plural } from "@/lib/utils";
import { type SessionRow, type VisitItem, visitsQuery } from "./api";
import { SessionCard, useMinuteTick } from "./session-card";
import { originLabel, StatusBadge, sessionDuration } from "./status";

const route = getRouteApi("/_app/field-visits/");
const VIEW_KEY = "field-visits-view";
type View = "cards" | "list";

function useStoredView(): [View, (v: View) => void] {
  const [view, setView] = useState<View>(() => {
    try {
      return localStorage.getItem(VIEW_KEY) === "list" ? "list" : "cards";
    } catch {
      return "cards";
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(VIEW_KEY, view);
    } catch {
      // storage unavailable (private mode)
    }
  }, [view]);
  return [view, setView];
}

function when(v: { scheduledDate: string; scheduledTime: string | null }) {
  return `${formatDay(v.scheduledDate, { weekday: undefined })}${v.scheduledTime ? ` · ${v.scheduledTime}` : ""}`;
}

function executiveLabel(v: { executiveName: string | null; assignedTo: number | null }) {
  return v.executiveName ?? (v.assignedTo ? "Former user" : "Unassigned");
}

export function VisitsPage() {
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { data } = useSuspenseQuery(visitsQuery(search));
  const me = useMe();
  const isManager = me.role === "manager";
  const [view, setView] = useStoredView();

  const status = (VISIT_STATUSES as readonly string[]).includes(search.status ?? "")
    ? (search.status as VisitStatus)
    : "";
  const visits = useMemo(
    () => (status ? data.items.filter((v) => v.status === status) : data.items),
    [data.items, status],
  );
  const filterSession = data.sessionFilter ? data.sessions.find((s) => s.id === data.sessionFilter) : null;

  const statusOptions = [
    { value: "all", label: "All", count: data.totalAll },
    ...VISIT_STATUSES.map((s) => ({ value: s, label: VISIT_STATUS_LABELS[s], count: data.counts[s] })),
  ];

  return (
    <>
      <PageHeader
        title="Field Sales"
        subtitle={`${plural(visits.length, "visit")} shown. Daily field work, assignments and manager review.`}
        actions={
          <>
            {!isManager && (
              <Button asChild size="lg" variant="secondary" className="max-sm:w-full">
                <Link to="/leads/add" search={{ next: "field_visit" }}>
                  <Plus /> New lead &amp; visit
                </Link>
              </Button>
            )}
            <Button asChild size="lg" className="max-sm:w-full">
              <Link to="/field-visits/new">
                <Plus /> {isManager ? "Assign visit" : "New visit"}
              </Link>
            </Button>
          </>
        }
      />

      {me.role === "field_sales" && <SessionCard session={data.sessionToday} />}

      {data.sessionFilter && (
        <div className="mb-4 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-panel border border-line bg-accent-soft px-4 py-2.5 text-[13.5px]">
          <span className="min-w-0 flex-1">
            Showing visits from field-work session #{data.sessionFilter}
            {filterSession &&
              ` · ${filterSession.executiveName ?? "Former user"}, ${formatDay(filterSession.workDate)}`}
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => navigate({ search: (s) => ({ ...s, session: undefined }) })}
          >
            <X /> Show all visits
          </Button>
        </div>
      )}

      <div className="mb-4 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <Segmented
          label="Filter by status"
          className="min-w-0 flex-1 sm:flex-none"
          value={status || "all"}
          onChange={(value) =>
            navigate({
              search: (s) => ({ ...s, status: value === "all" ? undefined : value }),
              replace: true,
            })
          }
          options={statusOptions}
        />
        <Segmented
          label="Visit view"
          className="ml-auto"
          value={view}
          onChange={setView}
          options={[
            {
              value: "cards",
              label: (
                <>
                  <LayoutGrid className="size-4" aria-hidden />
                  <span className="max-sm:sr-only">Cards</span>
                </>
              ),
            },
            {
              value: "list",
              label: (
                <>
                  <List className="size-4" aria-hidden />
                  <span className="max-sm:sr-only">List</span>
                </>
              ),
            },
          ]}
        />
      </div>

      {visits.length === 0 ? (
        <Panel>
          <EmptyState
            icon={<MapPin />}
            title={status ? "No visits with this status" : "No field visits yet"}
            action={
              status ? (
                <Button
                  variant="secondary"
                  onClick={() => navigate({ search: (s) => ({ ...s, status: undefined }) })}
                >
                  Show all visits
                </Button>
              ) : undefined
            }
          >
            {status
              ? "Pick another status above to see more."
              : "Visits appear here once one is assigned or started."}
          </EmptyState>
        </Panel>
      ) : view === "cards" ? (
        <ul className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-[repeat(2,minmax(0,1fr))] xl:grid-cols-[repeat(3,minmax(0,1fr))] 2xl:grid-cols-[repeat(4,minmax(0,1fr))]">
          <AnimatePresence initial={false} mode="popLayout">
            {visits.map((v) => (
              <ListItem key={v.id} className="min-w-0">
                <VisitCard visit={v} showExecutive={isManager} />
              </ListItem>
            ))}
          </AnimatePresence>
        </ul>
      ) : (
        <VisitTable visits={visits} showExecutive={isManager} />
      )}

      {isManager && <SessionsPanel sessions={data.sessions} active={data.sessionFilter} />}
    </>
  );
}

function VisitCard({ visit: v, showExecutive }: { visit: VisitItem; showExecutive: boolean }) {
  return (
    <Link
      to="/field-visits/$id"
      params={{ id: String(v.id) }}
      className="group flex h-full min-w-0 flex-col gap-3 rounded-panel border border-line bg-panel p-4 shadow-card transition-[border-color,transform] duration-150 hover:border-line-strong active:scale-[0.99]"
    >
      <div className="flex min-w-0 items-center gap-2">
        <StatusBadge status={v.status} />
        <Badge className="ml-auto">{originLabel(v.origin)}</Badge>
      </div>
      <div className="flex min-w-0 items-center gap-3">
        <span
          className="grid size-10 shrink-0 place-items-center rounded-lg bg-accent-soft text-[13px] font-bold text-accent"
          aria-hidden
        >
          {initials(v.title)}
        </span>
        <div className="min-w-0">
          <h3 className="truncate text-[15px] font-bold group-hover:text-link">{v.title}</h3>
          {v.leadName && v.companyName && (
            <p className="truncate text-[12.5px] text-soft">Lead: {v.leadName}</p>
          )}
        </div>
      </div>
      <dl className="grid gap-1.5 text-[13px]">
        <div className="flex min-w-0 gap-2">
          <dt className="w-16 shrink-0 text-faint">When</dt>
          <dd className="tabular min-w-0">{when(v)}</dd>
        </div>
        <div className="flex min-w-0 gap-2">
          <dt className="w-16 shrink-0 text-faint">Where</dt>
          <dd className="line-clamp-2 min-w-0 break-words">{v.locationAddress}</dd>
        </div>
        {v.outcome && (
          <div className="flex min-w-0 gap-2">
            <dt className="w-16 shrink-0 text-faint">Outcome</dt>
            <dd className="min-w-0 truncate">{v.outcome}</dd>
          </div>
        )}
        {showExecutive && (
          <div className="flex min-w-0 gap-2">
            <dt className="w-16 shrink-0 text-faint">Executive</dt>
            <dd className="min-w-0 truncate">{executiveLabel(v)}</dd>
          </div>
        )}
      </dl>
      {v.purpose && <p className="line-clamp-2 text-[13px] text-soft">{v.purpose}</p>}
      {v.photoCount > 0 && (
        <p className="mt-auto inline-flex items-center gap-1.5 text-[12px] text-faint">
          <Camera className="size-3.5" aria-hidden /> {plural(v.photoCount, "photo")}
        </p>
      )}
    </Link>
  );
}

function VisitTable({ visits, showExecutive }: { visits: VisitItem[]; showExecutive: boolean }) {
  return (
    <Panel className="overflow-hidden">
      {/* Phones: stacked rows */}
      <ul className="divide-y divide-line sm:hidden">
        <AnimatePresence initial={false} mode="popLayout">
          {visits.map((v) => (
            <ListItem key={v.id}>
              <Link
                to="/field-visits/$id"
                params={{ id: String(v.id) }}
                className="flex min-w-0 flex-col gap-1.5 px-4 py-3 active:bg-panel-tint"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="min-w-0 flex-1 truncate font-bold">{v.title}</span>
                  <StatusBadge status={v.status} />
                </div>
                <span className="tabular text-[13px] text-soft">
                  {when(v)}
                  {showExecutive && ` · ${executiveLabel(v)}`}
                </span>
                <span className="truncate text-[13px] text-faint">{v.locationAddress}</span>
              </Link>
            </ListItem>
          ))}
        </AnimatePresence>
      </ul>
      {/* Tablet and up: a table */}
      <div className="hidden overflow-x-auto sm:block">
        <table className="w-full min-w-[640px] text-left text-[13.5px]">
          <thead className="border-b border-line bg-panel-tint text-[12px] font-semibold text-soft">
            <tr>
              <th className="px-4 py-2.5">Visit</th>
              <th className="px-3 py-2.5">Status</th>
              <th className="px-3 py-2.5">Scheduled</th>
              {showExecutive && <th className="px-3 py-2.5">Executive</th>}
              <th className="hidden px-3 py-2.5 lg:table-cell">Outcome</th>
              <th className="hidden px-3 py-2.5 xl:table-cell">Address</th>
              <th className="hidden px-3 py-2.5 lg:table-cell">Type</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            <AnimatePresence initial={false} mode="popLayout">
              {visits.map((v) => (
                <ListItem as="tr" key={v.id} className="relative hover:bg-panel-tint">
                  <td className="max-w-0 px-4 py-2.5">
                    <Link
                      to="/field-visits/$id"
                      params={{ id: String(v.id) }}
                      className="block truncate font-bold after:absolute after:inset-0 hover:text-link"
                    >
                      {v.title}
                    </Link>
                    <span className="block truncate text-[12px] text-soft">
                      {v.leadName && v.companyName ? `Lead: ${v.leadName}` : v.purpose || "Field visit"}
                    </span>
                  </td>
                  <td className="px-3 py-2.5">
                    <StatusBadge status={v.status} />
                  </td>
                  <td className="tabular whitespace-nowrap px-3 py-2.5">{when(v)}</td>
                  {showExecutive && (
                    <td className="px-3 py-2.5">
                      <span className="flex min-w-0 items-center gap-2">
                        {v.executiveName && <Avatar name={v.executiveName} id={v.assignedTo} size="xs" />}
                        <span className={cn("truncate", !v.executiveName && "text-faint")}>
                          {executiveLabel(v)}
                        </span>
                      </span>
                    </td>
                  )}
                  <td className="hidden px-3 py-2.5 lg:table-cell">
                    {v.outcome || <span className="text-faint">—</span>}
                  </td>
                  <td className="hidden max-w-64 truncate px-3 py-2.5 xl:table-cell">{v.locationAddress}</td>
                  <td className="hidden px-3 py-2.5 lg:table-cell">{originLabel(v.origin)}</td>
                </ListItem>
              ))}
            </AnimatePresence>
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

function endSourceLabel(s: SessionRow) {
  return s.endSource === "system_assumed"
    ? "System-assumed"
    : s.endSource === "executive"
      ? "Executive"
      : "—";
}

function SessionsPanel({ sessions, active }: { sessions: SessionRow[]; active: number | null }) {
  const now = useMinuteTick();
  return (
    <Panel className="mt-6 overflow-hidden">
      <PanelHeader
        title="Recent field-work sessions"
        description={`The last ${plural(sessions.length, "session")}`}
      />
      {sessions.length === 0 ? (
        <p className="px-4 py-6 text-[13.5px] text-faint">No field-work sessions recorded.</p>
      ) : (
        <>
          <ul className="divide-y divide-line sm:hidden">
            {sessions.map((s) => (
              <li
                key={s.id}
                className={cn(
                  "flex min-w-0 items-center gap-3 px-4 py-3",
                  s.id === active && "bg-accent-soft",
                )}
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate font-bold">{s.executiveName ?? "Former user"}</p>
                  <p className="tabular text-[12.5px] text-soft">
                    {formatDay(s.workDate, { weekday: undefined })} · {formatTime(s.startedAt)}–
                    {s.endedAt ? formatTime(s.endedAt) : "Active"} ·{" "}
                    {sessionDuration(s.startedAt, s.endedAt, now)}
                  </p>
                </div>
                <SessionVisitsLink session={s} />
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto sm:block">
            <table className="w-full text-left text-[13.5px]">
              <thead className="border-b border-line bg-panel-tint text-[12px] font-semibold text-soft">
                <tr>
                  <th className="px-4 py-2.5">Date</th>
                  <th className="px-3 py-2.5">Executive</th>
                  <th className="px-3 py-2.5">Start</th>
                  <th className="px-3 py-2.5">End</th>
                  <th className="hidden px-3 py-2.5 md:table-cell">Duration</th>
                  <th className="px-3 py-2.5">Visits</th>
                  <th className="hidden px-3 py-2.5 lg:table-cell">End source</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {sessions.map((s) => (
                  <tr key={s.id} className={cn(s.id === active && "bg-accent-soft")}>
                    <td className="tabular whitespace-nowrap px-4 py-2.5">
                      {formatDay(s.workDate, { weekday: undefined })}
                    </td>
                    <td className="px-3 py-2.5">
                      {s.executiveName ?? <span className="text-faint">Former user</span>}
                    </td>
                    <td className="tabular px-3 py-2.5">{formatTime(s.startedAt)}</td>
                    <td className="tabular px-3 py-2.5">
                      {s.endedAt ? formatTime(s.endedAt) : <Badge tone="success">Active</Badge>}
                    </td>
                    <td className="tabular hidden px-3 py-2.5 md:table-cell">
                      {sessionDuration(s.startedAt, s.endedAt, now)}
                    </td>
                    <td className="px-3 py-2.5">
                      <SessionVisitsLink session={s} />
                    </td>
                    <td className="hidden px-3 py-2.5 lg:table-cell">{endSourceLabel(s)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Panel>
  );
}

function SessionVisitsLink({ session: s }: { session: SessionRow }) {
  return (
    <Link
      to="/field-visits"
      search={{ session: s.id }}
      className="inline-flex min-h-10 items-center whitespace-nowrap font-semibold text-link underline-offset-4 hover:underline"
    >
      {plural(s.visitCount, "visit")}
    </Link>
  );
}
