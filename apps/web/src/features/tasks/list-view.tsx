// Task list grouped by status (templates/tasks.html, _task_rows.html). Groups run Complete first and
// To Do last, as in Flask (SPEC A4); empty groups are hidden except To Do.
import {
  findField,
  firstStage,
  isFinished,
  isShown,
  stageFor,
  stageLabel,
  stagesOf,
} from "@crm/shared/records";
import { durationLabel } from "@crm/shared/time";
import {
  ChevronRight,
  CornerDownRight,
  FileText,
  MessageSquare,
  Paperclip,
  Repeat,
  Timer,
} from "lucide-react";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import { useState } from "react";
import { spring, useReducedMotion } from "@/components/motion";
import { EmptyState } from "@/components/ui/display";
import { useSetup } from "@/lib/setup";
import { cn } from "@/lib/utils";
import { useSetStatus } from "./api";
import {
  AvatarStack,
  byDueAndPriority,
  CaseChip,
  DueLabel,
  ListedFields,
  PriorityFlag,
  ProjectChip,
  StatusBadge,
  StatusIcon,
  searchText,
  TagList,
  TaskLink,
} from "./bits";
import { isWhen, type Nested, QuickAdd, useTasksView } from "./layout";
import type { When } from "./search";

const COLS = "sm:grid-cols-[minmax(0,1fr)_96px_104px_92px] lg:grid-cols-[minmax(0,1fr)_130px_130px_110px]";

export function ListView() {
  const { top, showClosed, term, filters } = useTasksView();
  const config = useSetup("task");
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const hit = (t: Nested) => !term || searchText(t).includes(term);

  if (filters.when) return <Flat when={filters.when} />;

  // Finished ones first, then from the furthest along to the ones not begun.
  const first = firstStage(config);
  const unfinished = stagesOf(config, "open").reverse();
  const groups = [...(showClosed ? stagesOf(config, "won", "lost", "stopped") : []), ...unfinished]
    .map((status) => {
      const tasks = top
        .filter((t) => t.status === status)
        .filter((t) => hit(t) || t.subtasks.some(hit))
        .sort(byDueAndPriority(config));
      return { status, tasks };
    })
    .filter((g) => g.tasks.length || (g.status === first && !term));
  const shown = groups.reduce((n, g) => n + g.tasks.length, 0);

  return (
    <div className="min-w-0 overflow-hidden rounded-panel border border-line bg-panel shadow-card">
      <div className="border-b border-line px-3 py-2 sm:px-4">
        <QuickAdd
          full
          projectId={filters.project ?? null}
          placeholder={`Add ${config.names.one.toLowerCase()}`}
        />
      </div>
      <div
        className={cn("hidden border-b border-line px-4 py-2 text-[12px] font-bold text-faint sm:grid", COLS)}
        aria-hidden
      >
        <span>Name</span>
        <span>Assignee</span>
        <span>{findField(config, "dueDate")?.label}</span>
        <span>{isShown(config, "priority") && findField(config, "priority")?.label}</span>
      </div>
      {term && !shown && (
        <EmptyState title={showClosed ? "No tasks match your search." : "No open tasks match your search."}>
          {!showClosed && "Turn on Show finished to search those too."}
        </EmptyState>
      )}
      <LayoutGroup>
        {groups.map((g) => {
          const isFolded = folded.has(g.status);
          return (
            <section
              key={g.status}
              className="border-b border-line last:border-b-0"
              aria-label={`${stageLabel(config, g.status)}, ${g.tasks.length}`}
            >
              <button
                type="button"
                className="flex h-11 w-full items-center gap-2 px-3 text-left sm:px-4"
                aria-expanded={!isFolded}
                onClick={() =>
                  setFolded((f) => {
                    const next = new Set(f);
                    next.has(g.status) ? next.delete(g.status) : next.add(g.status);
                    return next;
                  })
                }
              >
                <ChevronRight
                  className={cn(
                    "size-4 text-faint transition-transform duration-200",
                    !isFolded && "rotate-90",
                  )}
                  aria-hidden
                />
                <StatusBadge status={g.status} />
                <span className="tabular text-[12.5px] font-bold text-faint">{g.tasks.length}</span>
              </button>
              {!isFolded && (
                <div>
                  <AnimatePresence initial={false} mode="popLayout">
                    {g.tasks.map((t) => {
                      const subMatch = !!term && t.subtasks.some(hit);
                      const expanded = open.has(t.id) || subMatch;
                      return (
                        <TaskRowGroup
                          key={t.id}
                          task={t}
                          expanded={expanded}
                          subs={term && !hit(t) ? t.subtasks.filter(hit) : t.subtasks}
                          showProject={!filters.project}
                          onToggle={() =>
                            setOpen((o) => {
                              const next = new Set(o);
                              next.has(t.id) ? next.delete(t.id) : next.add(t.id);
                              return next;
                            })
                          }
                        />
                      );
                    })}
                  </AnimatePresence>
                  <div className="border-t border-line px-3 py-1 sm:px-4">
                    <QuickAdd status={g.status} projectId={filters.project ?? null} />
                  </div>
                </div>
              )}
            </section>
          );
        })}
      </LayoutGroup>
    </div>
  );
}

const EMPTY: Record<When, string> = {
  today: "Nothing is due today.",
  upcoming: "Nothing is planned for later.",
  overdue: "Nothing is overdue.",
  completed: "Nothing is completed yet.",
};

/** Tasks and subtasks of one kind, soonest first. Completed ones show the latest first. */
function Flat({ when }: { when: When }) {
  const { all, term, today, filters } = useTasksView();
  const config = useSetup("task");
  const tasks = all
    .filter((t) => isWhen(t, when, today) && (!term || searchText(t).includes(term)))
    .sort(
      when === "completed"
        ? (a, b) => String(b.completedAt).localeCompare(String(a.completedAt))
        : byDueAndPriority(config),
    );
  return (
    <div className="min-w-0 overflow-hidden rounded-panel border border-line bg-panel shadow-card">
      {tasks.map((t) => (
        <TaskRow key={t.id} task={t} showProject={!filters.project} />
      ))}
      {!tasks.length && <EmptyState title={term ? "No tasks match your search." : EMPTY[when]} />}
    </div>
  );
}

function TaskRowGroup({
  task,
  expanded,
  subs,
  showProject,
  onToggle,
}: {
  task: Nested;
  expanded: boolean;
  subs: Nested[];
  showProject: boolean;
  onToggle: () => void;
}) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      layout={reduce ? false : "position"}
      layoutId={`task-row-${task.id}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.12 } }}
      transition={spring}
    >
      <TaskRow
        task={task}
        expandable={task.subtasks.length > 0}
        expanded={expanded}
        onToggle={onToggle}
        showProject={showProject}
      />
      {expanded && subs.length > 0 && (
        <div id={`subs-${task.id}`} className="bg-panel-tint/40">
          {subs.map((s) => (
            <TaskRow key={s.id} task={s} nested showProject={false} />
          ))}
        </div>
      )}
    </motion.div>
  );
}

export function TaskRow({
  task,
  nested,
  expandable,
  expanded,
  onToggle,
  showProject,
}: {
  task: Nested;
  nested?: boolean;
  expandable?: boolean;
  expanded?: boolean;
  onToggle?: () => void;
  showProject: boolean;
}) {
  const setStatus = useSetStatus();
  const done = isFinished(task);
  const config = useSetup("task");
  return (
    <div
      className={cn(
        "group grid min-h-11 grid-cols-[minmax(0,1fr)] items-center gap-x-4 border-t border-line px-3 py-1.5 transition-colors hover:bg-panel-tint/60 sm:px-4",
        COLS,
        nested && "pl-9 sm:pl-12",
      )}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        {expandable ? (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            aria-controls={`subs-${task.id}`}
            aria-label={`${expanded ? "Hide" : "Show"} subtasks of ${task.title}`}
            className="grid size-7 shrink-0 place-items-center rounded text-faint hover:bg-panel-tint hover:text-ink"
          >
            <ChevronRight
              className={cn("size-3.5 transition-transform duration-200", expanded && "rotate-90")}
            />
          </button>
        ) : (
          !nested && <span className="w-7 shrink-0" aria-hidden />
        )}
        {nested && <CornerDownRight className="size-3.5 shrink-0 text-faint" aria-hidden />}
        <button
          type="button"
          onClick={() => setStatus.mutate({ id: task.id, status: stageFor(config, done ? "open" : "won") })}
          className="grid size-8 shrink-0 place-items-center rounded-full transition-transform hover:bg-panel-tint active:scale-90"
          aria-label={`${done ? "Reopen" : "Mark complete"}: ${task.title}`}
          title={done ? "Reopen task" : "Mark complete"}
        >
          <StatusIcon status={task.status} />
        </button>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 py-1">
          <TaskLink
            id={task.id}
            className={cn(
              "min-w-0 truncate font-semibold hover:text-link hover:underline",
              done && "text-soft line-through decoration-1",
            )}
          >
            {task.title}
          </TaskLink>
          <RowMarks task={task} />
          {showProject && !nested && <ProjectChip project={task.project} />}
          {!nested && <CaseChip task={task} />}
          <TagList tags={task.tags} />
          <ListedFields type="task" custom={task.custom} />
        </div>
      </div>
      {/* Phones: one meta line under the name. Tablet and up: columns. */}
      <div className="flex items-center gap-3 pb-1 pl-[4.25rem] sm:contents">
        <span className="sm:flex sm:items-center">
          <AvatarStack people={task.assignees} />
        </span>
        <span className="sm:block">
          <DueLabel date={task.dueDate} done={done} />
        </span>
        <span className="sm:block">
          <PriorityFlag value={task.priority} />
        </span>
      </div>
    </div>
  );
}

function RowMarks({ task }: { task: Nested }) {
  const marks: React.ReactNode[] = [];
  if (task.subtasks.length)
    marks.push(
      <span key="s" className="inline-flex items-center gap-0.5" title={`${task.subtasks.length} subtasks`}>
        <CornerDownRight className="size-3" aria-hidden />
        {task.subtasks.length}
      </span>,
    );
  if (task.hasDescription)
    marks.push(<FileText key="d" className="size-3.5" aria-label="Has a description" />);
  if (task.repeat) marks.push(<Repeat key="r" className="size-3.5" aria-label={`Repeats ${task.repeat}`} />);
  if (task.comments)
    marks.push(
      <span key="c" className="inline-flex items-center gap-0.5" title={`${task.comments} comments`}>
        <MessageSquare className="size-3" aria-hidden />
        {task.comments}
      </span>,
    );
  if (task.files)
    marks.push(
      <span key="f" className="inline-flex items-center gap-0.5" title={`${task.files} attachments`}>
        <Paperclip className="size-3" aria-hidden />
        {task.files}
      </span>,
    );
  if (task.trackedSeconds || task.timerRunning)
    marks.push(
      <span
        key="t"
        className={cn("inline-flex items-center gap-0.5", task.timerRunning && "text-success")}
        title={task.timerRunning ? "Timer running" : "Time tracked"}
      >
        <Timer className="size-3" aria-hidden />
        {task.trackedSeconds ? durationLabel(task.trackedSeconds) : "Running"}
        {task.trackedSeconds > 0 && task.timerRunning ? " · running" : ""}
      </span>,
    );
  if (!marks.length) return null;
  return (
    <span className="tabular inline-flex items-center gap-2 text-[12px] font-semibold text-faint">
      {marks}
    </span>
  );
}
