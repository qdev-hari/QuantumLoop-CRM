// The dashboard: numbers and panels in the order, width and height someone chose. Managers also arrange
// the dashboard each role starts with. What can be shown comes from shared/dashboard.ts.

import {
  type DashboardViewer,
  defaultSize,
  findWidget,
  HEIGHTS,
  type LayoutItem,
  MAX_WIDGETS,
  WIDTHS,
  type WidgetDef,
  widgetsFor,
} from "@crm/shared/dashboard";
import {
  DndContext,
  type DragEndEvent,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import {
  ArrowLeft,
  ArrowRight,
  GripVertical,
  LayoutDashboard,
  Plus,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/layout/app-shell";
import { CountUp, motion, quick } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Badge, EmptyState, Panel, Skeleton } from "@/components/ui/display";
import { Checkbox, Input, Select } from "@/components/ui/field";
import { AttendanceToday } from "@/features/attendance/dashboard-card";
import { TodayCard } from "@/features/attendance/my-attendance-page";
import { Celebrations } from "@/features/profile/celebrations";
import { RenewalsAttention } from "@/features/renewals/extras";
import { TeamWorkToday } from "@/features/teamwork/dashboard-card";
import { api, call, errorMessage } from "@/lib/api";
import { can, oversees, useCompany, useMe } from "@/lib/auth";
import { useLeadNames, useNames } from "@/lib/setup";
import { cn } from "@/lib/utils";
import { DayInput, FilterBar } from "./filter-bar";
import { MyTasksWidget } from "./my-tasks-widget";
import {
  type DashboardFilters,
  dashboardRolesQuery,
  type Figure,
  layoutQuery,
  numbersQuery,
  roleLayoutQuery,
} from "./queries";
import {
  CaseFollowUpsWidget,
  CaseStagesWidget,
  CaseTeamWidget,
  CaseTrendWidget,
  PriorityCasesWidget,
  VisitsWidget,
} from "./recovery-widgets";
import {
  FieldSalesWidget,
  LeadFollowUpsWidget,
  LeadMonthWidget,
  LeadTeamWidget,
  LeadTrendWidget,
  PipelineWidget,
  Shortcuts,
} from "./sales-widgets";

/** One component for each panel in the catalogue (checked in a test). */
export const PANELS: Record<string, React.ComponentType<{ filters: DashboardFilters }>> = {
  case_visits_list: VisitsWidget,
  case_followups_list: CaseFollowUpsWidget,
  case_stages: CaseStagesWidget,
  case_team: CaseTeamWidget,
  case_trend: CaseTrendWidget,
  case_priority_list: PriorityCasesWidget,
  leads_trend: LeadTrendWidget,
  leads_pipeline: PipelineWidget,
  leads_followups: LeadFollowUpsWidget,
  leads_team: LeadTeamWidget,
  leads_month: LeadMonthWidget,
  field_sales: FieldSalesWidget,
  my_attendance: TodayCard,
  attendance_today: AttendanceToday,
  my_tasks: MyTasksWidget,
  team_work: TeamWorkToday,
  renewals_list: RenewalsAttention,
  shortcuts: Shortcuts,
  celebrations: Celebrations,
};

/** Widget names in the company's own words: "Open leads" may be "Open enquiries". */
function useWidgetLabel() {
  const leads = useLeadNames();
  const cases = useNames("case");
  return (w: WidgetDef) => {
    const n = w.module === "leads" ? leads : w.module === "cases" ? cases : null;
    if (!n) return w.label;
    return w.label
      .replace(/\b(Leads|Cases)\b/, n.Many)
      .replace(/\b(leads|cases)\b/, n.many)
      .replace(/\b(Lead|Case)\b/, n.One);
  };
}

const format = (f: Figure) => (n: number) =>
  f.format === "money"
    ? `₹${compact(n)}`
    : f.format === "percent"
      ? `${n.toFixed(1)}%`
      : Math.round(n).toLocaleString("en-IN");
/** 1,25,00,000 as "1.25 Cr": a number on a small card has to fit. */
const compact = (n: number) =>
  n >= 1e7
    ? `${(n / 1e7).toFixed(2)} Cr`
    : n >= 1e5
      ? `${(n / 1e5).toFixed(2)} L`
      : Math.round(n).toLocaleString("en-IN");

function NumberCard({
  def,
  label,
  figure,
  filters,
}: {
  def: WidgetDef;
  label: string;
  figure?: Figure;
  filters: DashboardFilters;
}) {
  const tone = figure?.value
    ? figure.tone === "bad"
      ? "text-danger"
      : figure.tone === "good"
        ? "text-success"
        : ""
    : "";
  const hint = figure?.hint ?? def.hint;
  const body = (
    <>
      <p className="truncate text-[13px] font-semibold text-soft">{label}</p>
      <div
        className={cn(
          "tabular mt-1 truncate text-[26px] font-bold leading-tight tracking-tight sm:text-[30px]",
          tone,
        )}
        title={figure?.format === "money" ? `₹${figure.value.toLocaleString("en-IN")}` : undefined}
      >
        {figure ? (
          <CountUp value={figure.value} format={format(figure)} />
        ) : (
          <Skeleton className="h-8 w-16" />
        )}
      </div>
      {hint && <p className="mt-0.5 truncate text-[12px] text-faint">{hint}</p>}
    </>
  );
  const className =
    "block h-full rounded-panel border border-line bg-panel px-4 py-3 shadow-card transition-colors";
  if (!def.to) return <div className={className}>{body}</div>;
  // The list it opens is filtered the same way, as far as that list can be.
  const carry =
    def.to === "/cases" && def.search?.tab === "cases"
      ? {
          lender: filters.lender,
          priority: filters.priority,
          ...(filters.place?.startsWith("b:") ? { branch: Number(filters.place.slice(2)) } : {}),
          ...(/^\d+$/.test(filters.person ?? "") && !def.search.assignee ? { assignee: filters.person } : {}),
        }
      : {};
  return (
    <Link
      to={def.to as "/cases"}
      search={{ ...def.search, ...carry } as never}
      className={cn(className, "hover:bg-panel-tint")}
    >
      {body}
    </Link>
  );
}

const tileClass = (def: WidgetDef) =>
  cn(
    "min-w-0 lg:[grid-column:span_var(--w)] lg:[grid-row:span_var(--h)]",
    def.kind === "panel" && "col-span-2",
  );
/** A panel fills its place and scrolls inside it; on phones it is as tall as it needs. */
const FILL = "lg:[&>*]:h-full lg:[&>*]:overflow-y-auto lg:[&>*]:overscroll-contain";
const tileStyle = (i: LayoutItem) => ({ "--w": i.w, "--h": i.h }) as React.CSSProperties;
const GRID =
  "grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3 lg:auto-rows-[6.75rem] lg:grid-cols-[repeat(12,minmax(0,1fr))] lg:gap-4 lg:[grid-auto-flow:row_dense]";

function useFigures(items: LayoutItem[], filters: DashboardFilters) {
  const keys = items.filter((i) => findWidget(i.key)?.kind === "number").map((i) => i.key);
  return useQuery({ ...numbersQuery(keys, filters), enabled: keys.length > 0 }).data?.figures;
}

function WidgetBody({
  def,
  label,
  figure,
  filters,
}: {
  def: WidgetDef;
  label: string;
  figure?: Figure;
  filters: DashboardFilters;
}) {
  const View = PANELS[def.key];
  return def.kind === "number" ? (
    <NumberCard def={def} label={label} figure={figure} filters={filters} />
  ) : View ? (
    <View filters={filters} />
  ) : null;
}

export function DashboardPage() {
  const search = useSearch({ from: "/_app/" });
  const { edit, ...filters } = search;
  const navigate = useNavigate({ from: "/" });
  const { data: layout } = useSuspenseQuery(layoutQuery);
  const me = useMe();
  const company = useCompany();
  const names = useLeadNames();
  const caseNames = useNames("case");
  const label = useWidgetLabel();
  const figures = useFigures(layout.items, filters);
  const sales = me.modules.includes("leads");
  const filterable =
    layout.items.some((i) => findWidget(i.key)?.filtered) &&
    (["cases", "attendance", "tasks"] as const).some((m) => oversees(me, m));

  if (edit) return <Editor onClose={() => navigate({ search: (s) => ({ ...s, edit: undefined }) })} />;
  return (
    <>
      <PageHeader
        title="Dashboard"
        subtitle={`Today at ${company.name}.`}
        actions={
          <>
            <Button variant="secondary" onClick={() => navigate({ search: (s) => ({ ...s, edit: true }) })}>
              <LayoutDashboard /> Edit dashboard
            </Button>
            {can(me, "cases.manage") && (
              <Button asChild>
                <Link to="/cases/add">
                  <Plus /> Add {caseNames.one}
                </Link>
              </Button>
            )}
            {sales && (
              <Button asChild>
                <Link to="/leads/add">
                  <Plus /> Add {names.one}
                </Link>
              </Button>
            )}
          </>
        }
      />
      {filterable && (
        <div className="mb-4">
          <FilterBar
            value={filters}
            onChange={(patch) => navigate({ search: (s) => ({ ...s, ...patch }), replace: true })}
          >
            <DayInput
              value={filters.day}
              onChange={(day) => navigate({ search: (s) => ({ ...s, day }), replace: true })}
            />
          </FilterBar>
        </div>
      )}
      <div className={GRID}>
        {layout.items.map((i) => {
          const def = findWidget(i.key)!;
          return (
            // A panel with nothing to say (no celebrations, say) gives up its place.
            <div
              key={i.key}
              style={tileStyle(i)}
              className={cn(tileClass(def), def.kind === "panel" && FILL, "empty:hidden")}
            >
              <WidgetBody def={def} label={label(def)} figure={figures?.[i.key]} filters={filters} />
            </div>
          );
        })}
      </div>
      {!layout.items.length && (
        <Panel>
          <EmptyState icon={<LayoutDashboard />} title="Nothing on this dashboard">
            Press Edit dashboard to choose what you want here.
          </EmptyState>
        </Panel>
      )}
    </>
  );
}

// ---------- arranging ----------

const moved = <T,>(list: T[], from: number, to: number) => {
  if (from < 0 || to < 0 || to >= list.length) return list;
  const out = [...list];
  out.splice(to, 0, ...out.splice(from, 1));
  return out;
};

/** Loads what is being arranged, then starts a fresh draft of it. */
function Editor({ onClose }: { onClose: () => void }) {
  const me = useMe();
  const [roleId, setRoleId] = useState<number | null>(null);
  const { data: mine } = useSuspenseQuery(layoutQuery);
  const { data: role } = useQuery({ ...roleLayoutQuery(roleId ?? 0), enabled: roleId !== null });
  if (roleId === null)
    return (
      <Arrange
        key="mine"
        who={me}
        saved={mine}
        roleId={null}
        roleName=""
        onTarget={setRoleId}
        onClose={onClose}
      />
    );
  if (role?.id !== roleId) return <Skeleton className="h-96" />;
  return (
    <Arrange
      key={roleId}
      who={role.who}
      saved={role}
      roleId={roleId}
      roleName={role.name}
      onTarget={setRoleId}
      onClose={onClose}
    />
  );
}

function Arrange({
  who,
  saved,
  roleId,
  roleName,
  onTarget,
  onClose,
}: {
  who: DashboardViewer;
  saved: { items: LayoutItem[]; source: string };
  roleId: number | null;
  roleName: string;
  onTarget: (id: number | null) => void;
  onClose: () => void;
}) {
  const me = useMe();
  const qc = useQueryClient();
  const label = useWidgetLabel();
  const manager = me.role === "manager";
  const { data: roles } = useQuery({ ...dashboardRolesQuery, enabled: manager });
  const [items, setItems] = useState<LayoutItem[]>(saved.items);
  const [adding, setAdding] = useState(false);
  const [dragging, setDragging] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const figures = useFigures(items, {});
  const dirty = JSON.stringify(items) !== JSON.stringify(saved.items);
  const arranged = roleId === null ? saved.source === "mine" : saved.source === "role";
  const param = { id: String(roleId) };
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 6 } }),
    useSensor(KeyboardSensor),
  );

  const leave = async () =>
    !dirty ||
    (await confirmAction({
      title: "Leave without saving?",
      description: "Your changes to this dashboard will be lost.",
      confirmLabel: "Leave",
      danger: true,
    }));
  const run = async (work: Promise<{ message: string }>) => {
    setBusy(true);
    try {
      toast.success((await work).message);
      await qc.invalidateQueries({ queryKey: ["dashboard"] });
      return true;
    } catch (err) {
      toast.error(errorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    const json = { items };
    const ok = await run(
      roleId === null
        ? call(api.dashboard.layout.$put({ json }))
        : call(api.dashboard.roles[":id"].$put({ param, json })),
    );
    if (ok) onClose();
  };
  const reset = async () => {
    const ok = await confirmAction({
      title: roleId === null ? "Go back to the standard dashboard?" : `Reset the ${roleName} dashboard?`,
      description:
        roleId === null
          ? "You get the one for your role again. Your own arrangement is removed."
          : "It goes back to what fits the role's access. People who arranged their own keep it.",
      confirmLabel: "Reset",
      danger: true,
    });
    if (!ok) return;
    const done = await run(
      roleId === null
        ? call(api.dashboard.layout.$delete())
        : call(api.dashboard.roles[":id"].$delete({ param })),
    );
    if (done) onClose();
  };

  const change = (key: string, patch: Partial<LayoutItem>) =>
    setItems(items.map((i) => (i.key === key ? { ...i, ...patch } : i)));
  const drop = (e: DragEndEvent) => {
    setDragging(null);
    if (!e.over || e.over.id === e.active.id) return;
    const at = (id: unknown) => items.findIndex((i) => i.key === id);
    setItems(moved(items, at(e.active.id), at(e.over.id)));
  };

  return (
    <>
      <PageHeader
        title={roleId === null ? "Edit my dashboard" : `Edit the ${roleName} dashboard`}
        subtitle="Drag a card onto the spot you want. Use its buttons to resize, move or remove it."
      />
      <div className="sticky top-0 z-30 mb-4 flex min-w-0 flex-wrap items-center gap-2 rounded-panel border border-line bg-raised p-2.5 shadow-card">
        {manager && (
          <Select
            aria-label="Whose dashboard"
            className="w-full sm:w-60"
            value={roleId === null ? "" : String(roleId)}
            onChange={async (e) => {
              const next = Number(e.target.value) || null;
              if (await leave()) onTarget(next);
            }}
            placeholder="My own dashboard"
            options={(roles?.roles ?? []).map((r) => ({
              value: String(r.id),
              label: `Role: ${r.name}${r.arranged ? " (arranged)" : ""}`,
            }))}
          />
        )}
        <Button variant="secondary" onClick={() => setAdding(true)}>
          <Plus /> Add or remove
        </Button>
        {arranged && (
          <Button variant="ghost" onClick={reset} disabled={busy}>
            <RotateCcw /> Reset
          </Button>
        )}
        <span className="flex-1" />
        <Button variant="secondary" disabled={busy} onClick={async () => (await leave()) && onClose()}>
          Cancel
        </Button>
        <Button loading={busy} disabled={!dirty || !items.length} onClick={save}>
          Save
        </Button>
      </div>
      {roleId !== null && (
        <p className="mb-3 text-[13px] text-soft">
          Everyone with this role gets it, unless they arranged their own. Only what the role can open is
          offered. The figures you see here are yours, not theirs.
        </p>
      )}
      <DndContext
        sensors={sensors}
        collisionDetection={pointerWithin}
        onDragStart={(e) => setDragging(String(e.active.id))}
        onDragCancel={() => setDragging(null)}
        onDragEnd={drop}
      >
        <div className={GRID}>
          {items.map((i, index) => {
            const def = findWidget(i.key)!;
            return (
              <EditTile
                key={i.key}
                item={i}
                def={def}
                label={label(def)}
                index={index}
                last={items.length - 1}
                onMove={(to) => setItems(moved(items, index, to))}
                onSize={(patch) => change(i.key, patch)}
                onRemove={() => setItems(items.filter((x) => x.key !== i.key))}
              >
                <WidgetBody def={def} label={label(def)} figure={figures?.[i.key]} filters={{}} />
              </EditTile>
            );
          })}
        </div>
        <DragOverlay dropAnimation={null}>
          {dragging && (
            <div className="inline-flex items-center gap-2 rounded-panel border border-primary bg-raised px-4 py-3 font-semibold shadow-pop">
              <GripVertical className="size-4 text-soft" /> {label(findWidget(dragging)!)}
            </div>
          )}
        </DragOverlay>
      </DndContext>
      {!items.length && (
        <Panel>
          <EmptyState
            icon={<LayoutDashboard />}
            title="Nothing here yet"
            action={<Button onClick={() => setAdding(true)}>Choose what to show</Button>}
          />
        </Panel>
      )}
      {adding && (
        <Catalogue
          widgets={widgetsFor(who)}
          label={label}
          items={items}
          onChange={setItems}
          onClose={() => setAdding(false)}
        />
      )}
    </>
  );
}

const step = (list: ReadonlyArray<{ value: number }>, now: number, by: 1 | -1) =>
  list[list.findIndex((x) => x.value === now) + by]?.value;

function EditTile({
  item,
  def,
  label,
  index,
  last,
  onMove,
  onSize,
  onRemove,
  children,
}: {
  item: LayoutItem;
  def: WidgetDef;
  label: string;
  index: number;
  last: number;
  onMove: (to: number) => void;
  onSize: (patch: Partial<LayoutItem>) => void;
  onRemove: () => void;
  children: React.ReactNode;
}) {
  const drag = useDraggable({ id: item.key });
  const target = useDroppable({ id: item.key });
  const heights = HEIGHTS.filter((h) => h.value > 1);
  const button =
    "grid size-7 shrink-0 place-items-center rounded text-soft hover:bg-panel-tint hover:text-ink";
  return (
    <motion.div
      layout="position"
      transition={quick}
      ref={target.setNodeRef}
      style={tileStyle(item)}
      className={cn(
        tileClass(def),
        "relative overflow-hidden rounded-panel ring-1 ring-line-strong",
        def.kind === "number" && "min-h-[6.75rem]",
        def.kind === "panel" && "max-lg:max-h-64",
        target.isOver && !drag.isDragging && "ring-3 ring-primary",
        drag.isDragging && "opacity-40",
      )}
    >
      <div inert className={cn("h-full select-none", FILL)}>
        {children || null}
      </div>
      {/* The whole card is the handle; the buttons sit above it. */}
      <button
        type="button"
        ref={drag.setNodeRef}
        {...drag.listeners}
        {...drag.attributes}
        aria-label={`Move ${label}`}
        className="absolute inset-0 cursor-grab touch-manipulation active:cursor-grabbing"
      />
      <div className="absolute inset-x-1 bottom-1 flex items-center gap-0.5 overflow-hidden rounded-control border border-line bg-raised px-1 py-0.5 shadow-card">
        {/* A number card already shows its name. */}
        <span className="min-w-0 flex-1 truncate pl-1 text-[12px] font-semibold">
          {def.kind === "panel" && label}
        </span>
        <button
          type="button"
          className={cn(button, "disabled:opacity-30")}
          disabled={index === 0}
          aria-label={`Move ${label} earlier`}
          title="Move earlier"
          onClick={() => onMove(index - 1)}
        >
          <ArrowLeft className="size-3.5" />
        </button>
        <button
          type="button"
          className={cn(button, "disabled:opacity-30")}
          disabled={index === last}
          aria-label={`Move ${label} later`}
          title="Move later"
          onClick={() => onMove(index + 1)}
        >
          <ArrowRight className="size-3.5" />
        </button>
        <SizeButton
          what="width"
          name={label}
          text="W"
          now={WIDTHS.find((w) => w.value === item.w)?.label ?? ""}
          onClick={() => onSize({ w: step(WIDTHS, item.w, 1) ?? WIDTHS[0].value })}
        />
        {def.kind === "panel" && (
          <SizeButton
            what="height"
            name={label}
            text="H"
            now={heights.find((h) => h.value === item.h)?.label ?? ""}
            onClick={() => onSize({ h: step(heights, item.h, 1) ?? heights[0]!.value })}
          />
        )}
        <button
          type="button"
          className={button}
          aria-label={`Remove ${label}`}
          title="Remove"
          onClick={onRemove}
        >
          <X className="size-3.5" />
        </button>
      </div>
    </motion.div>
  );
}

/** Each press goes to the next size, then back to the smallest. Phones keep their own sizes. */
function SizeButton({
  what,
  name,
  text,
  now,
  onClick,
}: {
  what: string;
  name: string;
  text: string;
  now: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={`Change the ${what} of ${name}, now ${now}`}
      title={`${what === "width" ? "Width" : "Height"}: ${now}. Press for the next size.`}
      onClick={onClick}
      className="hidden h-7 shrink-0 items-center rounded px-1.5 text-[11.5px] font-bold text-soft hover:bg-panel-tint hover:text-ink lg:inline-flex"
    >
      {text}
    </button>
  );
}

function Catalogue({
  widgets,
  label,
  items,
  onChange,
  onClose,
}: {
  widgets: WidgetDef[];
  label: (w: WidgetDef) => string;
  items: LayoutItem[];
  onChange: (items: LayoutItem[]) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const found = widgets.filter((w) => `${label(w)} ${w.hint}`.toLowerCase().includes(q.trim().toLowerCase()));
  const groups = [...new Set(found.map((w) => w.group))];
  const full = items.length >= MAX_WIDGETS;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="What to show"
        description="New ones go to the end: drag them where you want."
        size="lg"
      >
        <label className="relative block">
          <span className="sr-only">Find an item</span>
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint"
            aria-hidden
          />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Find, e.g. overdue"
            className="pl-9"
          />
        </label>
        <div className="mt-3 grid gap-4">
          {groups.map((g) => (
            <section key={g}>
              <h3 className="text-[12px] font-bold uppercase tracking-wide text-faint">{g}</h3>
              <div className="grid gap-x-4 sm:grid-cols-[repeat(2,minmax(0,1fr))]">
                {found
                  .filter((w) => w.group === g)
                  .map((w) => {
                    const on = items.some((i) => i.key === w.key);
                    return (
                      <Checkbox
                        key={w.key}
                        checked={on}
                        disabled={full && !on}
                        onChange={() =>
                          onChange(
                            on
                              ? items.filter((i) => i.key !== w.key)
                              : [...items, { key: w.key, ...defaultSize(w) }],
                          )
                        }
                        label={
                          <span className="block py-1.5 leading-snug">
                            <span className="font-semibold">{label(w)}</span>{" "}
                            {w.kind === "panel" && <Badge className="h-5 px-1.5 text-[11px]">Panel</Badge>}
                            {w.hint && <span className="block text-[12.5px] text-soft">{w.hint}</span>}
                          </span>
                        }
                      />
                    );
                  })}
              </div>
            </section>
          ))}
          {!groups.length && <p className="py-6 text-center text-soft">Nothing matches.</p>}
        </div>
        <DialogFooter>
          <Button size="lg" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
