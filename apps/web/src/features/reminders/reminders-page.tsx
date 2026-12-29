import { longDate, todayIst } from "@crm/shared/time";
import { useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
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
  Users,
  Video,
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
import { copyLink, JoinButton, MeetingDialog, MeetingStatus } from "@/features/meetings/meeting-dialog";
import {
  type MeetingItem,
  type MeetingTarget,
  meetingQuery,
  meetingsQuery,
} from "@/features/meetings/queries";
import { api, call } from "@/lib/api";
import { useMe } from "@/lib/auth";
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

/** `meeting`: the meeting dialog, for a new one ("new") or the one with that id. */
export type RemindersSearch = { day?: string; edit?: "new" | number; meeting?: "new" | number };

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
  // Meetings load beside the reminders; the page does not wait for them.
  const meetings = useQuery(meetingsQuery(month)).data?.items;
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
      () => {
        qc.invalidateQueries({ queryKey: ["reminders", month] });
        qc.invalidateQueries({ queryKey: ["meetings", month] });
      },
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
  const meetingsByDay = useMemo(() => {
    const map = new Map<string, MeetingItem[]>();
    for (const m of meetings ?? []) {
      const list = map.get(m.date) ?? [];
      list.push(m);
      map.set(m.date, list);
    }
    return map;
  }, [meetings]);

  const meetingTarget: MeetingTarget | null =
    search.meeting === "new"
      ? { kind: "new", day }
      : typeof search.meeting === "number"
        ? { kind: "open", id: search.meeting }
        : null;
  // A meeting made or moved in the dialog: the calendar goes to its day once the dialog closes.
  const landOn = useRef<string | null>(null);
  // Opened from a notification, which knows the meeting but not its day: show that day behind it.
  const openId = typeof search.meeting === "number" ? search.meeting : null;
  const opened = useQuery({ ...meetingQuery(openId ?? 0), enabled: openId !== null && !search.day }).data
    ?.meeting;
  useEffect(() => {
    if (opened && openId === opened.id && !search.day) go({ day: opened.date, meeting: opened.id }, true);
  }, [opened, openId, search.day]);

  return (
    <>
      <PageHeader
        title="My reminders"
        subtitle="Your reminders and meetings · India Standard Time"
        actions={
          <>
            <Button variant="secondary" onClick={() => go({ day, meeting: "new" })}>
              <Video /> New meeting
            </Button>
            <Button onClick={() => go({ day, edit: "new" })}>
              <Plus /> New reminder
            </Button>
          </>
        }
      />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,360px)] lg:gap-5 2xl:grid-cols-[minmax(0,1fr)_minmax(0,420px)]">
        <MonthCalendar
          month={month}
          day={day}
          today={data.today}
          byDay={byDay}
          meetingsByDay={meetingsByDay}
          onSelect={(d) => go({ day: d }, monthOf(d) === month)}
        />
        <DayAgenda
          day={day}
          month={month}
          items={byDay.get(day) ?? []}
          meetings={meetingsByDay.get(day) ?? []}
          onAdd={() => go({ day, edit: "new" })}
          onEdit={(id) => go({ day, edit: id })}
          onAddMeeting={() => go({ day, meeting: "new" })}
          onOpenMeeting={(id) => go({ day, meeting: id })}
        />
      </div>
      <MeetingDialog
        target={meetingTarget}
        onSaved={(d) => {
          landOn.current = d;
        }}
        onClose={() => {
          go({ day: landOn.current ?? day }, true);
          landOn.current = null;
        }}
      />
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
  meetingsByDay,
  onSelect,
}: {
  month: string;
  day: string;
  today: string;
  byDay: Map<string, ReminderItem[]>;
  meetingsByDay: Map<string, MeetingItem[]>;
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
                    meetings={meetingsByDay.get(d) ?? []}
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

/** One line in a day's cell: a reminder or a meeting, in time order. */
type Mark = {
  key: string;
  title: string;
  time: string;
  tone: "due" | "done" | "upcoming" | "plain" | "meeting";
};
const DOT: Record<Mark["tone"], string> = {
  due: "bg-danger",
  done: "bg-line-strong",
  upcoming: "bg-faint",
  plain: "bg-accent",
  meeting: "bg-[#2b6cb0] dark:bg-[#8cbcff]",
};
const CHIP: Record<Mark["tone"], string> = {
  due: "bg-danger-soft text-danger",
  done: "bg-panel-tint text-faint line-through",
  upcoming: "bg-panel-tint text-soft",
  plain: "bg-accent-soft text-accent",
  meeting: "bg-[color-mix(in_srgb,#2b6cb0_12%,transparent)] text-[#2b6cb0] dark:text-[#8cbcff]",
};

function DayCell({
  date,
  items,
  meetings,
  selected,
  today,
  onSelect,
}: {
  date: string;
  items: ReminderItem[];
  meetings: MeetingItem[];
  selected: boolean;
  today: boolean;
  onSelect: (day: string) => void;
}) {
  const due = items.some((i) => i.status === "due");
  const marks: Mark[] = [
    ...items.map((i) => ({
      key: `r${i.key}`,
      title: i.title,
      time: i.time,
      tone:
        i.status === "due"
          ? ("due" as const)
          : i.status === "completed"
            ? ("done" as const)
            : i.upcoming
              ? ("upcoming" as const)
              : ("plain" as const),
    })),
    ...meetings.map((m) => ({ key: `m${m.id}`, title: m.title, time: m.time, tone: "meeting" as const })),
  ].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
  const first = marks[0];
  const n = Number(date.slice(8, 10));
  const said = [
    `${items.length} ${items.length === 1 ? "reminder" : "reminders"}`,
    meetings.length ? `${meetings.length} ${meetings.length === 1 ? "meeting" : "meetings"}` : "",
    due ? "some due" : "",
  ].filter(Boolean);
  return (
    <button
      type="button"
      onClick={() => onSelect(date)}
      aria-current={selected ? "date" : undefined}
      aria-label={`${longDate(date)}, ${said.join(", ")}`}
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
      {first && (
        <>
          {/* Phones: dots */}
          <span className="flex items-center gap-0.5 sm:hidden" aria-hidden>
            {marks.slice(0, 3).map((m) => (
              <span key={m.key} className={cn("size-1.5 rounded-full", DOT[m.tone])} />
            ))}
            {marks.length > 3 && <span className="text-[9px] font-bold leading-none text-faint">+</span>}
          </span>
          {/* Tablet and up: the first title and a count */}
          <span className="hidden min-w-0 flex-col gap-0.5 sm:flex" aria-hidden>
            <span
              className={cn(
                "flex min-w-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11.5px] font-semibold",
                CHIP[first.tone],
              )}
            >
              {first.tone === "meeting" && <Video className="size-3 shrink-0" />}
              <span className="truncate">{first.title}</span>
            </span>
            {marks.length > 1 && (
              <span className="tabular px-1.5 text-[11px] font-semibold text-faint">
                +{marks.length - 1} more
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
  meetings,
  onAdd,
  onEdit,
  onAddMeeting,
  onOpenMeeting,
}: {
  day: string;
  month: string;
  items: ReminderItem[];
  meetings: MeetingItem[];
  onAdd: () => void;
  onEdit: (id: number) => void;
  onAddMeeting: () => void;
  onOpenMeeting: (id: number) => void;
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
    <Panel as="aside" className="lg:sticky lg:top-20" aria-label="Reminders and meetings on the selected day">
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
          {items.length === 0 && meetings.length === 0 ? (
            <EmptyState
              icon={<CalendarClock />}
              title="Nothing planned for this day"
              action={
                <span className="flex flex-wrap justify-center gap-2">
                  <Button variant="secondary" size="sm" onClick={onAdd}>
                    <Plus /> Add a reminder
                  </Button>
                  <Button variant="secondary" size="sm" onClick={onAddMeeting}>
                    <Video /> New meeting
                  </Button>
                </span>
              }
              className="py-10"
            />
          ) : (
            <AnimatedList className="grid gap-2 p-3">
              {meetings.map((m) => (
                <ListItem
                  key={`meeting-${m.id}`}
                  className={cn(
                    "min-w-0 rounded-panel border p-3",
                    m.status === "live"
                      ? "border-[color-mix(in_srgb,var(--success)_40%,transparent)] bg-success-soft"
                      : "border-line bg-panel",
                  )}
                >
                  <MeetingCard meeting={m} onOpen={() => onOpenMeeting(m.id)} />
                </ListItem>
              ))}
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

function MeetingCard({ meeting, onOpen }: { meeting: MeetingItem; onOpen: () => void }) {
  const me = useMe();
  const others = meeting.people.filter((p) => p.id !== me.id);
  return (
    <div className={cn("grid min-w-0 gap-1.5", meeting.status === "ended" && "opacity-75")}>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[12.5px] font-semibold text-soft">
        <span className="tabular inline-flex items-center gap-1">
          <Video className="size-3.5" aria-hidden />
          <time dateTime={`${meeting.startsAt}+05:30`}>
            {meeting.time} to {meeting.endTime} IST
          </time>
        </span>
        {meeting.status !== "upcoming" && <MeetingStatus status={meeting.status} />}
      </div>
      <button
        type="button"
        onClick={onOpen}
        className="min-w-0 break-words text-left text-[14.5px] font-bold hover:text-link"
      >
        {meeting.title}
      </button>
      <p className="flex min-w-0 items-start gap-1.5 text-[13px] text-soft">
        <Users className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 break-words">
          {others.length
            ? `With ${others
                .slice(0, 4)
                .map((p) => p.name)
                .join(", ")}${others.length > 4 ? ` and ${others.length - 4} more` : ""}`
            : "Only you so far"}
          {!meeting.mine && meeting.by ? ` · set up by ${meeting.by.name}` : ""}
        </span>
      </p>
      <div className="mt-1 flex flex-wrap gap-1.5 max-sm:[&_a]:h-10 max-sm:[&_button]:h-10">
        <JoinButton meeting={meeting} size="sm" />
        <Button variant="ghost" size="sm" onClick={() => copyLink(meeting.meetUrl)}>
          Copy link
        </Button>
        <Button variant="ghost" size="sm" onClick={onOpen}>
          {meeting.mine ? "Details and changes" : "Details"}
        </Button>
      </div>
    </div>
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
