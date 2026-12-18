// Gantt timeline (templates/tasks_gantt.html, static/tasks.js L265-575). Layout maths live in the
// shared logic module (tested in the API suite); this file draws it and handles the pointer work:
// move a bar, resize either end, click or drag an empty row to schedule (mouse), 4 px threshold,
// auto-scroll near the edges, Esc cancels, right-click or long-press for Open task / Unschedule.

import {
  GANTT_SCALES,
  type GanttBar,
  type GanttLayout,
  type GanttScale,
  ganttLayout,
  ganttSavePayload,
  nowWallMs,
  wallStamp,
} from "@crm/api/src/modules/tasks/logic";
import { isFinished, stageLabel } from "@crm/shared/records";
import { useNavigate } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, FolderClosed, Layers } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/display";
import { Segmented } from "@/components/ui/segmented";
import { useSetup } from "@/lib/setup";
import { cn, plural } from "@/lib/utils";
import { type DatesPayload, type TaskItem, useSetDates } from "./api";
import { AvatarStack, DueLabel, StatusIcon, searchText, statusTone, TaskLink, useOpenTask } from "./bits";
import { type Nested, QuickAdd, useTasksView } from "./layout";
import { useStored } from "./use-stored";

type Mode = "move" | "start" | "end" | "new";
type Drag = {
  mode: Mode;
  taskId: number;
  has: GanttBar["has"];
  track: HTMLElement;
  x: number;
  day0: number;
  s0: number;
  n0: number;
  s: number;
  n: number;
  moved: boolean;
  pointer: string;
};

const SCALE_LABELS: Record<GanttScale, string> = {
  day: "Day",
  week: "Week",
  month: "Month",
  quarter: "Quarter",
};
const MINUTE = 60_000;

/** What the dates endpoint will store, so the bar can move before the server answers. */
function optimisticDates(task: TaskItem, payload: DatesPayload) {
  if ("startAt" in payload) {
    const begin = payload.startAt;
    const finish = payload.endAt;
    const midnight = finish.slice(11) === "00:00";
    const dueDay = midnight
      ? wallStamp(Date.parse(`${finish}:00Z`) - 86_400_000).slice(0, 10)
      : finish.slice(0, 10);
    return {
      startDate: begin.slice(0, 10),
      startTime: begin.slice(11) === "00:00" ? null : begin.slice(11),
      dueDate: dueDay,
      dueTime: midnight ? null : finish.slice(11),
    };
  }
  const start = payload.startDate || null;
  const due = payload.dueDate || null;
  let startTime = start ? task.startTime : null;
  let dueTime = due ? task.dueTime : null;
  if (start && start === due && startTime && dueTime && dueTime <= startTime) startTime = dueTime = null;
  return { startDate: start, startTime, dueDate: due, dueTime };
}

function rangeTip(layout: GanttLayout<unknown>, s: number, n: number) {
  const at = (steps: number) => new Date(layout.firstMs + steps * layout.unitMinutes * MINUTE);
  const day = (d: Date) =>
    `${d.getUTCDate()} ${d.toLocaleString("en-GB", { month: "short", timeZone: "UTC" })}`;
  const time = (d: Date) =>
    d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
  const from = at(s);
  if (layout.unitMinutes === 1440)
    return n === 1 ? day(from) : `${day(from)} – ${day(at(s + n - 1))} · ${n} days`;
  const to = at(s + n);
  const total = n * layout.unitMinutes;
  const length = [total >= 60 ? `${Math.floor(total / 60)} h` : "", total % 60 ? `${total % 60} min` : ""]
    .join(" ")
    .trim();
  return `${day(from)}, ${time(from)} – ${day(to) === day(from) ? "" : `${day(to)}, `}${time(to)} · ${length}`;
}

export function GanttView({ start }: { start?: string }) {
  const { top, showClosed, term, today, filters } = useTasksView();
  const navigate = useNavigate();
  const openTask = useOpenTask();
  const setDates = useSetDates();
  const config = useSetup("task");
  const [scale, setScale] = useStored<GanttScale>("tasks-gantt-scale", GANTT_SCALES, "day");
  const [grouping, setGrouping] = useStored<"project" | "none">(
    "tasks-gantt-group",
    ["project", "none"],
    "none",
  );
  const [nowMs, setNowMs] = useState(() => nowWallMs());
  useEffect(() => {
    const t = window.setInterval(() => setNowMs(nowWallMs()), 60_000);
    return () => window.clearInterval(t);
  }, []);

  const rows = useMemo(() => {
    if (!term) return top;
    const hit = (t: Nested) => searchText(t).includes(term);
    return top
      .filter((t) => hit(t) || t.subtasks.some(hit))
      .map((t) => (hit(t) ? t : { ...t, subtasks: t.subtasks.filter(hit) }));
  }, [top, term]);
  const layout = useMemo(
    () =>
      ganttLayout(rows, {
        scale,
        showClosed,
        group: grouping === "project",
        today,
        nowMs,
        dayStart: scale === "day" ? start : null,
      }),
    [rows, scale, showClosed, grouping, today, nowMs, start],
  );
  const width = layout.units * layout.unitWidth;

  const scroller = useRef<HTMLElement>(null);
  const sideRef = useRef<HTMLDivElement>(null);
  const sideWidth = () => sideRef.current?.offsetWidth ?? 0;
  const scrollToToday = (smooth: boolean) => {
    const el = scroller.current;
    if (!el) return;
    if (layout.todayOffset === null) {
      el.scrollLeft = 0;
      return;
    }
    const left = layout.todayOffset * layout.unitWidth - (el.clientWidth - sideWidth()) / 3;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ left: Math.max(0, left), behavior: smooth && !calm ? "smooth" : "auto" });
  };
  // Open each scale (and each paged window) at today.
  useLayoutEffect(() => scrollToToday(false), [scale, start, layout.firstDay]);

  // ---- dragging ----
  const drag = useRef<Drag | null>(null);
  const [preview, setPreview] = useState<{
    taskId: number;
    s: number;
    n: number;
    mode: Mode;
    tip: string;
    tipAt: number;
  } | null>(null);
  const [ghost, setGhost] = useState<{ taskId: number; s: number; tip: string } | null>(null);
  const [menu, setMenu] = useState<{ taskId: number; x: number; y: number } | null>(null);
  const swallowClick = useRef(false);
  const lastX = useRef(0);
  const frame = useRef(0);
  const longPress = useRef<number | undefined>(undefined);
  const byId = useMemo(() => {
    const m = new Map<number, Nested>();
    for (const t of top) {
      m.set(t.id, t);
      for (const s of t.subtasks) m.set(s.id, s);
    }
    return m;
  }, [top]);

  const stepAt = (track: HTMLElement, x: number) => {
    const box = track.getBoundingClientRect();
    return Math.max(0, Math.min(layout.units - 1, Math.floor((x - box.left) / (box.width / layout.units))));
  };

  const apply = (x: number) => {
    const d = drag.current;
    if (!d) return;
    const shift = stepAt(d.track, x) - d.day0;
    if (d.mode === "move") d.s = Math.max(0, Math.min(layout.units - d.n0, d.s0 + shift));
    else if (d.mode === "start") {
      d.s = Math.max(0, Math.min(d.s0 + d.n0 - 1, d.s0 + shift));
      d.n = d.n0 + d.s0 - d.s;
    } else if (d.mode === "end") d.n = Math.max(1, Math.min(layout.units - d.s0, d.n0 + shift));
    else {
      const step = Math.max(0, Math.min(layout.units - 1, d.day0 + shift));
      d.s = Math.min(d.day0, step);
      d.n = Math.abs(step - d.day0) + 1;
    }
    setPreview({
      taskId: d.taskId,
      s: d.s,
      n: d.n,
      mode: d.mode,
      tip: rangeTip(layout, d.s, d.n),
      tipAt: stepAt(d.track, x),
    });
  };

  const edgeScroll = () => {
    frame.current = 0;
    const d = drag.current;
    const el = scroller.current;
    if (!d?.moved || !el) return;
    const box = el.getBoundingClientRect();
    const step = lastX.current > box.right - 36 ? 8 : lastX.current < box.left + sideWidth() + 36 ? -8 : 0;
    if (step) {
      el.scrollLeft += step;
      apply(lastX.current);
    }
    frame.current = requestAnimationFrame(edgeScroll);
  };

  const finish = (cancel: boolean) => {
    const d = drag.current;
    drag.current = null;
    window.clearTimeout(longPress.current);
    if (frame.current) cancelAnimationFrame(frame.current);
    frame.current = 0;
    setPreview(null);
    document.body.style.cursor = "";
    if (!d || cancel) return;
    let { s, n } = d;
    if (!d.moved) {
      if (d.mode !== "new") return; // a plain click on a bar opens the task
      s = d.day0;
      n = 1;
    } else {
      swallowClick.current = true;
      window.setTimeout(() => (swallowClick.current = false), 0);
      if (d.mode !== "new" && s === d.s0 && n === d.n0) return;
    }
    const task = byId.get(d.taskId);
    if (!task) return;
    const payload = ganttSavePayload(layout, s, n, d.mode, d.has);
    setDates.mutate({ id: task.id, payload, optimistic: optimisticDates(task, payload) });
  };

  useEffect(() => {
    const move = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      lastX.current = e.clientX;
      if (!d.moved) {
        if (Math.abs(e.clientX - d.x) < 4) return;
        d.moved = true;
        window.clearTimeout(longPress.current);
        setGhost(null);
        document.body.style.cursor = d.mode === "move" ? "grabbing" : "ew-resize";
        frame.current = requestAnimationFrame(edgeScroll);
      }
      apply(e.clientX);
    };
    const up = () => finish(false);
    const cancel = () => finish(true);
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && drag.current) finish(true);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key);
    };
  });

  const startBarDrag = (e: React.PointerEvent<HTMLElement>, taskId: number, bar: GanttBar) => {
    if (e.button !== 0) return;
    setMenu(null);
    if (bar.clipped) return; // cut off by the visible range: it can be opened, not dragged
    const el = e.currentTarget;
    const rect = el.getBoundingClientRect();
    const edge = Math.min(8, rect.width / 3);
    const track = el.closest<HTMLElement>("[data-gantt-track]")!;
    const mode: Mode =
      e.clientX - rect.left < edge ? "start" : rect.right - e.clientX < edge ? "end" : "move";
    drag.current = {
      mode,
      taskId,
      has: bar.has,
      track,
      x: e.clientX,
      day0: stepAt(track, e.clientX),
      s0: bar.start,
      n0: bar.n,
      s: bar.start,
      n: bar.n,
      moved: false,
      pointer: e.pointerType,
    };
    lastX.current = e.clientX;
    if (e.pointerType === "touch") {
      const { clientX, clientY } = e;
      longPress.current = window.setTimeout(() => {
        if (drag.current && !drag.current.moved) {
          drag.current = null;
          setMenu({ taskId, x: clientX, y: clientY });
        }
      }, 500);
    }
  };

  const startRowSchedule = (e: React.PointerEvent<HTMLElement>, taskId: number) => {
    if (e.button !== 0 || e.pointerType === "touch" || e.target !== e.currentTarget) return;
    setMenu(null);
    const track = e.currentTarget;
    const step = stepAt(track, e.clientX);
    drag.current = {
      mode: "new",
      taskId,
      has: "both",
      track,
      x: e.clientX,
      day0: step,
      s0: step,
      n0: 1,
      s: step,
      n: 1,
      moved: false,
      pointer: e.pointerType,
    };
  };

  const hoverRow = (e: React.PointerEvent<HTMLElement>, taskId: number) => {
    if (drag.current || e.pointerType === "touch" || e.target !== e.currentTarget) {
      if (ghost && !drag.current) setGhost(null);
      return;
    }
    const step = stepAt(e.currentTarget, e.clientX);
    if (ghost?.taskId === taskId && ghost.s === step) return;
    setGhost({
      taskId,
      s: step,
      tip: `Click or drag to schedule · ${rangeTip(layout, step, 1).split(" · ")[0]}`,
    });
  };

  const shiftWindow = (days: number | null) =>
    navigate({
      to: ".",
      search: (prev: Record<string, unknown>) => ({
        ...prev,
        start: days === null ? undefined : ((days > 0 ? layout.nextStart : layout.prevStart) ?? undefined),
      }),
      replace: true,
    } as never);

  const unitBg =
    layout.scale === "day"
      ? `repeating-linear-gradient(to right, var(--line) 0 1px, transparent 1px ${layout.unitWidth * 96}px), repeating-linear-gradient(to right, color-mix(in srgb, var(--line) 45%, transparent) 0 1px, transparent 1px ${layout.unitWidth * 4}px)`
      : `repeating-linear-gradient(to right, var(--line) 0 1px, transparent 1px ${layout.unitWidth * 7}px)`;

  const taskRows = layout.rows;
  const hasRows = taskRows.length > 0;

  return (
    <div className="min-w-0">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => (scale === "day" && layout.paged ? shiftWindow(null) : scrollToToday(true))}
          title="Go to the current time"
        >
          Today
        </Button>
        <Segmented
          label="Timeline scale"
          size="sm"
          value={scale}
          onChange={(v) => {
            setScale(v);
            if (start) shiftWindow(null);
          }}
          options={GANTT_SCALES.map((s) => ({ value: s, label: SCALE_LABELS[s] }))}
        />
        {scale === "day" && (
          <>
            <Button
              variant="secondary"
              size="icon-sm"
              aria-label="A week earlier"
              title="A week earlier"
              onClick={() => shiftWindow(-7)}
            >
              <ChevronLeft />
            </Button>
            <Button
              variant="secondary"
              size="icon-sm"
              aria-label="A week later"
              title="A week later"
              onClick={() => shiftWindow(7)}
            >
              <ChevronRight />
            </Button>
          </>
        )}
        <Button
          variant={grouping === "project" ? "accent" : "secondary"}
          size="sm"
          aria-pressed={grouping === "project"}
          onClick={() => setGrouping(grouping === "project" ? "none" : "project")}
        >
          <Layers /> Group by project
        </Button>
        <p className="basis-full text-[13px] text-soft lg:ml-auto lg:basis-auto">
          {layout.rangeLabel} · {plural(layout.total, "task")} on the timeline
          {layout.unscheduled
            ? `, ${layout.unscheduled} ${scale === "day" ? "outside these two weeks or without dates" : "without dates"}`
            : ""}
          .
        </p>
      </div>

      {!hasRows ? (
        <div className="rounded-panel border border-line bg-panel">
          <EmptyState title="No tasks to show here yet." />
        </div>
      ) : (
        <section
          ref={scroller}
          className="relative overflow-x-auto overscroll-x-contain rounded-panel border border-line bg-panel shadow-card"
          aria-label={`Task timeline, ${layout.rangeLabel}`}
          onScroll={() => menu && setMenu(null)}
        >
          <div
            className="relative"
            style={{
              width: `calc(var(--side) + ${width}px)`,
              ["--side" as string]: "clamp(150px, 30vw, 280px)",
            }}
          >
            {/* Headings */}
            <div
              className="flex border-b border-line bg-panel-tint text-[11.5px] font-semibold text-soft"
              aria-hidden
            >
              <div
                ref={sideRef}
                className="sticky left-0 z-20 flex w-[var(--side)] shrink-0 items-end justify-between border-r border-line bg-panel-tint px-3 pb-1.5"
              >
                <span>Name</span>
                <span className="hidden sm:inline">Due date</span>
              </div>
              <div style={{ width }}>
                {[layout.top, layout.middle, layout.bottom].map(
                  (cells, i) =>
                    cells.length > 0 && (
                      <div key={i} className="flex h-6 border-b border-line last:border-b-0">
                        {cells.map((c, j) => (
                          <span
                            key={j}
                            className={cn(
                              "shrink-0 truncate border-r border-line px-1 leading-6",
                              i === 0 && "font-bold text-ink",
                              c.current && "bg-accent-soft font-bold text-accent",
                              c.off && "text-faint",
                            )}
                            style={{ width: c.n * layout.unitWidth }}
                          >
                            {c.label}
                          </span>
                        ))}
                      </div>
                    ),
                )}
              </div>
            </div>

            {/* Rows */}
            <div className="relative">
              {layout.todayOffset !== null && (
                <span
                  className="pointer-events-none absolute inset-y-0 z-10 w-0.5 -translate-x-1/2 bg-danger"
                  style={{ left: `calc(var(--side) + ${(layout.todayOffset + 0.5) * layout.unitWidth}px)` }}
                  aria-hidden
                />
              )}
              {taskRows.map((row, i) => {
                if (row.kind === "group")
                  return (
                    <div
                      key={`g-${row.name}-${i}`}
                      className="flex h-10 border-b border-line bg-panel-tint/70"
                    >
                      <div className="sticky left-0 z-20 flex w-[var(--side)] shrink-0 items-center gap-2 border-r border-line bg-panel-tint px-3">
                        <FolderClosed className="size-4 shrink-0 text-soft" aria-hidden />
                        <strong className="min-w-0 truncate">{row.name}</strong>
                        <span className="ml-auto shrink-0 text-[12px] text-faint">
                          {plural(row.count, "task")}
                        </span>
                      </div>
                      <div className="relative" style={{ width }}>
                        {row.summary && (
                          <span
                            className="absolute top-1/2 h-2 -translate-y-1/2 rounded-full bg-[color-mix(in_srgb,var(--text-soft)_35%,transparent)]"
                            style={{
                              left: row.summary.start * layout.unitWidth,
                              width: row.summary.n * layout.unitWidth,
                            }}
                            aria-hidden
                          />
                        )}
                      </div>
                    </div>
                  );
                const { task, bar } = row;
                const live = preview && preview.taskId === task.id ? preview : null;
                const s = live ? live.s : bar?.start;
                const n = live ? live.n : bar?.n;
                const done = isFinished(task);
                return (
                  <div
                    key={task.id}
                    className={cn("group flex h-10 border-b border-line", done && "opacity-70")}
                  >
                    <div className="sticky left-0 z-20 flex w-[var(--side)] shrink-0 items-center gap-1.5 border-r border-line bg-panel px-2 group-hover:bg-panel-tint">
                      {row.sub && <span className="w-3 shrink-0" aria-hidden />}
                      <StatusIcon status={task.status} className="size-3.5" />
                      <TaskLink
                        id={task.id}
                        className={cn(
                          "min-w-0 flex-1 truncate text-[13px] font-semibold hover:text-link",
                          done && "line-through",
                        )}
                      >
                        {task.title}
                      </TaskLink>
                      <button
                        type="button"
                        className="hidden shrink-0 rounded px-1 hover:bg-panel-tint sm:block"
                        title="Show on the timeline"
                        aria-label={`Show ${task.title} on the timeline`}
                        disabled={!bar}
                        onClick={() => {
                          const el = scroller.current;
                          if (el && bar)
                            el.scrollTo({
                              left: Math.max(0, bar.start * layout.unitWidth - 48),
                              behavior: "smooth",
                            });
                        }}
                      >
                        <DueLabel date={task.dueDate} done={done} />
                      </button>
                    </div>
                    <div
                      data-gantt-track
                      className={cn("relative shrink-0", !row.dated && "cursor-copy")}
                      style={{ width, backgroundImage: unitBg }}
                      title={row.dated ? undefined : "Not scheduled: click or drag to schedule"}
                      onPointerDown={!row.dated ? (e) => startRowSchedule(e, task.id) : undefined}
                      onPointerMove={!row.dated ? (e) => hoverRow(e, task.id) : undefined}
                      onPointerLeave={() => ghost?.taskId === task.id && setGhost(null)}
                    >
                      {!row.dated && ghost?.taskId === task.id && !preview && (
                        <>
                          <span
                            className="pointer-events-none absolute inset-y-2 rounded bg-accent-soft ring-1 ring-accent"
                            style={{ left: ghost.s * layout.unitWidth, width: layout.unitWidth }}
                            aria-hidden
                          />
                          <Tip text={ghost.tip} left={(ghost.s + 1) * layout.unitWidth} />
                        </>
                      )}
                      {s !== undefined && n !== undefined && (bar || live) && (
                        <>
                          <button
                            type="button"
                            className={cn(
                              "absolute inset-y-[7px] touch-none rounded-md border-0 bg-transparent p-0 text-left outline-offset-2",
                              statusTone(config, task.status),
                              bar?.clipped ? "cursor-pointer" : "cursor-grab",
                              live && "z-10 shadow-pop",
                            )}
                            style={{ left: s * layout.unitWidth, width: Math.max(n * layout.unitWidth, 4) }}
                            onPointerDown={bar ? (e) => startBarDrag(e, task.id, bar) : undefined}
                            onClick={(e) => {
                              if (swallowClick.current) {
                                e.preventDefault();
                                return;
                              }
                              openTask(task.id);
                            }}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              const r = e.currentTarget.getBoundingClientRect();
                              const keyed = e.clientX === 0 && e.clientY === 0;
                              setMenu({
                                taskId: task.id,
                                x: keyed ? r.left : e.clientX,
                                y: keyed ? r.bottom : e.clientY,
                              });
                            }}
                            aria-label={`${task.title}, ${stageLabel(config, task.status)}, ${bar?.label ?? ""}`}
                            title={`${task.title} · ${bar?.label ?? ""}`}
                          >
                            <span className="absolute inset-0 rounded-md bg-current opacity-85" aria-hidden />
                            {!bar?.clipped && (
                              <>
                                <span
                                  className="absolute inset-y-0 left-0 w-2 cursor-ew-resize rounded-l-md"
                                  aria-hidden
                                />
                                <span
                                  className="absolute inset-y-0 right-0 w-2 cursor-ew-resize rounded-r-md"
                                  aria-hidden
                                />
                              </>
                            )}
                          </button>
                          <span
                            className="pointer-events-none absolute top-1/2 flex -translate-y-1/2 items-center gap-1.5 whitespace-nowrap pl-1.5 text-[12px] font-semibold"
                            style={{ left: (s + n) * layout.unitWidth }}
                            aria-hidden
                          >
                            {task.assignees.length > 0 && <AvatarStack people={task.assignees} limit={2} />}
                            <span className="max-w-64 truncate">{task.title}</span>
                          </span>
                          {live?.mode && preview && (
                            <Tip text={preview.tip} left={(preview.tipAt + 1) * layout.unitWidth} above />
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
              <div className="flex border-b-0">
                <div className="sticky left-0 z-20 w-[var(--side)] shrink-0 border-r border-line bg-panel px-2 py-1">
                  <QuickAdd projectId={filters.project ?? null} />
                </div>
                <div style={{ width }} />
              </div>
            </div>
          </div>
        </section>
      )}
      {menu && (
        <BarMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          onOpen={() => openTask(menu.taskId)}
          onUnschedule={() => {
            const task = byId.get(menu.taskId);
            if (!task) return;
            setDates.mutate({
              id: task.id,
              payload: { startDate: "", dueDate: "" },
              optimistic: { startDate: null, startTime: null, dueDate: null, dueTime: null },
            });
          }}
        />
      )}
    </div>
  );
}

function Tip({ text, left, above }: { text: string; left: number; above?: boolean }) {
  return (
    <span
      className={cn(
        "pointer-events-none absolute z-30 whitespace-nowrap rounded-md bg-ink px-2 py-1 text-[11.5px] font-semibold text-canvas shadow-pop",
        above ? "-top-7" : "top-1/2 -translate-y-1/2",
      )}
      style={{ left: left + 4 }}
      aria-hidden
    >
      {text}
    </span>
  );
}

/** The bar's own right-click / long-press menu: Open task, Unschedule. */
function BarMenu({
  x,
  y,
  onClose,
  onOpen,
  onUnschedule,
}: {
  x: number;
  y: number;
  onClose: () => void;
  onOpen: () => void;
  onUnschedule: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    setPos({
      left: Math.max(8, Math.min(x, window.innerWidth - box.width - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - box.height - 8)),
    });
    el.querySelector("button")?.focus();
  }, [x, y]);
  useEffect(() => {
    const away = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const close = () => onClose();
    document.addEventListener("pointerdown", away, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    window.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [onClose]);
  const onKey = (e: React.KeyboardEvent) => {
    const items = Array.from(ref.current?.querySelectorAll("button") ?? []);
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      items[(at + 1) % items.length]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      items[(at + items.length - 1) % items.length]?.focus();
    }
  };
  const item =
    "flex h-9 w-full items-center rounded-md px-2.5 text-left text-[13.5px] font-medium hover:bg-panel-tint focus:bg-panel-tint focus:outline-none";
  return (
    <div
      ref={ref}
      role="menu"
      aria-label="Task on the timeline"
      onKeyDown={onKey}
      className="pop-content fixed z-50 min-w-40 rounded-lg border border-line bg-raised p-1 shadow-pop"
      style={pos}
      data-state="open"
    >
      <button
        type="button"
        role="menuitem"
        className={item}
        onClick={() => {
          onClose();
          onOpen();
        }}
      >
        Open task
      </button>
      <button
        type="button"
        role="menuitem"
        className={item}
        onClick={() => {
          onClose();
          onUnschedule();
        }}
      >
        Unschedule
      </button>
    </div>
  );
}
