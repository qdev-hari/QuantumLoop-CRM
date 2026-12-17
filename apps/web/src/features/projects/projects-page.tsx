import { findField, hasOptions, isShown, offered, optionLabel } from "@crm/shared/records";
import { shortDate } from "@crm/shared/time";
import { useSuspenseQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { ArrowRight, CalendarDays, FolderKanban, LayoutGrid, Plus, Rows3, X } from "lucide-react";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { CountUp, Stagger, StaggerItem } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Avatar, EmptyState, Panel } from "@/components/ui/display";
import { Select } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { ListedFields } from "@/features/tasks/bits";
import { isManager, useMe } from "@/lib/auth";
import { useNames, useOption, useSetup } from "@/lib/setup";
import { cn } from "@/lib/utils";
import { Bar, money, PriorityBadge, ProjectStatusBadge } from "./bits";
import { type ProjectListItem, projectsListQuery } from "./queries";

const route = getRouteApi("/_app/projects/");
const VIEW_KEY = "projects-view";
type View = "cards" | "details";

function useStoredView(): [View, (v: View) => void] {
  const [view, setView] = useState<View>(() => {
    try {
      return localStorage.getItem(VIEW_KEY) === "details" ? "details" : "cards";
    } catch {
      return "cards";
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(VIEW_KEY, view);
    } catch {
      // private mode: keep it for this visit only
    }
  }, [view]);
  return [view, setView];
}

function Tile({ label, value, tone }: { label: string; value: number; tone?: "danger" }) {
  return (
    <Panel className="p-4 sm:p-5">
      <p className="text-[13px] font-semibold text-soft">{label}</p>
      <p
        className={cn(
          "tabular mt-1 text-[28px] font-bold leading-none tracking-tight sm:text-[32px]",
          tone === "danger" && value > 0 && "text-danger",
        )}
      >
        <CountUp value={value} />
      </p>
    </Panel>
  );
}

export function ProjectsPage() {
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { data } = useSuspenseQuery(projectsListQuery(search));
  const me = useMe();
  const [view, setView] = useStoredView();
  const config = useSetup("project");
  const names = useNames("project");
  const taskNames = useNames("task");
  const type = findField(config, "projectType")!;
  const filters = config.fields.filter(
    (f) => f.inList && !f.hidden && !f.builtIn && (hasOptions(f.type) || f.type === "yes_no"),
  );
  const [where, setWhere] = useState<Record<string, string>>({});
  const items = data.items.filter((p) =>
    filters.every((f) => {
      const want = where[f.key];
      const has = p.custom[f.key];
      if (!want) return true;
      if (f.type === "yes_no") return has === (want === "yes");
      return Array.isArray(has) ? has.includes(want) : has === want;
    }),
  );
  const filtered = !!(data.typeFilter || data.clientFilter || Object.values(where).some(Boolean));

  const setFilter = (key: "type" | "client", value: string) =>
    navigate({ search: (prev) => ({ ...prev, [key]: value || undefined }), replace: true });

  return (
    <>
      <PageHeader
        title={names.Many}
        subtitle="Delivery work, deadlines and responsibilities in one place."
        actions={
          isManager(me) ? (
            <Button asChild>
              <Link to="/projects/new" search={{}}>
                <Plus /> New {names.one}
              </Link>
            </Button>
          ) : null
        }
      />

      <div className="mb-5 grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3 lg:grid-cols-[repeat(4,minmax(0,1fr))] sm:gap-4">
        <Tile label={`Active ${names.many}`} value={data.summary.active} />
        <Tile
          label={`Past ${findField(config, "targetDate")!.label.toLowerCase()}`}
          value={data.summary.atRisk}
          tone="danger"
        />
        <Tile label={`Completed ${names.many}`} value={data.summary.completed} />
        <Tile label={`${taskNames.Many} visible to you`} value={data.summary.tasks} />
      </div>

      <div className="mb-4 flex min-w-0 flex-wrap items-center gap-2">
        {!type.hidden && (
          <Select
            aria-label={`Filter by ${type.label}`}
            className="w-full sm:w-48"
            value={data.typeFilter}
            onChange={(e) => setFilter("type", e.target.value)}
            placeholder="All types"
            options={[
              ...offered(type.options, null),
              ...data.types
                .filter((t) => !type.options.some((o) => o.key === t && !o.off))
                .map((t) => ({ value: t, label: optionLabel(type.options, t) })),
            ]}
          />
        )}
        {filters.map((f) => (
          <Select
            key={f.key}
            aria-label={`Filter by ${f.label}`}
            className="w-full sm:w-48"
            value={where[f.key] ?? ""}
            onChange={(e) => setWhere({ ...where, [f.key]: e.target.value })}
            placeholder={`${f.label}: all`}
            options={
              f.type === "yes_no"
                ? [
                    { value: "yes", label: `${f.label}: yes` },
                    { value: "no", label: `${f.label}: no` },
                  ]
                : offered(f.options, where[f.key])
            }
          />
        ))}
        <Select
          aria-label="Filter by client"
          className="w-full sm:w-60"
          value={data.clientFilter}
          onChange={(e) => setFilter("client", e.target.value)}
          placeholder="All clients"
        >
          <option value="internal">No client (internal)</option>
          {data.clients.map((c) => (
            <option key={c.id} value={String(c.id)}>
              {c.name}
            </option>
          ))}
        </Select>
        {filtered && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setWhere({});
              navigate({ search: {}, replace: true });
            }}
          >
            <X /> Clear filters
          </Button>
        )}
        <Segmented
          label="Project view"
          className="ml-auto"
          value={view}
          onChange={setView}
          options={[
            {
              value: "cards",
              label: (
                <>
                  <LayoutGrid className="size-4" aria-hidden /> Cards
                </>
              ),
            },
            {
              value: "details",
              label: (
                <>
                  <Rows3 className="size-4" aria-hidden /> Details
                </>
              ),
            },
          ]}
        />
      </div>

      {items.length === 0 ? (
        <Panel>
          <EmptyState
            icon={<FolderKanban />}
            title={
              filtered ? `No ${names.many} match these filters.` : `No ${names.many} are assigned to you yet.`
            }
          >
            {!filtered && isManager(me) && "Create one from a lead you won, or start one on its own."}
          </EmptyState>
        </Panel>
      ) : view === "cards" ? (
        <Stagger
          key={`${data.typeFilter}|${data.clientFilter}`}
          className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-[repeat(2,minmax(0,1fr))] sm:gap-4 xl:grid-cols-[repeat(3,minmax(0,1fr))] 2xl:grid-cols-[repeat(4,minmax(0,1fr))]"
        >
          {items.map((p) => (
            <StaggerItem key={p.id} className="min-w-0">
              <ProjectCard p={p} />
            </StaggerItem>
          ))}
        </Stagger>
      ) : (
        <DetailsView items={items} />
      )}
    </>
  );
}

function TargetDate({ p }: { p: ProjectListItem }) {
  if (!p.targetDate) return <span className="text-faint">No target date</span>;
  return (
    <span className={cn("inline-flex items-center gap-1", p.atRisk && "font-semibold text-danger")}>
      <CalendarDays className="size-3.5" aria-hidden />
      {shortDate(p.targetDate)}
      {p.atRisk && <span className="sr-only"> (past target date)</span>}
    </span>
  );
}

function ProjectCard({ p }: { p: ProjectListItem }) {
  const typeOf = useOption("project", "projectType");
  const taskNames = useNames("task");
  return (
    <Link
      to="/projects/$id"
      params={{ id: String(p.id) }}
      className="group flex h-full min-w-0 flex-col gap-3 rounded-panel border border-line bg-panel p-4 shadow-card transition-[transform,border-color] duration-150 hover:-translate-y-0.5 hover:border-line-strong"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <ProjectStatusBadge status={p.status} />
        <PriorityBadge priority={p.priority} />
      </div>
      <div className="min-w-0">
        <h2 className="break-words text-[16px] font-bold leading-snug">{p.name}</h2>
        <p className="mt-0.5 flex min-w-0 flex-wrap gap-x-2 text-[13px] text-soft">
          <span className="truncate">{p.companyName ?? "Internal"}</span>
          {p.projectType && <span className="text-faint">· {typeOf(p.projectType)}</span>}
        </p>
        <ListedFields type="project" custom={p.custom} className="mt-1" />
      </div>
      <div className="mt-auto grid gap-1.5">
        <Bar
          fraction={p.taskCount ? p.completedTaskCount / p.taskCount : 0}
          label={`${p.progress}% of ${taskNames.many} done`}
        />
        <div className="flex items-center justify-between gap-2 text-[12.5px] text-soft">
          <span className="tabular">
            {p.completedTaskCount}/{p.taskCount} {taskNames.many}
          </span>
          <TargetDate p={p} />
        </div>
      </div>
      <div className="flex min-w-0 items-center gap-2 border-t border-line pt-3 text-[13px]">
        <Avatar name={p.managerName} id={p.projectManagerId} size="xs" />
        <span className="min-w-0 flex-1 truncate text-soft">{p.managerName ?? "Unassigned"}</span>
        <ArrowRight
          className="size-4 text-faint transition-transform duration-150 group-hover:translate-x-0.5"
          aria-hidden
        />
      </div>
    </Link>
  );
}

function DetailsView({ items }: { items: ProjectListItem[] }) {
  const config = useSetup("project");
  const names = useNames("project");
  const taskNames = useNames("task");
  const typeOf = useOption("project", "projectType");
  const shows = (key: string) => isShown(config, key);
  const label = (key: string) => findField(config, key)!.label;
  return (
    <>
      {/* Phones: stacked cards */}
      <ul className="grid gap-2 sm:hidden">
        {items.map((p) => (
          <li key={p.id}>
            <Link
              to="/projects/$id"
              params={{ id: String(p.id) }}
              className="grid min-w-0 gap-1.5 rounded-panel border border-line bg-panel p-3.5 shadow-card"
            >
              <div className="flex min-w-0 items-start justify-between gap-2">
                <span className="min-w-0 break-words font-bold">{p.name}</span>
                <ProjectStatusBadge status={p.status} className="shrink-0" />
              </div>
              <div className="text-[13px] text-soft">
                {p.companyName ?? "Internal"} {p.projectType && `· ${typeOf(p.projectType)}`}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-soft">
                <span>{p.managerName ?? "Unassigned"}</span>
                <span className="tabular">
                  {p.completedTaskCount}/{p.taskCount} {taskNames.many}
                </span>
                <TargetDate p={p} />
              </div>
            </Link>
          </li>
        ))}
      </ul>
      {/* Tablet and up: a table */}
      <Panel className="hidden overflow-x-auto sm:block">
        <table className="w-full min-w-[860px] text-left text-[13.5px]" aria-label={names.Many}>
          <thead className="border-b border-line text-[12px] font-semibold text-faint">
            <tr>
              {[
                `${names.One} / client`,
                ...(shows("projectType") ? [label("projectType")] : []),
                "Owner",
                "Status",
                ...(shows("priority") ? [label("priority")] : []),
                ...(shows("startDate") ? [label("startDate")] : []),
                label("targetDate"),
                ...(shows("budget") ? [label("budget")] : []),
                `${taskNames.Many} done`,
              ].map((h) => (
                <th key={h} scope="col" className="px-3 py-2.5 first:pl-4 last:pr-4">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {items.map((p) => (
              <tr key={p.id} className="transition-colors hover:bg-panel-tint">
                <th scope="row" className="max-w-72 px-3 py-2.5 pl-4 font-normal">
                  <Link
                    to="/projects/$id"
                    params={{ id: String(p.id) }}
                    className="block truncate font-bold text-link hover:underline"
                  >
                    {p.name}
                  </Link>
                  <span className="block truncate text-[12.5px] text-soft">
                    {p.companyName ?? "Internal"}
                  </span>
                  <ListedFields type="project" custom={p.custom} />
                </th>
                {shows("projectType") && (
                  <td className="px-3 py-2.5">
                    {typeOf(p.projectType) || <span className="text-faint">—</span>}
                  </td>
                )}
                <td className="px-3 py-2.5">
                  <span className="inline-flex min-w-0 items-center gap-2">
                    <Avatar name={p.managerName} id={p.projectManagerId} size="xs" />
                    <span className="truncate">{p.managerName ?? "Unassigned"}</span>
                  </span>
                </td>
                <td className="px-3 py-2.5">
                  <ProjectStatusBadge status={p.status} />
                </td>
                {shows("priority") && (
                  <td className="px-3 py-2.5">
                    <PriorityBadge priority={p.priority} />
                  </td>
                )}
                {shows("startDate") && (
                  <td className="tabular whitespace-nowrap px-3 py-2.5">
                    {p.startDate ? shortDate(p.startDate) : <span className="text-faint">—</span>}
                  </td>
                )}
                <td className="tabular whitespace-nowrap px-3 py-2.5">
                  <TargetDate p={p} />
                </td>
                {shows("budget") && (
                  <td className="tabular whitespace-nowrap px-3 py-2.5">
                    {p.budget !== null ? money.format(p.budget) : <span className="text-faint">—</span>}
                  </td>
                )}
                <td className="tabular whitespace-nowrap px-3 py-2.5 pr-4">
                  <div className="grid w-24 gap-1">
                    <span>
                      {p.completedTaskCount} / {p.taskCount}
                    </span>
                    <Bar fraction={p.taskCount ? p.completedTaskCount / p.taskCount : 0} className="h-1.5" />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
    </>
  );
}
