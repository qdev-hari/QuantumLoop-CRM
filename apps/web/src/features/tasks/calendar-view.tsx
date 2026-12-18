// Month calendar of due dates, weeks starting Sunday (templates/tasks_calendar.html). Tasks and
// subtasks sit on their due day; drag one to another day, or onto Unscheduled to clear its due date.

import { FULL_MONTHS, WEEKDAYS, wallMs } from "@crm/api/src/modules/tasks/logic";
import { isFinished, stageLabel } from "@crm/shared/records";
import { addDays, daysBetween, daysInMonth } from "@crm/shared/time";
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
import { useNavigate } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useSetup } from "@/lib/setup";
import { cn } from "@/lib/utils";
import { useSetDates } from "./api";
import { DueLabel, StatusIcon, searchText, statusTone, TaskLink } from "./bits";
import { type Nested, useTasksView } from "./layout";

const weekday = (iso: string) => new Date(wallMs(iso)).getUTCDay(); // 0 = Sunday

export function monthOf(value: string | undefined, today: string) {
  return value && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) ? value : today.slice(0, 7);
}

function shiftMonth(month: string, by: number) {
  const [y, m] = month.split("-").map(Number);
  const t = new Date(Date.UTC(y!, m! - 1 + by, 1));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function CalendarView({ month: monthParam }: { month?: string }) {
  const { all, showClosed, term, today, newTask } = useTasksView();
  const navigate = useNavigate();
  const setDates = useSetDates();
  const [dragging, setDragging] = useState<Nested | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 6 } }),
    useSensor(KeyboardSensor),
  );
  const month = monthOf(monthParam, today);
  const [y, m] = month.split("-").map(Number);
  const first = `${month}-01`;
  const lastDay = `${month}-${String(daysInMonth(y!, m!)).padStart(2, "0")}`;
  const gridStart = addDays(first, -weekday(first));
  const gridEnd = addDays(lastDay, 6 - weekday(lastDay));
  const days = Array.from({ length: daysBetween(gridStart, gridEnd) + 1 }, (_, i) => addDays(gridStart, i));
  const match = (t: Nested) => !term || searchText(t).includes(term);
  const visible = all.filter((t) => (showClosed || !isFinished(t)) && match(t));
  const byDay = new Map<string, Nested[]>();
  for (const t of visible) if (t.dueDate) byDay.set(t.dueDate, [...(byDay.get(t.dueDate) ?? []), t]);
  const open = all.filter((t) => !isFinished(t) && match(t));
  const overdue = open
    .filter((t) => t.dueDate && t.dueDate < today)
    .sort((a, b) => (a.dueDate! < b.dueDate! ? -1 : 1));
  const unscheduled = open.filter((t) => !t.dueDate);
  const inMonth = days
    .filter((d) => d.startsWith(month))
    .reduce((n, d) => n + (byDay.get(d)?.length ?? 0), 0);

  const go = (to: string) =>
    navigate({
      to: ".",
      search: (prev: Record<string, unknown>) => ({ ...prev, month: to }),
      replace: true,
    } as never);

  const onEnd = (e: DragEndEvent) => {
    setDragging(null);
    const task = all.find((t) => t.id === e.active.data.current?.taskId);
    const target = e.over?.id;
    if (!task || typeof target !== "string") return;
    if (target === "none") {
      if (!task.dueDate) return;
      setDates.mutate({
        id: task.id,
        payload: { startDate: task.startDate ?? "", dueDate: "" },
        optimistic: { startDate: task.startDate, startTime: task.startTime, dueDate: null, dueTime: null },
      });
      return;
    }
    if (target === task.dueDate) return;
    // Keep the task's length: the start moves by as many days as the due date.
    const shift = task.dueDate ? daysBetween(task.dueDate, target) : 0;
    let start = task.startDate ? addDays(task.startDate, shift) : null;
    if (start && start > target) start = target;
    setDates.mutate({
      id: task.id,
      payload: { startDate: start ?? "", dueDate: target },
      optimistic: {
        startDate: start,
        startTime: start ? task.startTime : null,
        dueDate: target,
        dueTime: task.dueTime,
      },
    });
  };

  return (
    <DndContext
      sensors={sensors}
      onDragStart={(e: DragStartEvent) =>
        setDragging(all.find((t) => t.id === e.active.data.current?.taskId) ?? null)
      }
      onDragEnd={onEnd}
      onDragCancel={() => setDragging(null)}
    >
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" onClick={() => go(today.slice(0, 7))}>
          Today
        </Button>
        <Button
          variant="secondary"
          size="icon-sm"
          aria-label="Previous month"
          onClick={() => go(shiftMonth(month, -1))}
        >
          <ChevronLeft />
        </Button>
        <Button
          variant="secondary"
          size="icon-sm"
          aria-label="Next month"
          onClick={() => go(shiftMonth(month, 1))}
        >
          <ChevronRight />
        </Button>
        <h2 className="text-[17px] font-bold">
          {FULL_MONTHS[m! - 1]} {y}
        </h2>
        <span className="text-[13px] text-soft">
          {inMonth} task{inMonth === 1 ? "" : "s"} due
        </span>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="min-w-0">
          {/* Tablet and up: the month grid. */}
          <section
            className="hidden overflow-hidden rounded-panel border border-line bg-panel shadow-card sm:block"
            aria-label={`Tasks due in ${FULL_MONTHS[m! - 1]} ${y}`}
          >
            <div
              className="grid grid-cols-[repeat(7,minmax(0,1fr))] border-b border-line bg-panel-tint text-[12px] font-bold text-faint"
              aria-hidden
            >
              {WEEKDAYS.map((d) => (
                <span key={d} className="px-2 py-1.5">
                  <span className="lg:hidden">{d.slice(0, 3)}</span>
                  <span className="hidden lg:inline">{d}</span>
                </span>
              ))}
            </div>
            <div className="grid grid-cols-[repeat(7,minmax(0,1fr))]">
              {days.map((d) => (
                <DayCell
                  key={d}
                  day={d}
                  inMonth={d.startsWith(month)}
                  isToday={d === today}
                  tasks={byDay.get(d) ?? []}
                  onAdd={() => newTask({ dueDate: d })}
                />
              ))}
            </div>
          </section>
          {/* Phones: an agenda of the month's days that have tasks. */}
          <div className="grid gap-3 sm:hidden">
            {days
              .filter((d) => d.startsWith(month) && byDay.has(d))
              .map((d) => (
                <section key={d} className="rounded-panel border border-line bg-panel p-3">
                  <h3 className={cn("mb-2 text-[13px] font-bold", d === today ? "text-accent" : "text-soft")}>
                    {WEEKDAYS[weekday(d)]} {Number(d.slice(8))} {FULL_MONTHS[m! - 1]}
                  </h3>
                  <div className="grid gap-1.5">
                    {byDay.get(d)!.map((t) => (
                      <Chip key={t.id} task={t} slot="agenda" />
                    ))}
                  </div>
                </section>
              ))}
            {!inMonth && <p className="py-6 text-center text-soft">Nothing is due this month.</p>}
          </div>
        </div>
        <aside className="grid content-start gap-3" aria-label="Tasks outside the calendar">
          <SideList title="Overdue" items={overdue} empty="Nothing is overdue." alert />
          <SideList
            title="Unscheduled"
            items={unscheduled}
            empty="Every open task has a due date."
            droppable
          />
        </aside>
      </div>
      <DragOverlay dropAnimation={{ duration: 160, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }}>
        {dragging ? <ChipBody task={dragging} className="shadow-pop ring-2 ring-accent" /> : null}
      </DragOverlay>
    </DndContext>
  );
}

function DayCell({
  day,
  inMonth,
  isToday,
  tasks,
  onAdd,
}: {
  day: string;
  inMonth: boolean;
  isToday: boolean;
  tasks: Nested[];
  onAdd: () => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: day });
  const label = `${WEEKDAYS[weekday(day)]} ${Number(day.slice(8))} ${FULL_MONTHS[Number(day.slice(5, 7)) - 1]}`;
  return (
    <div
      ref={setNodeRef}
      className={cn(
        "group min-h-28 min-w-0 border-b border-r border-line p-1.5 transition-colors duration-150 [&:nth-child(7n)]:border-r-0 lg:min-h-32",
        !inMonth && "bg-panel-tint/50 text-faint",
        isOver && "bg-accent-soft",
      )}
    >
      <div className="mb-1 flex items-center justify-between">
        <span
          className={cn(
            "tabular grid size-6 place-items-center rounded-full text-[12px] font-bold",
            isToday && "bg-primary text-primary-ink",
          )}
          title={isToday ? `Today, ${label}` : label}
        >
          {Number(day.slice(8))}
        </span>
        <button
          type="button"
          onClick={onAdd}
          className="grid size-7 place-items-center rounded text-faint opacity-0 transition-opacity hover:bg-panel-tint hover:text-ink focus-visible:opacity-100 group-hover:opacity-100"
          aria-label={`Add task due ${label}`}
          title={`Add task due ${label}`}
        >
          <Plus className="size-3.5" />
        </button>
      </div>
      <div className="grid gap-1">
        {tasks.map((t) => (
          <Chip key={t.id} task={t} slot="day" compact />
        ))}
      </div>
    </div>
  );
}

function Chip({ task, compact, slot }: { task: Nested; compact?: boolean; slot: string }) {
  // The same task can show in the grid and in a side list, so drag ids carry where they are.
  const { setNodeRef, attributes, listeners, isDragging } = useDraggable({
    id: `${slot}-${task.id}`,
    data: { taskId: task.id },
  });
  return (
    <div
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      className={cn("touch-manipulation", isDragging && "opacity-35")}
    >
      <ChipBody task={task} compact={compact} />
    </div>
  );
}

function ChipBody({ task, compact, className }: { task: Nested; compact?: boolean; className?: string }) {
  const done = isFinished(task);
  const config = useSetup("task");
  return (
    <TaskLink
      id={task.id}
      title={`${task.title} · ${stageLabel(config, task.status)}`}
      className={cn(
        "flex min-w-0 items-center gap-1.5 rounded-md border border-line bg-panel px-1.5 py-1 text-[12.5px] font-semibold hover:border-line-strong",
        done && "text-soft line-through",
        statusTone(config, task.status),
        className,
      )}
    >
      <StatusIcon status={task.status} className="size-3.5" />
      <span className={cn("min-w-0 truncate text-ink", compact ? "" : "flex-1")}>{task.title}</span>
    </TaskLink>
  );
}

function SideList({
  title,
  items,
  empty,
  alert,
  droppable,
}: {
  title: string;
  items: Nested[];
  empty: string;
  alert?: boolean;
  droppable?: boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: "none", disabled: !droppable });
  const [open, setOpen] = useState(true);
  return (
    <section
      ref={droppable ? setNodeRef : undefined}
      className={cn(
        "rounded-panel border border-line bg-panel shadow-card transition-colors",
        isOver && "border-accent bg-accent-soft",
      )}
    >
      <button
        type="button"
        className="flex h-11 w-full items-center gap-2 px-3 text-left"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <ChevronRight
          className={cn("size-4 text-faint transition-transform", open && "rotate-90")}
          aria-hidden
        />
        <span className="font-bold">{title}</span>
        <span
          className={cn(
            "tabular ml-auto rounded-full px-2 text-[12px] font-bold",
            alert && items.length ? "bg-danger-soft text-danger" : "bg-panel-tint text-soft",
          )}
        >
          {items.length}
        </span>
      </button>
      {open && (
        <div className="grid gap-1 px-2 pb-2">
          {items.length ? (
            items.map((t) => (
              <div key={t.id} className="flex min-w-0 items-center gap-2">
                <div className="min-w-0 flex-1">
                  <Chip task={t} slot={title} />
                </div>
                {t.dueDate && <DueLabel date={t.dueDate} />}
              </div>
            ))
          ) : (
            <p className="px-1 pb-1 text-[13px] text-soft">{empty}</p>
          )}
        </div>
      )}
    </section>
  );
}
