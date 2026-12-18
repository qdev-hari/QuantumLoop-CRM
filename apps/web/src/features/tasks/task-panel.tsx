// The task panel (templates/task_detail.html): inline-editable fields that save themselves with a
// partial PATCH, subtasks, links, attachments, time and the activity feed. Shown as a dialog over a
// task view, or as a page when /tasks/<id> is opened directly.

import { normalizeTags, REPEAT_LABELS } from "@crm/api/src/modules/tasks/logic";
import {
  cleanValue,
  type FieldDef,
  findField,
  isBlank,
  isFinished,
  isShown,
  movesFrom,
  offered,
  stageFor,
  stageLabel,
} from "@crm/shared/records";
import { durationLabel, parseDuration, shortDate } from "@crm/shared/time";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronDown, ChevronRight, Search, Trash2, X } from "lucide-react";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Avatar, EmptyState, Skeleton, Tag } from "@/components/ui/display";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/field";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/menu";
import { FieldInput } from "@/features/customize/record-fields";
import { ApiError, api, call } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { useMover, useNames, useSetup } from "@/lib/setup";
import { cn } from "@/lib/utils";
import {
  directoryQuery,
  type TaskDetail,
  type TaskPatch,
  taskProjectsQuery,
  taskQuery,
  useDeleteTask,
  useSetStatus,
  useUpdateTask,
} from "./api";
import { AvatarStack, DueLabel, ProjectChip, StatusBadge, StatusIcon, TaskLink } from "./bits";
import { CasePicker } from "./case-picker";
import { QuickAdd } from "./layout";
import {
  ActivityFeed,
  CommentBox,
  FilesSection,
  LinksSection,
  SectionTitle,
  TimerControl,
  TimeSection,
  useFileUpload,
} from "./task-sections";

export function TaskDialog({ id, onClose }: { id: number; onClose: () => void }) {
  const { data } = useQuery(taskQuery(id));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        size="xl"
        title={data ? <Crumbs detail={data} /> : "Task"}
        className="sm:max-w-[min(1180px,94vw)] lg:h-[86dvh]"
      >
        <TaskPanel id={id} onDeleted={onClose} />
      </DialogContent>
    </Dialog>
  );
}

export function TaskPage({ id }: { id: number }) {
  const { data } = useQuery(taskQuery(id));
  const navigate = useNavigate();
  const names = useNames("task");
  return (
    <div className="mx-auto max-w-[1280px]">
      {/* The visible title is an editable field; give screen readers a page heading too. */}
      <h1 className="sr-only">{data?.task.title ?? "Task"}</h1>
      <nav
        className="mb-3 flex items-center gap-1.5 text-[13px] font-semibold text-soft"
        aria-label="Breadcrumb"
      >
        <Link to="/tasks" className="hover:text-ink">
          {names.Many}
        </Link>
        {data && (
          <>
            <ChevronRight className="size-3.5" aria-hidden />
            <Crumbs detail={data} />
          </>
        )}
      </nav>
      <div className="rounded-panel border border-line bg-panel p-4 shadow-card sm:p-5">
        <TaskPanel
          id={id}
          onDeleted={(parentId) =>
            parentId
              ? navigate({ to: "/tasks/$id", params: { id: String(parentId) } })
              : navigate({ to: "/tasks" })
          }
        />
      </div>
    </div>
  );
}

function Crumbs({ detail }: { detail: TaskDetail }) {
  const names = useNames("task");
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-[14px] font-semibold text-soft">
      {detail.parent ? (
        <>
          <TaskLink id={detail.parent.id} className="truncate hover:text-ink">
            {detail.parent.title}
          </TaskLink>
          <ChevronRight className="size-3.5 shrink-0" aria-hidden />
          <span>Sub-{names.one}</span>
        </>
      ) : (
        <span>{names.One}</span>
      )}
    </span>
  );
}

export function TaskPanel({ id, onDeleted }: { id: number; onDeleted: (parentId: number | null) => void }) {
  const { data, error, isPending } = useQuery(taskQuery(id));
  // Mark this task's notifications read only when the panel is shown (not on hover preload).
  useEffect(() => {
    call(api.tasks[":id"].seen.$post({ param: { id: String(id) } })).catch(() => {});
  }, [id]);
  const upload = useFileUpload(id);
  const [dropping, setDropping] = useState(false);
  if (isPending)
    return (
      <div className="grid gap-3" aria-busy>
        <Skeleton className="h-9 w-2/3" />
        <Skeleton className="h-24" />
        <Skeleton className="h-40" />
      </div>
    );
  if (error || !data)
    return (
      <EmptyState
        title={
          error instanceof ApiError && error.status === 404
            ? "Task not found"
            : "This task could not be loaded"
        }
      >
        {error instanceof ApiError ? error.message : "Try again in a moment."}
      </EmptyState>
    );

  const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer.types).includes("Files");
  return (
    <div className="grid min-h-0 grid-cols-[minmax(0,1fr)] gap-6 lg:h-full lg:grid-cols-[minmax(0,1fr)_minmax(0,380px)]">
      <div
        className={cn(
          "relative grid min-w-0 content-start gap-5 rounded-lg lg:overflow-y-auto lg:pr-2",
          dropping && "outline-2 outline-dashed outline-accent",
        )}
        onDragOver={(e) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          setDropping(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropping(false);
        }}
        onDrop={(e) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          setDropping(false);
          upload.send(e.dataTransfer.files);
        }}
      >
        <TitleField detail={data} />
        <Notes detail={data} />
        <Fields detail={data} />
        <DescriptionField detail={data} onPaste={upload.send} />
        {!data.parent && <Subtasks detail={data} />}
        <LinksSection detail={data} />
        <FilesSection detail={data} onPick={upload.send} />
        <TimeSection detail={data} />
        {data.canDelete && <DeleteButton detail={data} onDeleted={onDeleted} />}
      </div>
      <aside
        className="flex min-h-0 min-w-0 flex-col gap-3 border-line lg:border-l lg:pl-6"
        aria-label="Activity and comments"
      >
        <div className="flex items-baseline justify-between">
          <h3 className="text-[15px] font-bold">Activity</h3>
          <span className="text-[12px] text-faint">
            Created {shortDate(data.task.createdAt.slice(0, 10))}
          </span>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto lg:pr-1">
          <ActivityFeed detail={data} />
        </div>
        <CommentBox taskId={id} />
      </aside>
    </div>
  );
}

/** Why it stopped or moved, and what the person looking can't change. */
function Notes({ detail: { task: t, rules } }: { detail: TaskDetail }) {
  const config = useSetup("task");
  const lines = [
    t.closeReason && `${stageLabel(config, t.status)}: ${t.closeReason}`,
    t.movedFrom && `Moved from ${shortDate(t.movedFrom)}${t.moveReason ? `: ${t.moveReason}` : ""}`,
    rules.controlled && !rules.manage && "Only a manager can change its dates, priority and people.",
  ].filter(Boolean);
  if (!lines.length) return null;
  return (
    <div className="grid gap-1 rounded-control bg-panel-tint px-3 py-2 text-[13px] text-soft">
      {lines.map((l) => (
        <p key={String(l)} className="break-words">
          {l}
        </p>
      ))}
    </div>
  );
}

// ---- fields ----

function useSave(detail: TaskDetail) {
  const update = useUpdateTask();
  return (patch: TaskPatch, optimistic: Record<string, unknown> = patch) =>
    update.mutate({ id: detail.task.id, patch, optimistic: optimistic as never });
}

function TitleField({ detail }: { detail: TaskDetail }) {
  const save = useSave(detail);
  const [value, setValue] = useState(detail.task.title);
  useEffect(() => setValue(detail.task.title), [detail.task.title]);
  const commit = () => {
    const title = value.trim();
    if (!title) return setValue(detail.task.title);
    if (title !== detail.task.title) save({ title });
  };
  // A long name wraps onto more lines instead of running off the edge: the box grows to fit it.
  const box = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || value === undefined) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [value]);
  return (
    <textarea
      ref={box}
      rows={1}
      value={value}
      maxLength={200}
      onChange={(e) => setValue(e.target.value.replace(/\s*\n\s*/g, " "))}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        }
        if (e.key === "Escape") setValue(detail.task.title);
      }}
      aria-label="Task name"
      className="-mx-2 block w-[calc(100%+1rem)] min-w-0 resize-none overflow-hidden rounded-control border border-transparent bg-transparent px-2 py-1 text-[22px] font-bold leading-tight tracking-tight hover:bg-field focus:border-focus focus:bg-raised focus:outline-none sm:text-[24px]"
    />
  );
}

function Row({ label, children, wide }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div
      className={cn(
        "grid min-w-0 grid-cols-[96px_minmax(0,1fr)] items-center gap-3",
        wide && "col-span-full",
      )}
    >
      <span className="text-[12.5px] font-semibold text-faint">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function Fields({ detail }: { detail: TaskDetail }) {
  const t = detail.task;
  const save = useSave(detail);
  const setStatus = useSetStatus();
  const { data: projects } = useQuery(taskProjectsQuery);
  const projectOptions = [...(projects?.items ?? [])];
  if (t.project && !projectOptions.some((p) => p.id === t.project!.id)) projectOptions.push(t.project);
  const [estimate, setEstimate] = useState(t.estimateMinutes ? durationLabel(t.estimateMinutes * 60) : "");
  useEffect(
    () => setEstimate(t.estimateMinutes ? durationLabel(t.estimateMinutes * 60) : ""),
    [t.estimateMinutes],
  );
  const locked = detail.rules.controlled && !detail.rules.manage;
  const me = useMe();
  const names = useNames("case");
  const estimateBad = !!estimate.trim() && parseDuration(estimate) === null;

  const dateField = (key: "startDate" | "dueDate", value: string) => {
    const v = value || null;
    const timeKey = key === "startDate" ? "startTime" : "dueTime";
    save({ [key]: v }, { [key]: v, ...(v ? {} : { [timeKey]: null }) });
  };

  const config = useSetup("task");
  const mover = useMover("task");
  const projectNames = useNames("project");
  const label = (key: string) => findField(config, key)?.label ?? key;
  // Drawn in the order and sections the company chose, its own fields among them.
  const rows: Record<string, React.ReactNode> = {
    priority: (
      <Row label={label("priority")}>
        <Select
          aria-label={label("priority")}
          disabled={locked}
          value={t.priority ?? ""}
          onChange={(e) => save({ priority: e.target.value || null })}
          options={[
            { value: "", label: "—" },
            ...offered(findField(config, "priority")?.options ?? [], t.priority),
          ]}
        />
      </Row>
    ),
    startDate: (
      <Row label={label("startDate")}>
        <div className="flex flex-wrap gap-2">
          <Input
            type="date"
            aria-label="Start date"
            disabled={locked}
            value={t.startDate ?? ""}
            onChange={(e) => dateField("startDate", e.target.value)}
            className="min-w-0 flex-1 basis-34"
          />
          <Input
            type="time"
            step={900}
            aria-label="Start time, optional"
            value={t.startTime ?? ""}
            disabled={locked || !t.startDate}
            onChange={(e) => save({ startTime: e.target.value || null })}
            className="min-w-28 flex-1 basis-28"
          />
        </div>
      </Row>
    ),
    dueDate: (
      <Row label={label("dueDate")}>
        <div className="flex flex-wrap gap-2">
          <Input
            type="date"
            aria-label="Due date"
            disabled={locked}
            value={t.dueDate ?? ""}
            onChange={(e) => dateField("dueDate", e.target.value)}
            className="min-w-0 flex-1 basis-34"
          />
          <Input
            type="time"
            step={900}
            aria-label="Due time, optional"
            value={t.dueTime ?? ""}
            disabled={locked || !t.dueDate}
            onChange={(e) => save({ dueTime: e.target.value || null })}
            className="min-w-28 flex-1 basis-28"
          />
        </div>
      </Row>
    ),
    repeat: (
      <Row label={label("repeat")}>
        <Select
          aria-label="Repeats"
          value={t.repeat ?? ""}
          onChange={(e) => save({ repeat: e.target.value || null }, { repeat: e.target.value || null })}
          options={Object.entries(REPEAT_LABELS).map(([value, label]) => ({ value, label }))}
        />
      </Row>
    ),
    estimate: (
      <Row label={label("estimate")}>
        <Input
          value={estimate}
          placeholder="e.g. 2h 30m"
          aria-label="Time estimate, like 2h 30m"
          aria-invalid={estimateBad || undefined}
          autoComplete="off"
          onChange={(e) => setEstimate(e.target.value)}
          onBlur={() => {
            const minutes = estimate.trim() ? parseDuration(estimate) : null;
            if (estimate.trim() && minutes === null) return;
            if (minutes !== t.estimateMinutes)
              save({ estimate: estimate.trim() || null }, { estimateMinutes: minutes });
          }}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
        {estimateBad && <p className="mt-1 text-[12px] font-semibold text-danger">Enter it like 2h 30m.</p>}
      </Row>
    ),
    tags: (
      <Row label={label("tags")} wide>
        <TagsEditor detail={detail} />
      </Row>
    ),
  };

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-x-6 gap-y-3 sm:grid-cols-[repeat(2,minmax(0,1fr))] lg:grid-cols-[minmax(0,1fr)] 2xl:grid-cols-[repeat(2,minmax(0,1fr))]">
      <Row label="Status">
        <Menu>
          <MenuTrigger asChild>
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-full hover:opacity-85"
              aria-label={`Status: ${stageLabel(config, t.status)}. Change status`}
            >
              <StatusBadge status={t.status} />
              <ChevronDown className="size-3.5 text-faint" aria-hidden />
            </button>
          </MenuTrigger>
          <MenuContent align="start">
            {movesFrom(config, t.status, {
              ...mover,
              oversees: mover.oversees || (detail.rules.controlled && detail.rules.manage),
            }).map(({ key: s, label: name, kind }) => (
              <MenuItem
                key={s}
                disabled={locked && (kind === "stopped" || isFinished(t))}
                onSelect={() => setStatus.mutate({ id: t.id, status: s })}
                className={cn(s === t.status && "font-bold")}
              >
                <StatusIcon status={s} /> {name}
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
      </Row>
      <Row label="Assignees">
        <AssigneePicker detail={detail} />
      </Row>
      {(t.caseId || (me.modules.includes("cases") && !detail.parent)) && (
        <Row label={names.One} wide>
          <div className="flex min-w-0 items-center gap-2">
            {!detail.parent && !locked && (
              <div className="min-w-0 flex-1">
                <CasePicker
                  value={
                    t.caseId
                      ? {
                          id: t.caseId,
                          number: t.caseNumber ?? "",
                          borrowerName: detail.about?.borrowerName ?? null,
                        }
                      : null
                  }
                  onChange={(c) =>
                    save(
                      { caseId: c?.id ?? null, ...(c && t.project ? { projectId: null } : {}) },
                      {
                        caseId: c?.id ?? null,
                        caseNumber: c?.number ?? null,
                        ...(c ? { projectId: null, project: null } : {}),
                      },
                    )
                  }
                />
              </div>
            )}
            {detail.about ? (
              <Link
                to="/cases/$id"
                params={{ id: String(detail.about.id) }}
                className="shrink-0 text-[13px] font-semibold text-link hover:underline"
              >
                {locked || detail.parent ? `${t.caseNumber} · ${detail.about.borrowerName}` : "Open"}
              </Link>
            ) : (
              t.caseId && <span className="text-[13px]">{t.caseNumber}</span>
            )}
          </div>
        </Row>
      )}
      {!t.caseId && (
        <Row label={projectNames.One}>
          {detail.parent ? (
            t.project ? (
              <ProjectChip project={t.project} />
            ) : (
              <span className="text-[13px] text-faint">No {projectNames.one}</span>
            )
          ) : (
            <Select
              aria-label={projectNames.One}
              value={t.project ? String(t.project.id) : ""}
              onChange={(e) => {
                const pid = e.target.value ? Number(e.target.value) : null;
                const project = projectOptions.find((p) => p.id === pid) ?? null;
                save({ projectId: pid }, { projectId: pid, project });
              }}
              options={[
                { value: "", label: `No ${projectNames.one}` },
                ...projectOptions.map((p) => ({ value: String(p.id), label: p.name })),
              ]}
            />
          )}
        </Row>
      )}
      {config.sections.map((s, i) => {
        const shown = config.fields.filter(
          (x) => x.section === s.key && !x.hidden && x.key !== "description",
        );
        if (!shown.length) return null;
        return (
          <Fragment key={s.key}>
            {i > 0 && (
              <h3 className="col-span-full pt-1 text-[12px] font-bold uppercase tracking-wide text-faint">
                {s.label}
              </h3>
            )}
            {shown.map((x) => (
              <Fragment key={x.key}>{rows[x.key] ?? <OwnField field={x} detail={detail} />}</Fragment>
            ))}
          </Fragment>
        );
      })}
      <Row label="Track time" wide>
        <TimerControl detail={detail} />
      </Row>
    </div>
  );
}

/** One of the company's own fields. It saves itself: choices at once, typing when the box is left. */
function OwnField({ field: x, detail }: { field: FieldDef; detail: TaskDetail }) {
  const save = useSave(detail);
  const saved = detail.task.custom[x.key] ?? null;
  const [value, setValue] = useState<unknown>(saved);
  const [error, setError] = useState<string | null>(null);
  const key = JSON.stringify(saved);
  useEffect(() => setValue(saved), [key]);
  const commit = (next: unknown) => {
    const r = cleanValue(x, next, saved);
    if ("problem" in r) return setError(r.problem);
    if (x.required && isBlank(r.value) && !isBlank(saved) && !detail.parent)
      return setError(`${x.label} is required.`);
    setError(null);
    if (JSON.stringify(r.value) !== key)
      save({ custom: { [x.key]: r.value } }, { custom: { ...detail.task.custom, [x.key]: r.value } });
  };
  const typed = !["choice", "multi_choice", "yes_no", "person", "file", "date"].includes(x.type);
  return (
    <div
      className={cn("min-w-0", (x.type === "long_text" || x.type === "multi_choice") && "col-span-full")}
      onBlur={typed ? () => commit(value) : undefined}
      onKeyDown={(e) => {
        if (typed && x.type !== "long_text" && e.key === "Enter") commit(value);
      }}
    >
      <FieldInput
        record="task"
        field={x}
        value={value}
        error={error}
        onChange={(v) => {
          setValue(v);
          if (!typed) commit(v);
        }}
      />
    </div>
  );
}

function AssigneePicker({ detail }: { detail: TaskDetail }) {
  const t = detail.task;
  const save = useSave(detail);
  const { data } = useQuery(directoryQuery);
  const [q, setQ] = useState("");
  // Kept until the list closes, so giving it to someone else is one change and not two.
  const [draft, setDraft] = useState<Array<{ id: number; name: string }> | null>(null);
  const now = draft ?? t.assignees;
  const chosen = new Set(now.map((a) => a.id));
  const toggle = (u: { id: number; name: string }) =>
    setDraft(
      (chosen.has(u.id) ? now.filter((a) => a.id !== u.id) : [...now, { id: u.id, name: u.name }]).sort(
        (a, b) => a.name.localeCompare(b.name),
      ),
    );
  const close = () => {
    const ids = (list: Array<{ id: number }>) => list.map((a) => a.id).join();
    if (draft && ids(draft) !== ids(t.assignees))
      save({ assigneeIds: draft.map((a) => a.id) }, { assignees: draft });
    setDraft(null);
    setQ("");
  };
  const people = (data?.users ?? []).filter((u) => !q || u.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <Popover onOpenChange={(o) => !o && close()}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={detail.rules.controlled && !detail.rules.manage}
          className="flex min-h-10 w-full min-w-0 items-center gap-2 rounded-control border border-line-strong bg-panel px-2.5 text-left hover:border-soft"
          aria-label={
            t.assignees.length
              ? `Assigned to ${t.assignees.map((a) => a.name).join(", ")}. Change`
              : "Unassigned. Assign someone"
          }
        >
          {now.length ? (
            <>
              <AvatarStack people={now} limit={4} />
              <span className="min-w-0 truncate text-[13px]">{now.map((a) => a.name).join(", ")}</span>
            </>
          ) : (
            <span className="text-[13px] text-faint">Unassigned</span>
          )}
          <ChevronDown className="ml-auto size-4 shrink-0 text-faint" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-2">
        <label className="relative mb-2 flex items-center">
          <Search className="pointer-events-none absolute left-2.5 size-4 text-faint" aria-hidden />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Find a person"
            aria-label="Find a person"
            className="h-9 pl-8"
          />
        </label>
        <div className="max-h-64 overflow-y-auto">
          {people.map((u) => (
            <label
              key={u.id}
              className="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-md px-2 hover:bg-panel-tint"
            >
              <Checkbox checked={chosen.has(u.id)} onChange={() => toggle(u)} aria-label={u.name} />
              <Avatar name={u.name} id={u.id} size="xs" />
              <span className="min-w-0 truncate text-[13.5px]">{u.name}</span>
            </label>
          ))}
          {!people.length && <p className="px-2 py-3 text-[13px] text-soft">No one matches.</p>}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function TagsEditor({ detail }: { detail: TaskDetail }) {
  const save = useSave(detail);
  const [text, setText] = useState("");
  const tags = detail.task.tags;
  const commit = (next: string[]) => {
    const clean = normalizeTags(next);
    if (clean.join(",") !== tags.join(",")) save({ tags: clean }, { tags: clean });
  };
  const add = () => {
    if (!text.trim()) return;
    commit([...tags, ...text.split(",")]);
    setText("");
  };
  return (
    <div className="flex min-h-10 min-w-0 flex-wrap items-center gap-1.5 rounded-control border border-line-strong bg-panel px-2 py-1.5 focus-within:border-focus">
      {tags.map((tag) => (
        <span key={tag} className="inline-flex items-center">
          <Tag tag={tag} className="rounded-r-none" />
          <button
            type="button"
            onClick={() => commit(tags.filter((x) => x !== tag))}
            className="grid h-5.5 w-5 place-items-center rounded-r bg-panel-tint text-faint hover:text-danger"
            aria-label={`Remove tag ${tag}`}
          >
            <X className="size-3" />
          </button>
        </span>
      ))}
      <input
        value={text}
        onChange={(e) => setText(e.target.value.replace(/,+$/, ""))}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === ",") {
            e.preventDefault();
            add();
          } else if (e.key === "Backspace" && !text && tags.length) commit(tags.slice(0, -1));
        }}
        onBlur={add}
        disabled={tags.length >= 12}
        placeholder={tags.length >= 12 ? "Up to 12 tags" : "Add tags, separated by commas"}
        aria-label="Add tags, separated by commas"
        className="h-7 min-w-28 flex-1 bg-transparent text-[13px] placeholder:text-faint focus:outline-none"
      />
    </div>
  );
}

function DescriptionField({ detail, onPaste }: { detail: TaskDetail; onPaste: (files: FileList) => void }) {
  const save = useSave(detail);
  const [value, setValue] = useState(detail.task.description);
  useEffect(() => setValue(detail.task.description), [detail.task.description]);
  const config = useSetup("task");
  const field = findField(config, "description")!;
  if (!isShown(config, "description")) return null;
  return (
    <section aria-label={field.label}>
      <SectionTitle>{field.label}</SectionTitle>
      <Textarea
        value={value}
        rows={5}
        maxLength={20000}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => {
          if (value.trim() !== detail.task.description.trim())
            save({ description: value }, { description: value.trim(), hasDescription: !!value.trim() });
        }}
        onPaste={(e) => {
          if (e.clipboardData.files.length) {
            e.preventDefault();
            onPaste(e.clipboardData.files);
          }
        }}
        placeholder={field.hint}
        aria-label={field.label}
      />
    </section>
  );
}

function Subtasks({ detail }: { detail: TaskDetail }) {
  const config = useSetup("task");
  const setStatus = useSetStatus();
  const done = detail.subtasks.filter(isFinished).length;
  return (
    <section aria-label="Subtasks">
      <SectionTitle count={detail.subtasks.length ? `${done} of ${detail.subtasks.length} done` : 0}>
        Subtasks
      </SectionTitle>
      <div className="grid gap-0.5">
        {detail.subtasks.map((s) => {
          const complete = isFinished(s);
          return (
            <div
              key={s.id}
              className="flex min-w-0 items-center gap-2 rounded-md px-1 py-0.5 hover:bg-panel-tint"
            >
              <button
                type="button"
                className="grid size-8 shrink-0 place-items-center rounded-full active:scale-90"
                aria-label={`${complete ? "Reopen" : "Mark complete"}: ${s.title}`}
                onClick={() =>
                  setStatus.mutate({ id: s.id, status: stageFor(config, complete ? "open" : "won") })
                }
              >
                <StatusIcon status={s.status} />
              </button>
              <TaskLink
                id={s.id}
                className={cn(
                  "min-w-0 flex-1 truncate text-[13.5px] font-semibold hover:text-link",
                  complete && "text-soft line-through",
                )}
              >
                {s.title}
              </TaskLink>
              <AvatarStack people={s.assignees} />
              <DueLabel date={s.dueDate} done={complete} className="w-20 text-right" />
            </div>
          );
        })}
      </div>
      <div className="mt-1 rounded-md border border-dashed border-line px-2">
        <QuickAdd parentId={detail.task.id} placeholder="Add subtask" />
      </div>
    </section>
  );
}

function DeleteButton({
  detail,
  onDeleted,
}: {
  detail: TaskDetail;
  onDeleted: (parentId: number | null) => void;
}) {
  const remove = useDeleteTask();
  return (
    <div className="border-t border-line pt-4">
      <Button
        variant="danger"
        size="sm"
        loading={remove.isPending}
        onClick={async () => {
          const ok = await confirmAction({
            title: `Delete this task${detail.subtasks.length ? " and its subtasks" : ""}?`,
            description: "Its comments, files and time entries are deleted too. This cannot be undone.",
            confirmLabel: "Delete task",
            danger: true,
          });
          if (ok) remove.mutate(detail.task.id, { onSuccess: () => onDeleted(detail.parent?.id ?? null) });
        }}
      >
        <Trash2 /> Delete task
      </Button>
    </div>
  );
}
