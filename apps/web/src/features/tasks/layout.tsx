// The shared Tasks layout (templates/tasks_base.html): heading, view switcher, filters, search and the
// task dialog. The views below it are arrangements of the one cached task list.

import { scopeTasks } from "@crm/api/src/modules/tasks/logic";
import { hasOptions, isFinished, offered, stageLabel } from "@crm/shared/records";
import { todayIst } from "@crm/shared/time";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Outlet, useMatch, useNavigate, useRouterState, useSearch } from "@tanstack/react-router";
import { CalendarDays, Clock, GanttChart, KanbanSquare, List, Plus, Search, X } from "lucide-react";
import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/layout/app-shell";
import { Button } from "@/components/ui/button";
import { Checkbox, Input, Select } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { errorMessage } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { useNames, useSetup } from "@/lib/setup";
import { cn, plural } from "@/lib/utils";
import { directoryQuery, type TaskItem, taskProjectsQuery, tasksQuery, useCreateTask } from "./api";
import { TaskOpenContext } from "./bits";
import { NewTaskDialog, needsForm, type TaskPreset } from "./new-task";
import { type TaskSearch, WHENS, type When } from "./search";
import { TaskDialog } from "./task-panel";

export { parseTaskSearch, type TaskSearch } from "./search";

export type Nested = TaskItem & { subtasks: Nested[] };

type View = {
  items: TaskItem[];
  top: Nested[];
  all: Nested[];
  showClosed: boolean;
  filters: TaskSearch;
  term: string;
  meId: number;
  today: string;
  /** Open the new-task dialog, optionally preset. */
  newTask: (preset?: TaskPreset) => void;
};

const ViewContext = createContext<View | null>(null);

export function useTasksView() {
  const v = useContext(ViewContext);
  if (!v) throw new Error("useTasksView outside the tasks layout");
  return v;
}

/** Is this task one of today's, upcoming, overdue or completed? */
export function isWhen(t: { closedAs: string | null; dueDate: string | null }, when: When, today: string) {
  if (when === "completed") return t.closedAs === "won";
  if (isFinished(t) || !t.dueDate) return false;
  if (when === "today") return t.dueDate === today;
  return when === "overdue" ? t.dueDate < today : t.dueDate > today;
}

/** Without the finished tasks. Finished subtasks stay under an open parent; open ones under a finished
 *  parent are kept, and show on their own. */
export function withoutFinished<T extends { id: number; parentId: number | null; closedAs: string | null }>(
  items: readonly T[],
): T[] {
  const open = new Set(items.filter((t) => !isFinished(t)).map((t) => t.id));
  return items.filter((t) => open.has(t.id) || (t.parentId !== null && open.has(t.parentId)));
}

const WHEN_LABELS: Record<When, string> = {
  today: "Today",
  upcoming: "Upcoming",
  overdue: "Overdue",
  completed: "Completed",
};

const VIEWS = [
  { value: "list", label: "List", to: "/tasks", icon: List },
  { value: "board", label: "Board", to: "/tasks/board", icon: KanbanSquare },
  { value: "calendar", label: "Calendar", to: "/tasks/calendar", icon: CalendarDays },
  { value: "gantt", label: "Gantt", to: "/tasks/gantt", icon: GanttChart },
  { value: "time", label: "Time", to: "/tasks/time", icon: Clock },
] as const;
type ViewKey = (typeof VIEWS)[number]["value"];

export function TasksLayout() {
  const detail = useMatch({ from: "/_app/tasks/$id", shouldThrow: false });
  if (detail) return <Outlet />;
  return <TasksShell />;
}

function TasksShell() {
  const me = useMe();
  const search = useSearch({ from: "/_app/tasks" }) as TaskSearch;
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { data } = useSuspenseQuery(tasksQuery);
  const { data: people } = useQuery(directoryQuery);
  const { data: projectOptions } = useQuery(taskProjectsQuery);
  const [term, setTerm] = useState("");
  const [creating, setCreating] = useState<TaskPreset | null>(null);

  const active: ViewKey =
    VIEWS.slice(1).find((v) => pathname === v.to || pathname.startsWith(`${v.to}/`))?.value ?? "list";
  const showClosed = search.closed === "1";
  const names = useNames("task");
  const projectNames = useNames("project");
  // The company's own dropdowns that show in the list, as filters.
  const config = useSetup("task");
  const filters = config.fields.filter(
    (f) => f.inList && !f.hidden && !f.builtIn && (hasOptions(f.type) || f.type === "yes_no"),
  );
  const [where, setWhere] = useState<Record<string, string>>({});
  const items = useMemo(
    () =>
      data.items.filter((t) =>
        filters.every((f) => {
          const want = where[f.key];
          const has = t.custom[f.key];
          if (!want) return true;
          if (f.type === "yes_no") return has === (want === "yes");
          return Array.isArray(has) ? has.includes(want) : has === want;
        }),
      ),
    [data.items, where, config],
  );
  const scoped = useMemo(() => {
    const by = { meId: me.id, assignee: search.assignee, project: search.project ?? null };
    const every = scopeTasks(items, by);
    return showClosed ? every : { all: every.all, top: scopeTasks(withoutFinished(items), by).top };
  }, [items, me.id, search.assignee, search.project, showClosed]);

  const setFilter = (patch: Partial<TaskSearch>) =>
    navigate({
      to: ".",
      search: (prev: Record<string, unknown>) => ({ ...prev, ...patch }),
      replace: true,
    } as never);

  const openTask = useCallback(
    (id: number) =>
      navigate({
        to: ".",
        search: (prev: Record<string, unknown>) => ({ ...prev, task: id }),
        mask: { to: "/tasks/$id", params: { id: String(id) } },
      } as never),
    [navigate],
  );
  const closeTask = () =>
    navigate({ to: ".", search: (prev: Record<string, unknown>) => ({ ...prev, task: undefined }) } as never);

  const view: View = {
    items: data.items,
    top: scoped.top as Nested[],
    all: scoped.all as Nested[],
    showClosed,
    filters: search,
    term: term.trim().toLowerCase(),
    meId: me.id,
    today: todayIst(),
    newTask: (preset) => setCreating({ projectId: search.project ?? null, ...preset }),
  };
  const when = active === "list" ? search.when : undefined;
  const shown = when ? view.all.filter((t) => isWhen(t, when, view.today)).length : scoped.top.length;

  return (
    <ViewContext.Provider value={view}>
      <TaskOpenContext.Provider value={openTask}>
        <PageHeader
          title={names.Many}
          subtitle={`${plural(shown, names.one, names.many)} shown${search.assignee === "me" ? ", assigned to you" : ""}.`}
          actions={
            <Button onClick={() => view.newTask()}>
              <Plus /> New {names.one}
            </Button>
          }
        />
        <div className="mb-4 flex min-w-0 flex-col gap-3">
          <Segmented
            label="Task views"
            value={active}
            onChange={(v) => {
              const target = VIEWS.find((x) => x.value === v)!;
              navigate({
                to: target.to,
                search: { assignee: search.assignee, project: search.project, closed: search.closed },
              } as never);
            }}
            options={VIEWS.map((v) => ({
              value: v.value,
              label: (
                <>
                  <v.icon className="size-4" aria-hidden />
                  <span className={cn(v.value !== active && "hidden sm:inline")}>{v.label}</span>
                </>
              ),
            }))}
            className="self-start"
          />
          {active === "list" && (
            <Segmented<When | "all">
              label="Which tasks"
              size="sm"
              value={search.when ?? "all"}
              onChange={(w) => setFilter({ when: w === "all" ? undefined : w })}
              options={[
                { value: "all", label: "All" },
                ...WHENS.map((w) => ({
                  value: w,
                  label: WHEN_LABELS[w],
                  count:
                    w === "completed"
                      ? undefined
                      : view.all.filter((t) => isWhen(t, w, view.today)).length || undefined,
                })),
              ]}
              className="max-w-full self-start overflow-x-auto [scrollbar-width:none]"
            />
          )}
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <label className="relative flex h-10 min-w-0 flex-1 basis-56 items-center sm:max-w-xs">
              <Search className="pointer-events-none absolute left-3 size-4 text-faint" aria-hidden />
              <Input
                type="search"
                value={term}
                onChange={(e) => setTerm(e.target.value)}
                placeholder={`Search ${names.many}`}
                aria-label={`Search ${names.many}`}
                className="pl-9"
              />
            </label>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <Button
                variant={search.assignee === "me" ? "accent" : "secondary"}
                size="md"
                aria-pressed={search.assignee === "me"}
                onClick={() => setFilter({ assignee: search.assignee === "me" ? undefined : "me" })}
              >
                Me
              </Button>
              <Select
                aria-label="Filter by assignee"
                className="w-40"
                value={search.assignee ?? ""}
                onChange={(e) => setFilter({ assignee: e.target.value || undefined })}
                options={[
                  { value: "", label: "All assignees" },
                  { value: "me", label: "Assigned to me" },
                  ...(people?.users ?? []).map((u) => ({ value: String(u.id), label: u.name })),
                ]}
              />
              {!!projectOptions?.items.length && (
                <Select
                  aria-label="Filter by project"
                  className="w-44"
                  value={search.project ? String(search.project) : ""}
                  onChange={(e) =>
                    setFilter({ project: e.target.value ? Number(e.target.value) : undefined })
                  }
                  options={[
                    { value: "", label: `All ${projectNames.many}` },
                    ...projectOptions.items.map((p) => ({ value: String(p.id), label: p.name })),
                  ]}
                />
              )}
              {filters.map((f) => (
                <Select
                  key={f.key}
                  aria-label={`Filter by ${f.label}`}
                  className="w-44"
                  value={where[f.key] ?? ""}
                  onChange={(e) => setWhere({ ...where, [f.key]: e.target.value })}
                  options={[
                    { value: "", label: `${f.label}: all` },
                    ...(f.type === "yes_no"
                      ? [
                          { value: "yes", label: `${f.label}: yes` },
                          { value: "no", label: `${f.label}: no` },
                        ]
                      : offered(f.options, where[f.key])),
                  ]}
                />
              ))}
              {!(active === "list" && search.when) && (
                <div className="flex h-10 items-center rounded-control border border-line-strong bg-panel px-3">
                  <Checkbox
                    label="Show finished"
                    checked={showClosed}
                    onChange={(e) => setFilter({ closed: e.target.checked ? "1" : undefined })}
                  />
                </div>
              )}
              {(search.assignee || search.project || search.closed || Object.values(where).some(Boolean)) && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    setWhere({});
                    setFilter({ assignee: undefined, project: undefined, closed: undefined });
                  }}
                >
                  <X /> Clear
                </Button>
              )}
            </div>
          </div>
        </div>
        <Outlet />
        <NewTaskDialog preset={creating} onClose={() => setCreating(null)} />
        {search.task ? <TaskDialog id={search.task} onClose={closeTask} /> : null}
      </TaskOpenContext.Provider>
    </ViewContext.Provider>
  );
}

/** Inline "Add task" row: a title, plus optional due date and project when `full`. */
export function QuickAdd({
  status,
  parentId,
  projectId,
  full,
  placeholder: given,
  className,
}: {
  status?: string;
  parentId?: number;
  projectId?: number | null;
  full?: boolean;
  placeholder?: string;
  className?: string;
}) {
  const [title, setTitle] = useState("");
  const [due, setDue] = useState("");
  const [project, setProject] = useState(projectId ? String(projectId) : "");
  const { data: projects } = useQuery({ ...taskProjectsQuery, enabled: !!full });
  const create = useCreateTask();
  const config = useSetup("task");
  const names = useNames("task");
  const projectNames = useNames("project");
  const placeholder = given ?? `Add ${names.one}`;
  const view = useContext(ViewContext);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const text = title.trim();
    if (!text) return;
    // Where the company requires more than a name, ask for the rest.
    if (!parentId && view && needsForm(config)) {
      const at = full ? Number(project) || null : (projectId ?? null);
      view.newTask({ title: text, status, dueDate: due, projectId: at });
      return setTitle("");
    }
    create.mutate(
      {
        title: text,
        status,
        parentId: parentId ?? null,
        dueDate: full ? due || null : null,
        projectId: parentId ? null : full ? (project ? Number(project) : null) : (projectId ?? null),
      },
      {
        onSuccess: () => {
          setTitle("");
          setDue("");
        },
        onError: (err) => toast.error(errorMessage(err)),
      },
    );
  };
  return (
    <form onSubmit={submit} className={cn("flex min-w-0 flex-wrap items-center gap-2", className)}>
      <Plus className="size-4 shrink-0 text-faint" aria-hidden />
      <input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        maxLength={200}
        placeholder={placeholder}
        aria-label={status ? `New ${names.one} in ${stageLabel(config, status)}` : placeholder}
        autoComplete="off"
        className="h-9 min-w-0 flex-1 basis-40 rounded-control border border-transparent bg-transparent px-2 text-[13.5px] placeholder:text-faint hover:border-line focus:border-focus focus:outline-none"
      />
      {full && title && (
        <>
          <Input
            type="date"
            value={due}
            onChange={(e) => setDue(e.target.value)}
            aria-label="Due date"
            className="h-9 w-40"
          />
          {!!projects?.items.length && (
            <Select
              aria-label={projectNames.One}
              className="w-44 [&_select]:h-9"
              value={project}
              onChange={(e) => setProject(e.target.value)}
              options={[
                { value: "", label: `No ${projectNames.one}` },
                ...projects.items.map((p) => ({ value: String(p.id), label: p.name })),
              ]}
            />
          )}
        </>
      )}
      {title && (
        <Button type="submit" size="sm" variant="secondary" loading={create.isPending}>
          Save
        </Button>
      )}
    </form>
  );
}
