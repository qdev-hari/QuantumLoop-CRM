// Task queries and optimistic mutations. One cached list feeds the list, board, calendar and Gantt
// views (SPEC 12.4); a task's detail is cached under ["task", "<id>"] so live "task:<id>" pushes hit it.
import { type ClosedAs, type CustomValues, closedAs, isFinished } from "@crm/shared/records";
import { type QueryClient, queryOptions, useQueryClient } from "@tanstack/react-query";
import type { RunningTimer } from "@/components/layout/timer-chip";
import { askReason } from "@/components/ui/confirm";
import { api, call, upload } from "@/lib/api";
import { useOptimistic } from "@/lib/query";
import { setupQuery } from "@/lib/setup";

export const fetchTasks = () => call(api.tasks.$get());
export const fetchTask = (id: number) => call(api.tasks[":id"].$get({ param: { id: String(id) } }));
/** Projects this user may file a task under (owned by the projects module). */
export const fetchTaskProjects = () => call(api.projects.options.$get());
export const fetchDirectory = () => call(api.users.directory.$get());
export const fetchTimeReport = (q: { period: string; assignee?: string; project?: string }) =>
  call(api.tasks["time-report"].$get({ query: q }));

export type TaskList = Awaited<ReturnType<typeof fetchTasks>>;
export type TaskItem = TaskList["items"][number];
export type TaskDetail = Awaited<ReturnType<typeof fetchTask>>;
export type TimeReport = Awaited<ReturnType<typeof fetchTimeReport>>;
export type DirectoryUser = Awaited<ReturnType<typeof fetchDirectory>>["users"][number];

export const LIST_KEY = ["tasks", "list"] as const;
export const taskKey = (id: number) => ["task", String(id)] as const;

export const tasksQuery = queryOptions({ queryKey: LIST_KEY, queryFn: fetchTasks, staleTime: 15_000 });
export const taskQuery = (id: number) =>
  queryOptions({ queryKey: taskKey(id), queryFn: () => fetchTask(id) });
export const taskProjectsQuery = queryOptions({
  queryKey: ["projects", "options"],
  queryFn: fetchTaskProjects,
  staleTime: 60_000,
});
export const directoryQuery = queryOptions({
  queryKey: ["directory"],
  queryFn: fetchDirectory,
  staleTime: 5 * 60_000,
});
export const timeReportQuery = (q: { period: string; assignee?: string; project?: string }) =>
  queryOptions({
    queryKey: ["tasks", "time", q.period, q.assignee ?? "", q.project ?? ""],
    queryFn: () => fetchTimeReport(q),
  });

type Fields = Partial<TaskItem> & { description?: string; custom?: CustomValues };

/** Cache updaters that change one task wherever it is shown. */
function patchList(id: number, fields: Fields) {
  return (old: TaskList | undefined) =>
    old && { ...old, items: old.items.map((t) => (t.id === id ? { ...t, ...fields } : t)) };
}
function patchDetails(id: number, fields: Fields) {
  return (old: TaskDetail | undefined) => {
    if (!old) return old;
    return {
      ...old,
      task: old.task.id === id ? { ...old.task, ...fields } : old.task,
      subtasks: old.subtasks.map((s) => (s.id === id ? { ...s, ...fields } : s)),
    };
  };
}
const everywhere = (id: number, fields: Fields): Array<[readonly unknown[], (old: any) => any]> => [
  [LIST_KEY, patchList(id, fields)],
  [["task"], patchDetails(id, fields)],
];
const settle = (id: number) => [["tasks"], ["task", String(id)], ["cases", "one"]];

export type TaskPatch = {
  title?: string;
  description?: string | null;
  status?: string;
  priority?: string | null;
  startDate?: string | null;
  dueDate?: string | null;
  startTime?: string | null;
  dueTime?: string | null;
  estimate?: string | null;
  repeat?: string | null;
  assigneeIds?: number[];
  tags?: string[];
  projectId?: number | null;
  caseId?: number | null;
  custom?: Record<string, unknown>;
  reason?: string;
};

const cached = (qc: QueryClient, id: number): TaskItem | undefined =>
  qc.getQueryData<TaskList>(LIST_KEY)?.items.find((t) => t.id === id) ??
  qc
    .getQueriesData<TaskDetail>({ queryKey: ["task"] })
    .flatMap(([, d]) => (d ? [d.task, ...d.subtasks] : []))
    .find((t) => t.id === id);

/**
 * The reason a change needs, asked before it is sent: undefined when none is needed, null when the person
 * changed their mind. The server has the rules (tasks/rules.ts) and checks them again.
 */
async function reasonForStatus(task: TaskItem | undefined, status: string, ends: ClosedAs | null) {
  if (!task || task.status === status) return undefined;
  if (ends === "stopped")
    return askReason({
      title: `Cancel “${task.title}”?`,
      reason: { label: "Why it is being cancelled" },
      confirmLabel: "Cancel task",
      danger: true,
    });
  if (ends === "lost")
    return askReason({
      title: `“${task.title}” could not be done`,
      reason: { label: "Why it could not be done" },
    });
  if (task.controlled && isFinished(task) && !ends)
    return askReason({ title: `Reopen “${task.title}”?`, reason: { label: "Why it is being reopened" } });
  return undefined;
}
const reasonToMove = async (task: TaskItem | undefined) =>
  task?.controlled && (task.startDate || task.dueDate)
    ? askReason({ title: `Move “${task.title}”?`, reason: { label: "Why the date is changing" } })
    : undefined;

async function reasonForPatch(task: TaskItem | undefined, patch: TaskPatch) {
  if (!task?.controlled) return undefined;
  if (patch.assigneeIds && task.assignees.some((a) => !patch.assigneeIds!.includes(a.id)))
    return askReason({
      title: `Give “${task.title}” to someone else?`,
      reason: { label: "Why it is changing" },
    });
  const dates = ["startDate", "dueDate", "startTime", "dueTime"] as const;
  if (dates.some((k) => k in patch && (patch[k] ?? null) !== task[k])) return reasonToMove(task);
  return undefined;
}

/** PATCH a task: only the fields sent change (C12). `optimistic` is what the screen shows at once. */
export function useUpdateTask() {
  const qc = useQueryClient();
  const m = useOptimistic({
    mutationFn: (v: { id: number; patch: TaskPatch; optimistic?: Fields }) =>
      call(api.tasks[":id"].$patch({ param: { id: String(v.id) }, json: v.patch })),
    apply: (v) => everywhere(v.id, v.optimistic ?? {}),
    invalidate: (v) => settle(v.id),
  });
  return {
    isPending: m.isPending,
    mutate: async (v: Parameters<typeof m.mutate>[0]) => {
      const reason = await reasonForPatch(cached(qc, v.id), v.patch);
      if (reason !== null) m.mutate(reason ? { ...v, patch: { ...v.patch, reason } } : v);
    },
  };
}

export function useSetStatus() {
  const qc = useQueryClient();
  const endOf = (status: string) => {
    const setup = qc.getQueryData(setupQuery.queryKey);
    return setup ? closedAs(setup.task.config, status) : null;
  };
  const m = useOptimistic({
    mutationFn: ({ id, ...json }: { id: number; status: string; reason?: string }) =>
      call(api.tasks[":id"].status.$post({ param: { id: String(id) }, json })),
    apply: (v) => everywhere(v.id, { status: v.status, closedAs: endOf(v.status) }),
    invalidate: (v) => settle(v.id),
  });
  return {
    isPending: m.isPending,
    mutate: async (v: { id: number; status: string }) => {
      const reason = await reasonForStatus(cached(qc, v.id), v.status, endOf(v.status));
      if (reason !== null) m.mutate(reason ? { ...v, reason } : v);
    },
  };
}

export type DatesPayload = { startAt: string; endAt: string } | { startDate: string; dueDate: string };

export function useSetDates() {
  const qc = useQueryClient();
  const m = useOptimistic({
    mutationFn: (v: {
      id: number;
      payload: DatesPayload;
      reason?: string;
      optimistic: Pick<TaskItem, "startDate" | "dueDate" | "startTime" | "dueTime">;
    }) =>
      call(
        api.tasks[":id"].dates.$post({
          param: { id: String(v.id) },
          json: { ...v.payload, reason: v.reason },
        }),
      ),
    apply: (v) => everywhere(v.id, v.optimistic),
    invalidate: (v) => settle(v.id),
  });
  return {
    isPending: m.isPending,
    mutate: async (v: Parameters<typeof m.mutate>[0]) => {
      const reason = await reasonToMove(cached(qc, v.id));
      if (reason !== null) m.mutate({ ...v, reason });
    },
  };
}

export function useCreateTask() {
  const qc = useQueryClient();
  return useOptimistic({
    mutationFn: (v: {
      title: string;
      status?: string;
      dueDate?: string | null;
      projectId?: number | null;
      parentId?: number | null;
      caseId?: number | null;
      priority?: string | null;
      custom?: Record<string, unknown>;
      description?: string;
      assigneeIds?: number[];
    }) => call(api.tasks.$post({ json: v })),
    onSuccess: (r) => {
      qc.setQueryData(LIST_KEY, (old: TaskList | undefined) =>
        old && !old.items.some((t) => t.id === r.task.id) ? { ...old, items: [...old.items, r.task] } : old,
      );
    },
    invalidate: (v) => [
      ["tasks"],
      ...(v.parentId ? [["task", String(v.parentId)]] : []),
      ...(v.caseId ? [["cases"]] : []),
    ],
    // The form shows what is missing beside the field.
    silent: true,
  });
}

export function useDeleteTask() {
  return useOptimistic({
    mutationFn: (id: number) => call(api.tasks[":id"].$delete({ param: { id: String(id) } })),
    apply: (id) => [
      [
        LIST_KEY,
        (old: TaskList | undefined) =>
          old && { ...old, items: old.items.filter((t) => t.id !== id && t.parentId !== id) },
      ],
    ],
    invalidate: [["tasks"], ["task"]],
    success: (r) => r.message,
  });
}

export function useComment(id: number) {
  return useOptimistic({
    mutationFn: (body: string) =>
      call(api.tasks[":id"].comments.$post({ param: { id: String(id) }, json: { body } })),
    apply: (body) => [
      [
        taskKey(id),
        (old: TaskDetail | undefined) =>
          old && {
            ...old,
            events: [
              ...old.events,
              {
                id: -Date.now(),
                kind: "comment",
                body,
                userId: null,
                userName: "You",
                createdAt: new Date().toISOString(),
              },
            ],
          },
      ],
    ],
    invalidate: [taskKey(id), ["tasks"]],
  });
}

export function useAddLink(id: number) {
  return useOptimistic({
    mutationFn: (url: string) =>
      call(api.tasks[":id"].links.$post({ param: { id: String(id) }, json: { url } })),
    invalidate: [taskKey(id)],
  });
}

export function useRemoveLink(id: number) {
  return useOptimistic({
    mutationFn: (linkId: number) => call(api.tasks.links[":id"].$delete({ param: { id: String(linkId) } })),
    apply: (linkId) => [
      [
        taskKey(id),
        (old: TaskDetail | undefined) => old && { ...old, links: old.links.filter((l) => l.id !== linkId) },
      ],
    ],
    invalidate: [taskKey(id)],
  });
}

export function useUploadFiles(id: number) {
  return useOptimistic({
    mutationFn: (files: File[]) => {
      const form = new FormData();
      for (const f of files) form.append("files", f, f.name || "pasted-image.png");
      return upload<{ saved: number; problems: string[] }>(`/tasks/${id}/files`, form);
    },
    invalidate: [taskKey(id), ["tasks"]],
  });
}

export function useRemoveFile(id: number) {
  return useOptimistic({
    mutationFn: (fileId: number) => call(api.tasks.files[":id"].$delete({ param: { id: String(fileId) } })),
    apply: (fileId) => [
      [
        taskKey(id),
        (old: TaskDetail | undefined) => old && { ...old, files: old.files.filter((f) => f.id !== fileId) },
      ],
    ],
    invalidate: [taskKey(id), ["tasks"]],
  });
}

export function useAddTime(id: number) {
  return useOptimistic({
    mutationFn: (v: { duration: string; day: string }) =>
      call(api.tasks[":id"].time.$post({ param: { id: String(id) }, json: v })),
    invalidate: [taskKey(id), ["tasks"]],
    success: "Time added.",
  });
}

export function useRemoveTime(id: number) {
  return useOptimistic({
    mutationFn: (entryId: number) => call(api.tasks.time[":id"].$delete({ param: { id: String(entryId) } })),
    apply: (entryId) => [
      [
        taskKey(id),
        (old: TaskDetail | undefined) =>
          old && { ...old, time: { ...old.time, entries: old.time.entries.filter((e) => e.id !== entryId) } },
      ],
    ],
    invalidate: [taskKey(id), ["tasks"]],
  });
}

/** Start a timer on a task, or stop the running one; the top-bar chip updates at once. */
export function useTimer() {
  const start = useOptimistic({
    mutationFn: (task: { id: number; title: string }) =>
      call(api.tasks[":id"].timer.start.$post({ param: { id: String(task.id) } })),
    apply: (task) => [
      [
        ["timer"],
        (): { running: RunningTimer } => ({
          running: { id: -1, taskId: task.id, title: task.title, startedAt: new Date().toISOString() },
        }),
      ],
      [
        ["task"],
        (old: TaskDetail | undefined) =>
          old && {
            ...old,
            time: {
              ...old.time,
              running: old.task.id === task.id ? { startedAt: new Date().toISOString() } : null,
              elsewhere: null,
            },
          },
      ],
    ],
    invalidate: [["timer"], ["task"], ["tasks"]],
  });
  const stop = useOptimistic({
    mutationFn: () => call(api.tasks.timer.stop.$post()),
    apply: () => [
      [["timer"], (): { running: RunningTimer } => ({ running: null })],
      [
        ["task"],
        (old: TaskDetail | undefined) =>
          old && { ...old, time: { ...old.time, running: null, elsewhere: null } },
      ],
    ],
    invalidate: [["timer"], ["task"], ["tasks"]],
  });
  return { start, stop };
}
