// Board: one column per status, drag a card to change its status (templates/tasks_board.html).
// On phones one column is shown at a time, chosen with a status switch.

import { closedAs, firstStage, isFinished, movesFrom, stageLabel } from "@crm/shared/records";
import {
  DndContext,
  type DragEndEvent,
  DragOverlay,
  type DragStartEvent,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { CornerDownRight, FileText, MoreHorizontal, Plus } from "lucide-react";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import { useState } from "react";
import { spring, useReducedMotion } from "@/components/motion";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from "@/components/ui/menu";
import { Segmented } from "@/components/ui/segmented";
import { useMover, useSetup } from "@/lib/setup";
import { cn } from "@/lib/utils";
import { useSetStatus } from "./api";
import {
  AvatarStack,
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
import { type Nested, QuickAdd, useTasksView } from "./layout";

export function BoardView() {
  const { top, showClosed, term, filters, newTask } = useTasksView();
  const setStatus = useSetStatus();
  const [dragging, setDragging] = useState<Nested | null>(null);
  const config = useSetup("task");
  const first = firstStage(config);
  // Given up and cancelled ones only take a column while there are any. While finished tasks are hidden,
  // their column comes up during a drag, to drop a task on.
  const statuses = config.stages
    .filter(
      (s) =>
        s.kind === "open" ||
        (s.kind === "won" && (showClosed || !!dragging)) ||
        (showClosed && top.some((t) => t.status === s.key)),
    )
    .map((s) => s.key);
  const [phoneColumn, setPhoneColumn] = useState<string>(first);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 6 } }),
    useSensor(KeyboardSensor),
  );
  const visible = top.filter((t) => !term || searchText(t).includes(term));
  const columns = statuses.map((status) => ({ status, tasks: visible.filter((t) => t.status === status) }));

  const onStart = (e: DragStartEvent) => setDragging(top.find((t) => t.id === e.active.id) ?? null);
  const onEnd = (e: DragEndEvent) => {
    setDragging(null);
    const task = top.find((t) => t.id === e.active.id);
    const status = e.over?.id;
    if (task && typeof status === "string" && status !== task.status)
      setStatus.mutate({ id: task.id, status });
  };

  return (
    <>
      <div className="mb-3 sm:hidden">
        <Segmented
          label="Board column"
          size="sm"
          value={statuses.includes(phoneColumn) ? phoneColumn : first}
          onChange={setPhoneColumn}
          options={columns.map((c) => ({
            value: c.status,
            label: stageLabel(config, c.status),
            count: c.tasks.length,
          }))}
          className="w-full"
        />
      </div>
      <DndContext
        sensors={sensors}
        onDragStart={onStart}
        onDragEnd={onEnd}
        onDragCancel={() => setDragging(null)}
      >
        <LayoutGroup>
          <section
            className="flex min-w-0 gap-3 overflow-x-auto pb-3 sm:snap-x"
            aria-label="Task board by status"
          >
            {columns.map((col) => (
              <Column
                key={col.status}
                status={col.status}
                tasks={col.tasks}
                uncounted={!showClosed && !!closedAs(config, col.status)}
                hiddenOnPhone={col.status !== (statuses.includes(phoneColumn) ? phoneColumn : first)}
                projectFilter={filters.project ?? null}
                onAdd={() => newTask({ status: col.status })}
                draggingId={dragging?.id ?? null}
              />
            ))}
          </section>
        </LayoutGroup>
        <DragOverlay dropAnimation={{ duration: 180, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }}>
          {dragging ? <Card task={dragging} overlay showProject={!filters.project} /> : null}
        </DragOverlay>
      </DndContext>
    </>
  );
}

function Column({
  status,
  tasks,
  uncounted,
  hiddenOnPhone,
  projectFilter,
  onAdd,
  draggingId,
}: {
  status: string;
  tasks: Nested[];
  /** Its tasks are hidden, so it has no number to give. */
  uncounted: boolean;
  hiddenOnPhone: boolean;
  projectFilter: number | null;
  onAdd: () => void;
  draggingId: number | null;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: status });
  return (
    <section
      ref={setNodeRef}
      aria-label={uncounted ? status : `${status}, ${tasks.length} tasks`}
      className={cn(
        "flex w-full min-w-0 shrink-0 flex-col rounded-panel border border-line bg-panel-tint/60 transition-colors duration-150 sm:w-72 sm:snap-start 2xl:w-80",
        hiddenOnPhone && "hidden sm:flex",
        isOver && "border-accent bg-accent-soft",
      )}
    >
      <header className="flex h-11 items-center gap-2 px-3">
        <StatusBadge status={status} />
        {!uncounted && <span className="tabular text-[12.5px] font-bold text-faint">{tasks.length}</span>}
        <button
          type="button"
          onClick={onAdd}
          className="ml-auto grid size-8 place-items-center rounded-md text-soft hover:bg-panel hover:text-ink"
          aria-label={`Add task in ${status}`}
          title="Add task"
        >
          <Plus className="size-4" />
        </button>
      </header>
      <div className="flex min-h-24 flex-1 flex-col gap-2 px-2 pb-2">
        <AnimatePresence initial={false} mode="popLayout">
          {tasks.map((t) => (
            <DraggableCard key={t.id} task={t} showProject={!projectFilter} ghost={draggingId === t.id} />
          ))}
        </AnimatePresence>
        <QuickAdd status={status} projectId={projectFilter} className="px-1" />
      </div>
    </section>
  );
}

function DraggableCard({ task, showProject, ghost }: { task: Nested; showProject: boolean; ghost: boolean }) {
  const reduce = useReducedMotion();
  const { setNodeRef, attributes, listeners } = useDraggable({ id: task.id });
  return (
    <motion.div
      ref={setNodeRef}
      layout={reduce ? false : "position"}
      layoutId={`card-${task.id}`}
      initial={{ opacity: 0, scale: 0.97 }}
      animate={{ opacity: ghost ? 0.35 : 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.97, transition: { duration: 0.12 } }}
      transition={spring}
      className="touch-manipulation"
      {...attributes}
      {...listeners}
      aria-roledescription="Draggable task"
      aria-label={`${task.title}, ${task.status}. Press space to pick up and arrow keys to move it to another column.`}
    >
      <Card task={task} showProject={showProject} />
    </motion.div>
  );
}

function Card({ task, overlay, showProject }: { task: Nested; overlay?: boolean; showProject: boolean }) {
  const setStatus = useSetStatus();
  const done = isFinished(task);
  const config = useSetup("task");
  const mover = useMover("task");
  return (
    <article
      className={cn(
        "grid cursor-drag gap-2 rounded-lg border border-line bg-panel p-3 shadow-card",
        overlay && "rotate-[1.5deg] shadow-pop ring-2 ring-accent",
      )}
    >
      <div className="flex min-w-0 items-start gap-2">
        <StatusIcon status={task.status} className="mt-0.5" />
        <TaskLink
          id={task.id}
          className={cn(
            "min-w-0 flex-1 break-words font-semibold leading-snug hover:text-link",
            done && "text-soft line-through",
          )}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {task.title}
        </TaskLink>
        {task.hasDescription && (
          <FileText className="mt-0.5 size-3.5 shrink-0 text-faint" aria-label="Has a description" />
        )}
        <Menu>
          <MenuTrigger asChild>
            <button
              type="button"
              className="-mr-1 -mt-1 grid size-8 shrink-0 place-items-center rounded-md text-faint hover:bg-panel-tint hover:text-ink"
              aria-label={`Move ${task.title}`}
              onPointerDown={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
            >
              <MoreHorizontal className="size-4" />
            </button>
          </MenuTrigger>
          <MenuContent>
            <MenuLabel>Move to</MenuLabel>
            {movesFrom(config, task.status, mover).map(({ key: s, label }) => (
              <MenuItem
                key={s}
                disabled={s === task.status}
                onSelect={() => setStatus.mutate({ id: task.id, status: s })}
              >
                <StatusIcon status={s} /> {label}
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
      </div>
      <div className="flex flex-wrap items-center gap-2.5">
        <AvatarStack people={task.assignees} />
        <DueLabel date={task.dueDate} done={done} />
        <PriorityFlag value={task.priority} />
      </div>
      {(task.tags.length > 0 || task.caseId || (showProject && task.project)) && (
        <div className="flex flex-wrap items-center gap-1">
          <CaseChip task={task} />
          {showProject && <ProjectChip project={task.project} />}
          <TagList tags={task.tags} />
        </div>
      )}
      <ListedFields type="task" custom={task.custom} />
      {task.subtasks.length > 0 && (
        <p className="flex items-center gap-1 text-[12px] font-semibold text-faint">
          <CornerDownRight className="size-3" aria-hidden />
          {task.subtasks.length} subtask{task.subtasks.length === 1 ? "" : "s"}
        </p>
      )}
    </article>
  );
}
