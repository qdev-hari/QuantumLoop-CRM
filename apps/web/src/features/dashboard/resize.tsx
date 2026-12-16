// Resizing a card by its edges. The size jumps from one step of the grid to the next while dragging, and
// an outline shows where it will land; the card itself changes once, on letting go, so the others don't
// shuffle about under the pointer.
import { COLUMNS, sizeLimits, type WidgetDef } from "@crm/shared/dashboard";
import { MoveDiagonal2, MoveHorizontal, MoveVertical } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

export type Size = { w: number; h: number };
type Edge = "right" | "left" | "bottom" | "corner";
/** The distance from one column, or row, to the next, and the space between cards. */
type Pitch = { x: number; y: number; gap: number };

const within = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

/** The nearest grid size to where the pointer has been dragged. `column`: the card's first, from 0. */
export function snap(
  edge: Edge,
  from: Size,
  moved: { x: number; y: number },
  pitch: Pitch,
  column: number,
  limits: ReturnType<typeof sizeLimits>,
): Size {
  const room = edge === "left" ? column + from.w : COLUMNS - column;
  const x = edge === "left" ? -moved.x : moved.x;
  return {
    w:
      edge === "bottom"
        ? from.w
        : within(from.w + Math.round(x / pitch.x), limits.minW, Math.max(limits.minW, room)),
    h:
      edge === "bottom" || edge === "corner"
        ? within(from.h + Math.round(moved.y / pitch.y), limits.minH, limits.maxH)
        : from.h,
  };
}

const EDGES = {
  right: {
    icon: MoveHorizontal,
    strip: "inset-y-2 -right-2 w-4 cursor-ew-resize",
    what: "width",
  },
  left: {
    icon: MoveHorizontal,
    strip: "inset-y-2 -left-2 w-4 cursor-ew-resize",
    what: "width, from the left",
  },
  bottom: {
    icon: MoveVertical,
    strip: "inset-x-2 -bottom-2 h-4 cursor-ns-resize",
    what: "height",
  },
  corner: {
    icon: MoveDiagonal2,
    strip: "-right-2.5 -bottom-2.5 size-6 cursor-nwse-resize",
    what: "size",
  },
} as const;

/** Handles for a card inside an element marked `data-dashboard-grid`. Laptops and up: phones set sizes. */
export function ResizeHandles({
  def,
  label,
  size,
  onSize,
  onActive,
}: {
  def: WidgetDef;
  label: string;
  size: Size;
  onSize: (size: Size) => void;
  /** While a handle is held, so that the grid can show its columns. */
  onActive: (on: boolean) => void;
}) {
  const limits = sizeLimits(def);
  const [live, setLive] = useState<{ edge: Edge; size: Size; pitch: Pitch } | null>(null);
  const hold = useRef<{ x: number; y: number; column: number } | null>(null);

  const stop = () => {
    hold.current = null;
    setLive(null);
    onActive(false);
  };
  useEffect(() => {
    if (!live) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && stop();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const start = (edge: Edge) => (e: React.PointerEvent<HTMLButtonElement>) => {
    const grid = e.currentTarget.closest<HTMLElement>("[data-dashboard-grid]");
    const card = e.currentTarget.closest<HTMLElement>("[data-dashboard-card]");
    if (!grid || !card || e.button !== 0) return;
    const box = grid.getBoundingClientRect();
    const style = getComputedStyle(grid);
    const gap = Number.parseFloat(style.columnGap);
    const pitch = { x: (box.width + gap) / COLUMNS, y: Number.parseFloat(style.gridAutoRows) + gap, gap };
    e.currentTarget.setPointerCapture(e.pointerId);
    hold.current = {
      x: e.pageX,
      y: e.pageY,
      column: Math.round((card.getBoundingClientRect().left - box.left) / pitch.x),
    };
    setLive({ edge, size, pitch });
    onActive(true);
  };
  const move = (e: React.PointerEvent) => {
    const from = hold.current;
    if (!from || !live) return;
    const next = snap(
      live.edge,
      size,
      { x: e.pageX - from.x, y: e.pageY - from.y },
      live.pitch,
      from.column,
      limits,
    );
    if (next.w !== live.size.w || next.h !== live.size.h) setLive({ ...live, size: next });
  };
  const finish = () => {
    if (!live || !hold.current) return;
    if (live.size.w !== size.w || live.size.h !== size.h) onSize(live.size);
    stop();
  };
  /** The arrow keys do the same, one step at a time. */
  const onKeys = (edge: Edge) => (e: React.KeyboardEvent) => {
    const wide = edge !== "bottom" ? { ArrowRight: 1, ArrowLeft: -1 }[e.key] : undefined;
    const tall = edge === "bottom" || edge === "corner" ? { ArrowDown: 1, ArrowUp: -1 }[e.key] : undefined;
    if (!wide && !tall) return;
    e.preventDefault();
    onSize({
      w: within(size.w + (wide ?? 0), limits.minW, COLUMNS),
      h: within(size.h + (tall ?? 0), limits.minH, limits.maxH),
    });
  };

  return (
    <>
      {live && (
        <div
          aria-hidden
          className={cn(
            "pointer-events-none absolute top-0 z-40 grid place-items-center rounded-panel bg-primary/15 ring-2 ring-primary",
            live.edge === "left" ? "right-0" : "left-0",
          )}
          style={{
            width: live.size.w * live.pitch.x - live.pitch.gap,
            height: live.size.h * live.pitch.y - live.pitch.gap,
          }}
        >
          <span className="rounded-full bg-primary px-3 py-1 text-[12.5px] font-bold text-primary-ink shadow-pop">
            {live.size.w} of {COLUMNS} wide · {live.size.h} high
          </span>
        </div>
      )}
      {(Object.keys(EDGES) as Edge[]).map((edge) => {
        const { icon: Icon, strip, what } = EDGES[edge];
        return (
          <button
            key={edge}
            type="button"
            aria-label={`Change the ${what} of ${label}, now ${size.w} of ${COLUMNS} wide and ${size.h} high. Drag, or use the arrow keys.`}
            onPointerDown={start(edge)}
            onPointerMove={move}
            onPointerUp={finish}
            onPointerCancel={stop}
            onKeyDown={onKeys(edge)}
            className={cn(
              "group/handle absolute z-20 hidden touch-none place-items-center focus-visible:outline-none lg:grid",
              edge === "corner" && "z-30",
              strip,
            )}
          >
            <span
              className={cn(
                "grid size-6 place-items-center rounded-full bg-primary text-primary-ink shadow-pop transition-opacity duration-150",
                "opacity-0 group-hover/card:opacity-60 group-hover/handle:opacity-100 group-focus-visible/handle:opacity-100 [@media(hover:none)]:opacity-70",
                live?.edge === edge && "opacity-100",
              )}
            >
              <Icon className="size-3.5" aria-hidden />
            </span>
          </button>
        );
      })}
    </>
  );
}

/** The grid's columns, shown behind the cards while one is being resized. */
export function GridColumns() {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 hidden gap-4 lg:grid lg:grid-cols-[repeat(12,minmax(0,1fr))]"
    >
      {Array.from({ length: COLUMNS }, (_, i) => (
        <span key={i} className="rounded-sm bg-primary/10" />
      ))}
    </div>
  );
}
