import {
  findField,
  findStage,
  isClosed,
  isShown,
  moveProblem,
  movesFrom,
  offered,
  optionLabel,
  stageLabel,
} from "@crm/shared/records";
import { dueView, timeAgo } from "@crm/shared/time";
import {
  DndContext,
  type DragEndEvent,
  DragOverlay,
  type DragStartEvent,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowRightLeft, List, Phone, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/layout/app-shell";
import { AnimatePresence, motion, spring, useReducedMotion } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Avatar, Badge, INTEREST_TONES } from "@/components/ui/display";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from "@/components/ui/menu";
import { Segmented } from "@/components/ui/segmented";
import { api, call } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import { useLeadNames, useLeadSetup, useMover } from "@/lib/setup";
import { cn } from "@/lib/utils";
import { ExtraValues } from "./extra-values";
import { usePhone } from "./lib";
import { LostDialog, type LostMove } from "./lost-dialog";
import { type KanbanData, kanbanQuery, type LeadDetail, leadKeys, setKanbanStage } from "./queries";

type Card = KanbanData["items"][number];

const DOT: Record<string, string> = {
  neutral: "bg-line-strong",
  blue: "bg-[#2b6cb0] dark:bg-[#8cbcff]",
  warning: "bg-warning",
  danger: "bg-danger",
  violet: "bg-[#6a4fd0] dark:bg-[#a993ff]",
  orange: "bg-[#e38a1e]",
  success: "bg-success",
};
function useDot() {
  const config = useLeadSetup();
  return (stage: string) => DOT[findStage(config, stage)?.tone ?? "neutral"];
}

export function KanbanPage() {
  const { data } = useSuspenseQuery(kanbanQuery);
  const me = useMe();
  const phone = usePhone();
  const config = useLeadSetup();
  const names = useLeadNames();
  const mover = useMover();
  const { stages } = config;
  const [lost, setLost] = useState<LostMove | null>(null);
  const [phoneStage, setPhoneStage] = useState<string>(stages[0]!.key);

  const columns = useMemo(() => {
    const map = Object.fromEntries(stages.map((s) => [s.key, [] as Card[]])) as Record<string, Card[]>;
    for (const l of data.items) {
      if (!map[l.stage]) map[l.stage] = [];
      map[l.stage]!.push(l);
    }
    return map;
  }, [data.items, stages]);

  const move = useOptimistic({
    mutationFn: (v: { id: number; stage: string }) =>
      call(api.leads[":id"].stage.$post({ param: { id: String(v.id) }, json: { stage: v.stage } })),
    apply: (v) => [
      [["leads", "kanban"], setKanbanStage(v.id, v.stage)],
      [["lead", v.id], (old: LeadDetail) => ({ ...old, lead: { ...old.lead, stage: v.stage } })],
    ],
    invalidate: (v) => [...leadKeys(v.id)],
  });

  const requestMove = (lead: Card, stage: string) => {
    if (lead.stage === stage) return;
    const problem = moveProblem(config, lead.stage, stage, mover);
    if (problem) return void toast.error(problem);
    const asks = findStage(config, stage)?.kind === "lost" && offered(config.lists.lostReasons, null).length;
    if (asks) setLost({ id: lead.id, name: lead.name, stage });
    else move.mutate({ id: lead.id, stage });
  };

  return (
    <>
      <PageHeader
        title={`${names.One} board`}
        subtitle={
          phone
            ? "Pick a stage, then use Move on a card."
            : "Drag a card into another column to move its stage."
        }
        actions={
          <>
            <Button asChild variant="secondary" size="sm">
              <Link to="/leads">
                <List /> List
              </Link>
            </Button>
            <Button asChild size="sm">
              <Link to="/leads/add">
                <Plus /> Add {names.one}
              </Link>
            </Button>
          </>
        }
      />
      {phone ? (
        <div className="grid gap-3">
          <Segmented
            label="Stage"
            size="sm"
            value={phoneStage}
            onChange={setPhoneStage}
            options={stages.map((s) => ({
              value: s.key,
              label: s.label,
              count: columns[s.key]?.length ?? 0,
            }))}
          />
          <Column
            stage={phoneStage}
            cards={columns[phoneStage] ?? []}
            meId={me.id}
            onMove={requestMove}
            single
          />
        </div>
      ) : (
        <Board columns={columns} meId={me.id} onMove={requestMove} />
      )}
      <LostDialog lead={lost} onClose={() => setLost(null)} />
    </>
  );
}

function Board({
  columns,
  meId,
  onMove,
}: {
  columns: Record<string, Card[]>;
  meId: number;
  onMove: (lead: Card, stage: string) => void;
}) {
  const config = useLeadSetup();
  const names = useLeadNames();
  const label = (id: unknown) => stageLabel(config, String(id));
  const [active, setActive] = useState<Card | null>(null);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }),
    useSensor(KeyboardSensor, {
      keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space", "Enter"] },
    }),
  );

  const onDragStart = (e: DragStartEvent) => setActive((e.active.data.current?.lead as Card) ?? null);
  const onDragEnd = (e: DragEndEvent) => {
    const lead = e.active.data.current?.lead as Card | undefined;
    const stage = e.over?.id as string | undefined;
    setActive(null);
    if (lead && stage) onMove(lead, stage);
  };

  return (
    <DndContext
      sensors={sensors}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={() => setActive(null)}
      accessibility={{
        screenReaderInstructions: {
          draggable:
            "To move this card, press space. Use the arrow keys to move it over another stage, then press space again to drop it, or escape to cancel.",
        },
        announcements: {
          onDragStart: ({ active: a }) => `Picked up ${(a.data.current?.lead as Card)?.name ?? names.one}.`,
          onDragOver: ({ over }) => (over ? `Over ${label(over.id)}.` : "Not over a stage."),
          onDragEnd: ({ active: a, over }) =>
            over
              ? `Dropped ${(a.data.current?.lead as Card)?.name ?? names.one} on ${label(over.id)}.`
              : "Dropped.",
          onDragCancel: () => "Move cancelled.",
        },
      }}
    >
      <motion.div
        layoutScroll
        className="-mx-3 overflow-x-auto px-3 pb-3 sm:-mx-6 sm:px-6 2xl:-mx-10 2xl:px-10"
      >
        <div className="flex w-max gap-3">
          {config.stages.map((s) => (
            <Column
              key={s.key}
              stage={s.key}
              cards={columns[s.key] ?? []}
              meId={meId}
              onMove={onMove}
              activeId={active?.id}
            />
          ))}
        </div>
      </motion.div>
      <DragOverlay dropAnimation={null}>
        {active && (
          <div className="rotate-[1.5deg] scale-[1.02] cursor-grabbing">
            <CardBody lead={active} meId={meId} lifted />
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}

function Column({
  stage,
  cards,
  meId,
  onMove,
  activeId,
  single,
}: {
  stage: string;
  cards: Card[];
  meId: number;
  onMove: (lead: Card, stage: string) => void;
  activeId?: number;
  single?: boolean;
}) {
  const config = useLeadSetup();
  return single ? (
    <section aria-label={stageLabel(config, stage)} className="grid gap-2">
      <AnimatePresence initial={false} mode="popLayout">
        {cards.map((c) => (
          <KanbanCard key={c.id} lead={c} meId={meId} onMove={onMove} draggable={false} />
        ))}
      </AnimatePresence>
      {cards.length === 0 && <Empty />}
    </section>
  ) : (
    <DroppableColumn stage={stage} count={cards.length}>
      {/* No exit animation here: a moved card remounts in its new column and springs over via layoutId. */}
      {cards.map((c) => (
        <KanbanCard key={c.id} lead={c} meId={meId} onMove={onMove} dragging={activeId === c.id} />
      ))}
      {cards.length === 0 && <Empty />}
    </DroppableColumn>
  );
}

function Empty() {
  const names = useLeadNames();
  return (
    <p className="rounded-lg border border-dashed border-line px-3 py-6 text-center text-[12.5px] text-faint">
      No {names.many} here
    </p>
  );
}

function DroppableColumn({
  stage,
  count,
  children,
}: {
  stage: string;
  count: number;
  children: React.ReactNode;
}) {
  const config = useLeadSetup();
  const dotFor = useDot();
  const label = stageLabel(config, stage);
  const { setNodeRef, isOver } = useDroppable({ id: stage });
  return (
    <section
      aria-label={`${label}, ${count}`}
      className={cn(
        "flex w-[272px] shrink-0 flex-col rounded-panel border bg-panel-tint transition-colors duration-150 2xl:w-[300px]",
        isOver ? "border-accent bg-accent-soft" : "border-line",
      )}
    >
      <header className="flex items-center gap-2 px-3 pb-2 pt-3">
        <span className={cn("size-2 rounded-full", dotFor(stage))} aria-hidden />
        <h2 className="min-w-0 flex-1 truncate text-[13.5px] font-bold">{label}</h2>
        <span className="tabular rounded-full bg-panel px-2 text-[12px] font-semibold text-soft">
          {count}
        </span>
      </header>
      <motion.div
        layoutScroll
        ref={setNodeRef}
        className="grid min-h-28 grid-cols-[minmax(0,1fr)] content-start gap-2 overflow-y-auto overflow-x-hidden px-2 pb-2 sm:max-h-[calc(100dvh-15rem)]"
      >
        {children}
      </motion.div>
    </section>
  );
}

function KanbanCard({
  lead,
  meId,
  onMove,
  dragging,
  draggable = true,
}: {
  lead: Card;
  meId: number;
  onMove: (lead: Card, stage: string) => void;
  dragging?: boolean;
  draggable?: boolean;
}) {
  const reduce = useReducedMotion();
  const config = useLeadSetup();
  const mover = useMover();
  const dotFor = useDot();
  const { setNodeRef, listeners, attributes } = useDraggable({
    id: lead.id,
    data: { lead },
    disabled: !draggable,
  });
  const { role: _role, ...dragAttrs } = attributes;

  return (
    <motion.div
      layout={reduce ? false : "position"}
      layoutId={reduce ? undefined : `kanban-${lead.id}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: dragging ? 0.35 : 1 }}
      exit={{ opacity: 0, transition: { duration: 0.1 } }}
      transition={spring}
      className="relative"
    >
      <Link
        ref={setNodeRef}
        to="/leads/$id"
        params={{ id: String(lead.id) }}
        {...(draggable ? listeners : {})}
        {...(draggable ? dragAttrs : {})}
        className={cn("block touch-manipulation rounded-lg", draggable && "cursor-grab")}
      >
        <CardBody lead={lead} meId={meId} />
      </Link>
      <Menu>
        <MenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            className="absolute right-1.5 top-1.5 size-8 bg-panel/80"
            aria-label={`Move ${lead.name} to another stage`}
          >
            <ArrowRightLeft />
          </Button>
        </MenuTrigger>
        <MenuContent className="max-h-80 overflow-y-auto">
          <MenuLabel>Move to</MenuLabel>
          {movesFrom(config, lead.stage, mover)
            .filter((s) => s.key !== lead.stage)
            .map((s) => (
              <MenuItem key={s.key} onSelect={() => onMove(lead, s.key)}>
                <span className={cn("size-2 rounded-full", dotFor(s.key))} aria-hidden />
                {s.label}
              </MenuItem>
            ))}
        </MenuContent>
      </Menu>
    </motion.div>
  );
}

function CardBody({ lead, meId, lifted }: { lead: Card; meId: number; lifted?: boolean }) {
  const config = useLeadSetup();
  const due = dueView(lead.followUpDate, isClosed(config, lead.stage));
  const interest = isShown(config, "interestLevel") ? lead.interestLevel : null;
  const interestTone = interest ? INTEREST_TONES[interest] : undefined;
  return (
    <div
      className={cn(
        "rounded-lg border border-line bg-panel p-3 pr-10 text-[13px] transition-shadow duration-150 hover:border-line-strong",
        lifted ? "shadow-pop" : "shadow-card",
        interestTone === "danger" && "border-l-[3px] border-l-danger",
        interestTone === "orange" && "border-l-[3px] border-l-[#e38a1e]",
        interestTone === "blue" && "border-l-[3px] border-l-[#2b6cb0]",
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Avatar name={lead.companyName ?? lead.name} id={lead.id} size="xs" />
        <p className="min-w-0 flex-1 truncate font-bold">{lead.companyName ?? lead.name}</p>
      </div>
      <p className="mt-1.5 truncate text-soft">{lead.name}</p>
      {lead.phone && (
        <p className="mt-0.5 flex items-center gap-1 tabular text-soft">
          <Phone className="size-3" aria-hidden /> {lead.phone}
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {interest && (
          <Badge tone={interestTone ?? "neutral"} className="h-5 px-2 text-[11px]">
            {optionLabel(findField(config, "interestLevel")?.options ?? [], interest)}
          </Badge>
        )}
        {due && (
          <Badge
            tone={due.overdue ? "danger" : due.today ? "warning" : "neutral"}
            className="h-5 px-2 text-[11px]"
          >
            {due.label}
          </Badge>
        )}
        {lead.followupManagerId && (
          <Badge tone="accent" className="h-5 px-2 text-[11px]">
            {lead.followupManagerId === meId ? "For you" : `For ${lead.followupManagerName ?? "manager"}`}
          </Badge>
        )}
      </div>
      <ExtraValues extra={lead.extra} className="mt-1.5 text-[12px]" />
      <div className="mt-2 flex items-center justify-between gap-2 text-[11.5px] text-faint">
        <span className="truncate">
          {lead.ownerId === meId ? "You" : `via ${lead.ownerName ?? "Unassigned"}`}
        </span>
        <span className="shrink-0">{timeAgo(lead.createdAt)}</span>
      </div>
    </div>
  );
}
