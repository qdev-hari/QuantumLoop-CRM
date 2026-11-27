import { longDate, todayIst } from "@crm/shared/time";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  AlarmClock,
  BellRing,
  CalendarClock,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Pencil,
  Plus,
  Repeat,
  RotateCcw,
  Sunrise,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import {
  AnimatedList,
  AnimatePresence,
  ListItem,
  motion,
  quick,
  useReducedMotion,
} from "@/components/motion";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Badge, EmptyState, Panel } from "@/components/ui/display";
import { api, call } from "@/lib/api";
import { useOptimistic } from "@/lib/query";
import { COUNTS_KEY, type Counts } from "@/lib/realtime";
import { cn, formatDay } from "@/lib/utils";
import {
  type MonthView,
  monthOf,
  monthWeeks,
  type ReminderItem,
  remindersQuery,
  selectedDay,
  shiftMonth,
  WEEKDAYS,
} from "./queries";
import { ReminderDialog } from "./reminder-dialog";

export type RemindersSearch = { day?: string; edit?: "new" | number };

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function monthTitle(month: string) {
  return `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
}

/** Counts badge: one fewer reminder due, until the server's push confirms. */
function lessDue(old: Counts | null | undefined, n = 1) {
  if (!old) return old;
  return { ...old, remindersDue: Math.max(0, old.remindersDue - n) };
}

export function RemindersPage({ search }: { search: RemindersSearch }) {
  const day = selectedDay(search.day);
  const month = monthOf(day);
  const { data } = useSuspenseQuery(remindersQuery(month));
  const qc = useQueryClient();
  const navigate = useNavigate();

  // Keep the neighbouring months warm so month changes are instant.
  useEffect(() => {
    qc.prefetchQuery(remindersQuery(shiftMonth(month, -1)));
    qc.prefetchQuery(remindersQuery(shiftMonth(month, 1)));
  }, [month]);

  // Due and snooze states change with the clock; refresh at the next minute.
  useEffect(() => {
    const t = window.setTimeout(
      () => qc.invalidateQueries({ queryKey: ["reminders", month] }),
      60_000 - (Date.now() % 60_000) + 500,
    );
    return () => window.clearTimeout(t);
  }, [data, month]);

  const go = (next: RemindersSearch, replace = false) =>
    navigate({ to: "/reminders", search: next, replace, resetScroll: false });

  const byDay = useMemo(() => {
    const map = new Map<string, ReminderItem[]>();
    for (const item of data.items) {
      const list = map.get(item.date) ?? [];
      list.push(item);
      map.set(item.date, list);
    }
    return map;
  }, [data.items]);

  return (
    <>
      <PageHeader
        title="My reminders"
        subtitle="Your private calendar · India Standard Time"
        actions={
          <Button onClick={() => go({ day, edit: "new" })}>
            <Plus /> New reminder
          </Button>
        }
      />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,360px)] lg:gap-5 2xl:grid-cols-[minmax(0,1fr)_minmax(0,420px)]">
        <MonthCalendar
          month={month}
          day={day}
          today={data.today}
          byDay={byDay}
          onSelect={(d) => go({ day: d }, monthOf(d) === month)}
        />
        <DayAgenda
          day={day}
          month={month}
          items={byDay.get(day) ?? []}
          onAdd={() => go({ day, edit: "new" })}
          onEdit={(id) => go({ day, edit: id })}
        />
      </div>
      <ReminderDialog
        target={search.edit}
        day={day}
        items={data.items}
        onClose={() => go({ day }, true)}
        onSaved={(d) => go({ day: d }, true)}
      />
    </>
  );
}

function MonthCalendar({
  month,
  day,
  today,
  byDay,
  onSelect,
}: {
  month: string;
  day: string;
  today: string;
  byDay: Map<string, ReminderItem[]>;
  onSelect: (day: string) => void;
}) {
  const reduce = useReducedMotion();
  const previous = useRef(month);
  const direction = month > previous.current ? 1 : month < previous.current ? -1 : 0;
  useEffect(() => {
    previous.current = month;
  }, [month]);
  const weeks = monthWeeks(month);

  const moveTo = (target: string) => {
    // Keep the same day number where the month has it.
    const d = Math.min(
      Number(day.slice(8, 10)),
      new Date(Date.UTC(Number(target.slice(0, 4)), Number(target.slice(5, 7)), 0)).getUTCDate(),
    );
    onSelect(target === monthOf(today) ? today : `${target}-${String(d).padStart(2, "0")}`);
  };

  return (
    <Panel className="overflow-hidden" aria-label="Monthly calendar">
      <div className="flex min-w-0 items-center gap-2 border-b border-line px-3 py-2.5 sm:px-4">
        <h2 className="min-w-0 flex-1 truncate text-[16px] font-bold sm:text-[17px]">{monthTitle(month)}</h2>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Previous month"
          onClick={() => moveTo(shiftMonth(month, -1))}
        >
          <ChevronLeft />
        </Button>
        <Button variant="secondary" size="sm" onClick={() => onSelect(todayIst())} disabled={day === today}>
          Today
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Next month"
          onClick={() => moveTo(shiftMonth(month, 1))}
        >
          <ChevronRight />
        </Button>
      </div>
      <div className="grid grid-cols-[repeat(7,minmax(0,1fr))] border-b border-line bg-panel-tint">
        {WEEKDAYS.map((w) => (
          <span
            key={w}
            className="py-1.5 text-center text-[11.5px] font-bold uppercase tracking-wide text-faint"
          >
            <span className="sm:hidden">{w.slice(0, 1)}</span>
            <span className="hidden sm:inline">{w}</span>
          </span>
        ))}
      </div>
      <div className="relative overflow-hidden">
        <AnimatePresence initial={false} mode="popLayout" custom={direction}>
          <motion.div
            key={month}
            custom={direction}
            variants={{
              enter: (dir: number) => ({ x: reduce ? 0 : `${dir * 12}%`, opacity: 0 }),
              center: { x: 0, opacity: 1 },
              exit: (dir: number) => ({ x: reduce ? 0 : `${dir * -12}%`, opacity: 0 }),
            }}
            initial="enter"
            animate="center"
            exit="exit"
            transition={{ ...quick, duration: 0.24 }}
            className="grid grid-cols-[repeat(7,minmax(0,1fr))]"
          >
            {weeks
              .flat()
              .map((d, i) =>
                d ? (
                  <DayCell
                    key={d}
                    date={d}
                    items={byDay.get(d) ?? []}
                    selected={d === day}
                    today={d === today}
                    onSelect={onSelect}
                  />
                ) : (
                  <span
                    key={`blank-${i}`}
                    className="min-h-14 border-b border-r border-line bg-panel-tint/50 sm:min-h-24 [&:nth-child(7n)]:border-r-0"
                  />
                ),
              )}
          </motion.div>
        </AnimatePresence>
      </div>
    </Panel>
  );
}

function DayCell({
  date,
  items,
  selected,
  today,
  onSelect,
}: {
  date: string;
  items: ReminderItem[];
  selected: boolean;
  today: boolean;
  onSelect: (day: string) => void;
}) {
  const due = items.some((i) => i.status === "due");
  const first = items[0];
  const n = Number(date.slice(8, 10));
  return (
    <button
      type="button"
      onClick={() => onSelect(date)}
      aria-current={selected ? "date" : undefined}
      aria-label={`${longDate(date)}, ${items.length} ${items.length === 1 ? "reminder" : "reminders"}${due ? ", some due" : ""}`}
      className={cn(
        "group relative flex min-h-14 min-w-0 flex-col items-center gap-1 border-b border-r border-line px-1 pb-1.5 pt-1.5 text-left transition-colors duration-150 sm:min-h-24 sm:items-stretch sm:px-1.5 [&:nth-child(7n)]:border-r-0",
        selected ? "bg-accent-soft" : "hover:bg-panel-tint",
      )}
    >
      <span
        className={cn(
          "tabular grid size-7 place-items-center rounded-full text-[13px] font-semibold sm:self-start",
          today ? "bg-primary text-primary-ink" : selected ? "text-accent" : "text-ink",
        )}
      >
        {n}
      </span>
      {items.length > 0 && (
        <>
          {/* Phones: dots */}
          <span className="flex items-center gap-0.5 sm:hidden" aria-hidden>
            {items.slice(0, 3).map((i) => (
              <span
                key={i.key}
                className={cn(
                  "size-1.5 rounded-full",
                  i.status === "due"
                    ? "bg-danger"
                    : i.status === "completed"
                      ? "bg-line-strong"
                      : i.upcoming
                        ? "bg-faint"
                        : "bg-accent",
                )}
              />
            ))}
            {items.length > 3 && <span className="text-[9px] font-bold leading-none text-faint">+</span>}
          </span>
          {/* Tablet and up: the first title and a count */}
          <span className="hidden min-w-0 flex-col gap-0.5 sm:flex" aria-hidden>
            <span
              className={cn(
                "truncate rounded px-1.5 py-0.5 text-[11.5px] font-semibold",
                first!.status === "due"
                  ? "bg-danger-soft text-danger"
                  : first!.status === "completed"
                    ? "bg-panel-tint text-faint line-through"
                    : first!.upcoming
                      ? "bg-panel-tint text-soft"
                      : "bg-accent-soft text-accent",
              )}
            >
              {first!.title}
            </span>
            {items.length > 1 && (
              <span className="tabular px-1.5 text-[11px] font-semibold text-faint">
                +{items.length - 1} more
              </span>
            )}
          </span>
        </>
      )}
      {due && (
        <span className="absolute right-1.5 top-1.5 size-2 rounded-full bg-danger sm:hidden" aria-hidden />
      )}
    </button>
  );
}

function DayAgenda({
  day,
  month,
  items,
  onAdd,
  onEdit,
}: {
  day: string;
  month: string;
  items: ReminderItem[];
  onAdd: () => void;
  onEdit: (id: number) => void;
}) {
  const key = ["reminders", month];
  const patch = (
    id: number,
    fn: (i: ReminderItem) => ReminderItem,
  ): [readonly unknown[], (old: MonthView) => MonthView] => [
    key,
    (old: MonthView) => ({ ...old, items: old.items.map((i) => (i.id === id && !i.upcoming ? fn(i) : i)) }),
  ];

  const complete = useOptimistic({
    mutationFn: (item: ReminderItem) =>
      call(api.reminders[":id"].complete.$post({ param: { id: String(item.id) } })),
    apply: (item) => [
      patch(item.id, (i) => ({
        ...i,
        completed: true,
        due: false,
        snoozed: false,
        status: "completed" as const,
      })),
      ...(item.due && !item.snoozed ? [[COUNTS_KEY, lessDue] as [readonly unknown[], typeof lessDue]] : []),
    ],
    invalidate: [["reminders"]],
    success: (r) =>
      r.ended
        ? "Done. That was the last repeat."
        : r.next
          ? "Done. The next repeat is scheduled."
          : undefined,
  });
  const reopen = useOptimistic({
    mutationFn: (item: ReminderItem) =>
      call(api.reminders[":id"].reopen.$post({ param: { id: String(item.id) } })),
    apply: (item) => [patch(item.id, (i) => ({ ...i, completed: false, status: "scheduled" as const }))],
    invalidate: [["reminders"]],
  });
  const snooze = useOptimistic({
    mutationFn: (v: { item: ReminderItem; until: "hour" | "tomorrow" }) =>
      call(api.reminders[":id"].snooze.$post({ param: { id: String(v.item.id) }, json: { until: v.until } })),
    apply: (v) => [
      patch(v.item.id, (i) => ({ ...i, snoozed: true, status: "snoozed" as const })),
      [COUNTS_KEY, lessDue],
    ],
    invalidate: [["reminders"]],
    success: (_r, v) => (v.until === "hour" ? "Snoozed for an hour." : "Snoozed until tomorrow, 9:00."),
  });
  const remove = useOptimistic({
    mutationFn: (item: ReminderItem) =>
      call(api.reminders[":id"].$delete({ param: { id: String(item.id) } })),
    apply: (item) => [
      [key, (old: MonthView) => ({ ...old, items: old.items.filter((i) => i.id !== item.id) })],
      ...(item.due && !item.snoozed ? [[COUNTS_KEY, lessDue] as [readonly unknown[], typeof lessDue]] : []),
    ],
    invalidate: [["reminders"]],
    success: "Reminder deleted.",
  });

  return (
    <Panel as="aside" className="lg:sticky lg:top-20" aria-label="Reminders on the selected day">
      <div className="flex min-w-0 items-center gap-2 border-b border-line px-4 py-3">
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-bold">
          {formatDay(day, { weekday: "long", year: undefined })}
        </h2>
        <Button variant="ghost" size="sm" onClick={onAdd}>
          <Plus /> Add
        </Button>
      </div>
      <AnimatePresence initial={false} mode="wait">
        <motion.div
          key={day}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.08 } }}
          transition={quick}
        >
          {items.length === 0 ? (
            <EmptyState
              icon={<CalendarClock />}
              title="No reminders for this day"
              action={
                <Button variant="secondary" size="sm" onClick={onAdd}>
                  <Plus /> Add to this day
                </Button>
              }
              className="py-10"
            />
          ) : (
            <AnimatedList className="grid gap-2 p-3">
              {items.map((item) => (
                <ListItem
                  key={item.key}
                  className={cn(
                    "min-w-0 rounded-panel border p-3",
                    item.status === "due"
                      ? "border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-danger-soft"
                      : item.upcoming
                        ? "border-dashed border-line bg-panel"
                        : "border-line bg-panel",
                  )}
                >
                  <AgendaItem
                    item={item}
                    onEdit={() => onEdit(item.id)}
                    onComplete={() => complete.mutate(item)}
                    onReopen={() => reopen.mutate(item)}
                    onSnooze={(until) => snooze.mutate({ item, until })}
                    onDelete={async () => {
                      const ok = await confirmAction({
                        title: item.repeat
                          ? "Delete this reminder and all its future repeats?"
                          : "Delete this reminder?",
                        description: "This cannot be undone.",
                        confirmLabel: "Delete",
                        danger: true,
                      });
                      if (ok) remove.mutate(item);
                    }}
                  />
                </ListItem>
              ))}
            </AnimatedList>
          )}
        </motion.div>
      </AnimatePresence>
    </Panel>
  );
}

function AgendaItem({
  item,
  onEdit,
  onComplete,
  onReopen,
  onSnooze,
  onDelete,
}: {
  item: ReminderItem;
  onEdit: () => void;
  onComplete: () => void;
  onReopen: () => void;
  onSnooze: (until: "hour" | "tomorrow") => void;
  onDelete: () => void;
}) {
  const muted = item.upcoming || item.completed;
  return (
    <div className={cn("grid min-w-0 gap-1.5", item.upcoming && "opacity-75")}>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[12.5px] font-semibold text-soft">
        <span className="tabular inline-flex items-center gap-1">
          <Clock className="size-3.5" aria-hidden />
          <time dateTime={`${item.remindAt}+05:30`}>{item.time} IST</time>
        </span>
        {item.repeat && (
          <Badge className="h-5 text-[11.5px]">
            <Repeat className="size-3" aria-hidden /> {item.repeat}
          </Badge>
        )}
        {item.status === "snoozed" ? (
          <Badge tone="warning" className="h-5 text-[11.5px]">
            <AlarmClock className="size-3" aria-hidden /> Snoozed until {item.snoozedUntil?.slice(11, 16)}
          </Badge>
        ) : item.status === "due" ? (
          <Badge tone="danger" className="h-5 text-[11.5px]">
            <BellRing className="size-3" aria-hidden /> Due
          </Badge>
        ) : item.status === "completed" ? (
          <Badge tone="success" className="h-5 text-[11.5px]">
            <Check className="size-3" aria-hidden /> Done
          </Badge>
        ) : null}
      </div>
      {item.upcoming ? (
        <p className="min-w-0 break-words text-[14.5px] font-bold text-soft">{item.title}</p>
      ) : (
        <button
          type="button"
          onClick={onEdit}
          className={cn(
            "min-w-0 break-words text-left text-[14.5px] font-bold hover:text-link",
            muted && "text-soft line-through decoration-1",
          )}
        >
          {item.title}
        </button>
      )}
      {item.notes && (
        <p className="min-w-0 whitespace-pre-wrap break-words text-[13px] text-soft">{item.notes}</p>
      )}
      {item.upcoming ? (
        <p className="text-[12.5px] text-faint">
          Upcoming repeat. It can be marked done once the earlier one is.
        </p>
      ) : (
        <div className="mt-1 flex flex-wrap gap-1.5 max-sm:[&_button]:h-10">
          {item.completed ? (
            <Button variant="secondary" size="sm" onClick={onReopen}>
              <RotateCcw /> Reopen
            </Button>
          ) : (
            <Button variant={item.status === "due" ? "primary" : "secondary"} size="sm" onClick={onComplete}>
              <Check /> Done
            </Button>
          )}
          {item.due && !item.snoozed && (
            <>
              <Button variant="secondary" size="sm" onClick={() => onSnooze("hour")}>
                <AlarmClock /> Snooze 1 hour
              </Button>
              <Button variant="secondary" size="sm" onClick={() => onSnooze("tomorrow")}>
                <Sunrise /> Tomorrow 9:00
              </Button>
            </>
          )}
          <Button variant="ghost" size="sm" onClick={onEdit}>
            <Pencil /> Edit
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={onDelete}
            className="text-danger hover:bg-danger-soft hover:text-danger"
          >
            <Trash2 /> Delete
          </Button>
        </div>
      )}
    </div>
  );
}
