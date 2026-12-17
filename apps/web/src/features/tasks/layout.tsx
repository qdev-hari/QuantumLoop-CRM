// The shared Tasks layout (templates/tasks_base.html): heading, view switcher, filters, search and the
// task dialog. The views below it are arrangements of the one cached task list.

import { scopeTasks } from "@crm/api/src/modules/tasks/logic";
import { isClosedTask, TASK_PRIORITIES, TASK_STATUSES } from "@crm/shared/enums";
import { todayIst } from "@crm/shared/time";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Outlet, useMatch, useNavigate, useRouterState, useSearch } from "@tanstack/react-router";
import { CalendarDays, Clock, GanttChart, KanbanSquare, List, Plus, Search, X } from "lucide-react";
import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { useMe } from "@/lib/auth";
import { useNames } from "@/lib/setup";
import { cn, plural } from "@/lib/utils";
import { directoryQuery, type TaskItem, taskProjectsQuery, tasksQuery, useCreateTask } from "./api";
import { TaskOpenContext } from "./bits";
import { CasePicker, type PickedCase } from "./case-picker";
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
  newTask: (preset?: { status?: string; dueDate?: string }) => void;
};

const ViewContext = createContext<View | null>(null);

export function useTasksView() {
  const v = useContext(ViewContext);
  if (!v) throw new Error("useTasksView outside the tasks layout");
  return v;
}

/** Is this task one of today's, upcoming, overdue or completed? */
export function isWhen(t: { status: string; dueDate: string | null }, when: When, today: string) {
  if (when === "completed") return t.status === "Complete";
  if (isClosedTask(t.status) || !t.dueDate) return false;
  if (when === "today") return t.dueDate === today;
  return when === "overdue" ? t.dueDate < today : t.dueDate > today;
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
  const [creating, setCreating] = useState<{ status?: string; dueDate?: string } | null>(null);

  const active: ViewKey =
    VIEWS.slice(1).find((v) => pathname === v.to || pathname.startsWith(`${v.to}/`))?.value ?? "list";
  const showClosed = search.closed !== "0";
  const scoped = useMemo(
    () => scopeTasks(data.items, { meId: me.id, assignee: search.assignee, project: search.project ?? null }),
    [data.items, me.id, search.assignee, search.project],
  );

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
    newTask: (preset) => setCreating(preset ?? {}),
  };
  const shown = scoped.top.filter((t) => showClosed || !isClosedTask(t.status)).length;

  return (
    <ViewContext.Provider value={view}>
      <TaskOpenContext.Provider value={openTask}>
        <PageHeader
          title="Tasks"
          subtitle={`${plural(shown, "task")} shown${search.assignee === "me" ? ", assigned to you" : ""}.`}
          actions={
            <Button onClick={() => setCreating({})}>
              <Plus /> New task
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
                placeholder="Search tasks"
                aria-label="Search tasks"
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
                    { value: "", label: "All projects" },
                    ...projectOptions.items.map((p) => ({ value: String(p.id), label: p.name })),
                  ]}
                />
              )}
              {!(active === "list" && search.when) && (
                <div className="flex h-10 items-center rounded-control border border-line-strong bg-panel px-3">
                  <Checkbox
                    label="Show finished"
                    checked={showClosed}
                    onChange={(e) => setFilter({ closed: e.target.checked ? undefined : "0" })}
                  />
                </div>
              )}
              {(search.assignee || search.project || search.closed) && (
                <Button
                  variant="ghost"
                  onClick={() => setFilter({ assignee: undefined, project: undefined, closed: undefined })}
                >
                  <X /> Clear
                </Button>
              )}
            </div>
          </div>
        </div>
        <Outlet />
        <NewTaskDialog
          preset={creating}
          onClose={() => setCreating(null)}
          projects={projectOptions?.items ?? []}
          defaultProject={search.project ?? null}
        />
        {search.task ? <TaskDialog id={search.task} onClose={closeTask} /> : null}
      </TaskOpenContext.Provider>
    </ViewContext.Provider>
  );
}

function NewTaskDialog({
  preset,
  onClose,
  projects,
  defaultProject,
}: {
  preset: { status?: string; dueDate?: string } | null;
  onClose: () => void;
  projects: Array<{ id: number; name: string }>;
  defaultProject: number | null;
}) {
  return (
    <Dialog open={!!preset} onOpenChange={(o) => !o && onClose()}>
      {preset && (
        <DialogContent title="New task" size="sm">
          <NewTaskForm
            preset={preset}
            onClose={onClose}
            projects={projects}
            defaultProject={defaultProject}
          />
        </DialogContent>
      )}
    </Dialog>
  );
}

/**
 * Mounted afresh each time the dialog opens, so the fields always start from the preset. (Resetting in
 * onOpenAutoFocus does not work: the autofocused input already holds focus, so Radix never fires it.)
 */
function NewTaskForm({
  preset,
  onClose,
  projects,
  defaultProject,
}: {
  preset: { status?: string; dueDate?: string };
  onClose: () => void;
  projects: Array<{ id: number; name: string }>;
  defaultProject: number | null;
}) {
  const [form, setForm] = useState(() => ({
    title: "",
    status: preset.status ?? "To Do",
    dueDate: preset.dueDate ?? "",
    projectId: defaultProject ? String(defaultProject) : "",
    assignee: "",
    priority: "",
    description: "",
  }));
  const [about, setAbout] = useState<PickedCase | null>(null);
  const me = useMe();
  const names = useNames("case");
  const { data: people } = useQuery(directoryQuery);
  const create = useCreateTask();
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!form.title.trim()) return;
        create.mutate(
          {
            title: form.title.trim(),
            status: form.status,
            dueDate: form.dueDate || null,
            projectId: form.projectId && !about ? Number(form.projectId) : null,
            caseId: about?.id ?? null,
            priority: form.priority || null,
            description: form.description,
            assigneeIds: form.assignee ? [Number(form.assignee)] : [],
          },
          { onSuccess: onClose },
        );
      }}
    >
      <Field label="Task name" required>
        {(p) => (
          <Input
            {...p}
            value={form.title}
            maxLength={200}
            autoFocus
            autoComplete="off"
            onChange={(e) => setForm({ ...form, title: e.target.value })}
            required
          />
        )}
      </Field>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-[repeat(2,minmax(0,1fr))]">
        <Field label="Status">
          {(p) => (
            <Select
              {...p}
              value={form.status}
              onChange={(e) => setForm({ ...form, status: e.target.value })}
              options={TASK_STATUSES.filter((s) => s === "Complete" || !isClosedTask(s))}
            />
          )}
        </Field>
        <Field label="Give to">
          {(p) => (
            <Select
              {...p}
              value={form.assignee}
              onChange={(e) => setForm({ ...form, assignee: e.target.value })}
              options={[
                { value: "", label: "Nobody yet" },
                ...(people?.users ?? []).map((u) => ({
                  value: String(u.id),
                  label: u.id === me.id ? `${u.name} (you)` : u.name,
                })),
              ]}
            />
          )}
        </Field>
        <Field label="Priority">
          {(p) => (
            <Select
              {...p}
              value={form.priority}
              onChange={(e) => setForm({ ...form, priority: e.target.value })}
              options={[
                { value: "", label: "No priority" },
                ...TASK_PRIORITIES.map((x) => ({ value: x, label: x })),
              ]}
            />
          )}
        </Field>
        <Field label="Due date">
          {(p) => (
            <Input
              {...p}
              type="date"
              value={form.dueDate}
              onChange={(e) => setForm({ ...form, dueDate: e.target.value })}
            />
          )}
        </Field>
      </div>
      <Field label="Instructions">
        {(p) => (
          <Textarea
            {...p}
            rows={2}
            maxLength={20000}
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
          />
        )}
      </Field>
      {me.modules.includes("cases") && (
        <Field label={names.One} hint="Whoever gets the task can then open it.">
          {() => <CasePicker value={about} onChange={setAbout} />}
        </Field>
      )}
      {projects.length > 0 && !about && (
        <Field label="Project">
          {(p) => (
            <Select
              {...p}
              value={form.projectId}
              onChange={(e) => setForm({ ...form, projectId: e.target.value })}
              options={[
                { value: "", label: "No project" },
                ...projects.map((x) => ({ value: String(x.id), label: x.name })),
              ]}
            />
          )}
        </Field>
      )}
      <DialogFooter>
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" loading={create.isPending}>
          Create task
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Inline "Add task" row: a title, plus optional due date and project when `full`. */
export function QuickAdd({
  status,
  parentId,
  projectId,
  full,
  placeholder = "Add task",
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
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const text = title.trim();
    if (!text) return;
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
        aria-label={status ? `New task in ${status}` : placeholder}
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
              aria-label="Project"
              className="w-44 [&_select]:h-9"
              value={project}
              onChange={(e) => setProject(e.target.value)}
              options={[
                { value: "", label: "No project" },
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
