import {
  addMonths,
  dueLabel,
  RENEWAL_BUCKETS,
  RENEWAL_TYPES,
  type RenewalBucket,
  renewalBucket,
  renewalCycleLabel,
  renewalTypeLabel,
} from "@crm/shared/renewals";
import { daysInMonth, todayIst } from "@crm/shared/time";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { BellRing, CalendarClock, ChevronLeft, ChevronRight, Plus, Search, Upload } from "lucide-react";
import { useMemo, useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Avatar, Badge, EmptyState, Panel } from "@/components/ui/display";
import { Field, Input, Select } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { api, call } from "@/lib/api";
import { isManager, useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import { cn, formatDay, formatMoney } from "@/lib/utils";
import { ImportDialog } from "./extras";
import {
  type CalendarItem,
  calendarQuery,
  cycleStatusLabel,
  cycleTone,
  type Renewal,
  renewalOptionsQuery,
  renewalsQuery,
  TYPE_TONES,
} from "./queries";
import { RenewalFormDialog } from "./renewal-form";

export type RenewalSearch = {
  view?: "list" | "calendar";
  month?: string;
  type?: string;
  owner?: number;
  status?: string;
  q?: string;
};

/** Whole rupees, for the headline figures. */
const rupees = (n: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(n);

const BUCKET_TONES: Record<RenewalBucket, string> = {
  overdue: "text-danger",
  week: "text-warning",
  month: "text-ink",
  quarter: "text-soft",
  later: "text-soft",
};

export function RenewalsPage({ search }: { search: RenewalSearch }) {
  const me = useMe();
  const navigate = useNavigate();
  const view = search.view ?? "list";
  const [adding, setAdding] = useState(false);
  const [leadTimes, setLeadTimes] = useState(false);
  const [importing, setImporting] = useState(false);
  const { data: options } = useQuery(renewalOptionsQuery);
  // Filters, the view and the month all live in the address bar.
  const set = (patch: Partial<RenewalSearch>) =>
    navigate({ to: "/renewals", search: { ...search, ...patch } as never, replace: true });

  return (
    <>
      <PageHeader
        title="Renewals"
        subtitle="Domains, hosting, email and AMCs your clients pay for, and when each falls due."
        actions={
          <>
            {isManager(me) && (
              <Button variant="secondary" onClick={() => setLeadTimes(true)}>
                <BellRing /> Reminder times
              </Button>
            )}
            <Button variant="secondary" onClick={() => setImporting(true)}>
              <Upload /> Import
            </Button>
            <Button onClick={() => setAdding(true)}>
              <Plus /> Add renewal
            </Button>
          </>
        }
      />
      <div className="grid gap-4">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Segmented
            label="Renewals view"
            value={view}
            onChange={(v) => set({ view: v })}
            options={[
              { value: "list", label: "List" },
              { value: "calendar", label: "Calendar" },
            ]}
          />
          <div className="relative min-w-[12rem] flex-1 sm:max-w-xs">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint"
              aria-hidden
            />
            <Input
              type="search"
              defaultValue={search.q ?? ""}
              onChange={(e) => set({ q: e.target.value || undefined })}
              placeholder="Find a service, client or vendor"
              aria-label="Find a service, client or vendor"
              className="pl-9"
              disabled={view === "calendar"}
            />
          </div>
          <Select
            aria-label="Type"
            className="w-auto min-w-[8.5rem]"
            value={search.type ?? ""}
            onChange={(e) => set({ type: e.target.value || undefined })}
            placeholder="All types"
            options={RENEWAL_TYPES.map((t) => ({ value: t.key, label: t.label }))}
          />
          <Select
            aria-label="Owner"
            className="w-auto min-w-[8.5rem]"
            value={search.owner ?? ""}
            onChange={(e) => set({ owner: e.target.value ? Number(e.target.value) : undefined })}
            placeholder="All owners"
            options={(options?.users ?? []).map((u) => ({ value: u.id, label: u.name }))}
          />
          {view === "list" && (
            <Select
              aria-label="Status"
              className="w-auto min-w-[7.5rem]"
              value={search.status ?? "active"}
              onChange={(e) => set({ status: e.target.value === "active" ? undefined : e.target.value })}
              options={[
                { value: "active", label: "Active" },
                { value: "paused", label: "Paused" },
                { value: "cancelled", label: "Cancelled" },
              ]}
            />
          )}
        </div>
        {view === "list" ? (
          <RenewalList search={search} />
        ) : (
          <RenewalCalendar search={search} onMonth={(month) => set({ month })} />
        )}
      </div>
      {adding && (
        <RenewalFormDialog
          onClose={() => setAdding(false)}
          onSaved={(r) => navigate({ to: "/renewals/$id", params: { id: String(r.id) } })}
        />
      )}
      {leadTimes && <LeadTimesDialog onClose={() => setLeadTimes(false)} />}
      {importing && <ImportDialog onClose={() => setImporting(false)} />}
    </>
  );
}

function RenewalList({ search }: { search: RenewalSearch }) {
  const { data } = useSuspenseQuery(
    renewalsQuery({ type: search.type, ownerId: search.owner, status: search.status, q: search.q }),
  );
  const active = (search.status ?? "active") === "active";
  const groups = useMemo(() => {
    const map = new Map<RenewalBucket, Renewal[]>();
    for (const r of data.items) {
      const key = renewalBucket(r.nextDue, data.today);
      map.set(key, [...(map.get(key) ?? []), r]);
    }
    return RENEWAL_BUCKETS.map((b) => ({ ...b, items: map.get(b.key) ?? [] })).filter((g) => g.items.length);
  }, [data]);
  const sum = (items: Renewal[]) => items.reduce((n, r) => n + (r.cycle?.amount ?? r.clientPrice), 0);
  const overdue = data.items.filter((r) => renewalBucket(r.nextDue, data.today) === "overdue");
  const soon = data.items.filter((r) => ["week", "month"].includes(renewalBucket(r.nextDue, data.today)));

  if (!data.items.length)
    return (
      <Panel>
        <EmptyState
          icon={<CalendarClock />}
          title={active ? "No renewals yet" : "Nothing here"}
          className="py-12"
        >
          {active &&
            "Add each domain, hosting plan, mailbox plan and AMC a client pays for, with its next renewal date."}
        </EmptyState>
      </Panel>
    );

  return (
    <>
      {active && (
        <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3 sm:gap-4 lg:grid-cols-[repeat(4,minmax(0,1fr))]">
          <Stat
            label="Overdue"
            value={overdue.length}
            hint={formatMoney(sum(overdue))}
            danger={overdue.length > 0}
          />
          <Stat label="Due in 30 days" value={soon.length} hint={formatMoney(sum(soon))} />
          <Stat label="Active services" value={data.items.length} />
          <Stat
            label="To collect, 30 days"
            value={rupees(sum([...overdue, ...soon]))}
            hint="Overdue and upcoming"
          />
        </div>
      )}
      {groups.map((g) => (
        <Panel key={g.key} className="overflow-hidden">
          <div className="flex min-w-0 items-baseline gap-3 border-b border-line px-4 py-2.5">
            <h2 className={cn("text-[14px] font-bold", active && BUCKET_TONES[g.key])}>
              {active ? g.label : "Services"}
            </h2>
            <span className="tabular text-[12.5px] text-faint">
              {g.items.length} · {formatMoney(sum(g.items))}
            </span>
          </div>
          <ul className="divide-y divide-line">
            {g.items.map((r) => (
              <li key={r.id}>
                <RenewalRow renewal={r} today={data.today} />
              </li>
            ))}
          </ul>
        </Panel>
      ))}
    </>
  );
}

function Stat({
  label,
  value,
  hint,
  danger,
}: {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  danger?: boolean;
}) {
  return (
    <Panel className="min-w-0 p-4">
      <p className="text-[12.5px] font-semibold text-soft">{label}</p>
      <p className={cn("tabular mt-1 truncate text-[22px] font-bold leading-tight", danger && "text-danger")}>
        {value}
      </p>
      {hint && <p className="tabular mt-0.5 truncate text-[12.5px] text-faint">{hint}</p>}
    </Panel>
  );
}

/** One service: stacks into two lines on a phone. */
export function RenewalRow({
  renewal: r,
  today,
  hideClient,
}: {
  renewal: Renewal;
  today: string;
  hideClient?: boolean;
}) {
  const bucket = renewalBucket(r.nextDue, today);
  return (
    <Link
      to="/renewals/$id"
      params={{ id: String(r.id) }}
      className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3 transition-colors hover:bg-panel-tint"
    >
      <span className="min-w-0 flex-1 basis-56">
        <span className="flex min-w-0 items-center gap-2">
          <Badge tone={TYPE_TONES[r.type]}>{renewalTypeLabel(r.type)}</Badge>
          <span className="min-w-0 truncate font-semibold">{r.name}</span>
        </span>
        <span className="mt-0.5 block truncate text-[12.5px] text-soft">
          {[hideClient ? null : (r.companyName ?? "No client"), r.vendor, renewalCycleLabel(r.cycleMonths)]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </span>
      {r.cycle && r.status === "active" ? (
        <Badge tone={cycleTone(r.cycle.status)}>{cycleStatusLabel(r.cycle.status)}</Badge>
      ) : (
        <Badge tone={r.status === "cancelled" ? "danger" : "neutral"}>
          {r.status === "paused" ? "Paused" : "Cancelled"}
        </Badge>
      )}
      <span className="w-32 shrink-0 text-right">
        <span className="tabular block text-[13.5px] font-semibold">
          {formatMoney(r.cycle?.amount ?? r.clientPrice)}
        </span>
        <span
          className={cn("block text-[12px]", r.status === "active" ? BUCKET_TONES[bucket] : "text-faint")}
        >
          {r.status === "active" ? dueLabel(r.nextDue, today) : formatDay(r.nextDue)}
        </span>
      </span>
      <Avatar name={r.ownerName} id={r.ownerId} size="sm" />
    </Link>
  );
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function RenewalCalendar({ search, onMonth }: { search: RenewalSearch; onMonth: (month: string) => void }) {
  const today = todayIst().slice(0, 7);
  const month = search.month ?? today;
  const { data } = useSuspenseQuery(calendarQuery(month));
  const items = data.items.filter(
    (i) => (!search.type || i.type === search.type) && (!search.owner || i.ownerId === search.owner),
  );
  const [year, mon] = month.split("-").map(Number) as [number, number];
  const days = daysInMonth(year, mon);
  // Monday-first offset of the 1st.
  const offset = (new Date(Date.UTC(year, mon - 1, 1)).getUTCDay() + 6) % 7;
  const byDay = new Map<string, CalendarItem[]>();
  for (const i of items) byDay.set(i.date, [...(byDay.get(i.date) ?? []), i]);
  const title = formatDay(`${month}-01`, { day: undefined, weekday: undefined, month: "long" });
  const total = items.reduce((n, i) => n + i.clientPrice, 0);

  return (
    <Panel className="overflow-hidden">
      <div className="flex min-w-0 flex-wrap items-center gap-2 border-b border-line px-3 py-2.5">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Previous month"
          onClick={() => onMonth(addMonths(`${month}-01`, -1).slice(0, 7))}
        >
          <ChevronLeft />
        </Button>
        <h2 className="min-w-[9rem] text-center text-[15px] font-bold">{title}</h2>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Next month"
          onClick={() => onMonth(addMonths(`${month}-01`, 1).slice(0, 7))}
        >
          <ChevronRight />
        </Button>
        {month !== today && (
          <Button variant="secondary" size="sm" onClick={() => onMonth(today)}>
            This month
          </Button>
        )}
        <span className="tabular ml-auto text-[13px] text-soft">
          {items.length} due · {formatMoney(total)}
        </span>
      </div>

      {/* Phones: a plain list by date. */}
      <ul className="divide-y divide-line sm:hidden">
        {items.length === 0 && (
          <li className="px-4 py-8 text-center text-[13.5px] text-soft">Nothing falls due this month.</li>
        )}
        {items.map((i) => (
          <li key={`${i.id}-${i.date}`}>
            <Link
              to="/renewals/$id"
              params={{ id: String(i.id) }}
              className="flex min-w-0 items-center gap-3 px-4 py-2.5"
            >
              <span className="tabular w-12 shrink-0 text-[13px] font-bold">
                {formatDay(i.date, { year: undefined, weekday: undefined })}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] font-semibold">{i.name}</span>
                <span className="block truncate text-[12.5px] text-soft">{i.companyName}</span>
              </span>
              <Badge tone={TYPE_TONES[i.type]}>{renewalTypeLabel(i.type)}</Badge>
            </Link>
          </li>
        ))}
      </ul>

      {/* Tablet and up: a month grid. */}
      <div className="hidden sm:block">
        <div className="grid grid-cols-[repeat(7,minmax(0,1fr))] border-b border-line bg-panel-tint">
          {WEEKDAYS.map((d) => (
            <div key={d} className="px-2 py-1.5 text-[11.5px] font-bold uppercase tracking-wide text-faint">
              {d}
            </div>
          ))}
        </div>
        <div className="grid grid-cols-[repeat(7,minmax(0,1fr))] gap-px bg-line">
          {Array.from({ length: offset }, (_, i) => (
            <div key={`b${i}`} className="min-h-24 bg-panel" />
          ))}
          {Array.from({ length: days }, (_, i) => {
            const date = `${month}-${String(i + 1).padStart(2, "0")}`;
            const list = byDay.get(date) ?? [];
            const isToday = date === data.today;
            return (
              <div key={date} className="min-h-24 min-w-0 bg-panel p-1.5 xl:min-h-28">
                <div
                  className={cn(
                    "tabular mb-1 inline-grid size-6 place-items-center rounded-full text-[12px] font-semibold",
                    isToday ? "bg-primary text-primary-ink" : "text-soft",
                  )}
                >
                  {i + 1}
                </div>
                <ul className="grid gap-1">
                  {list.map((item) => (
                    <li key={item.id}>
                      <Link
                        to="/renewals/$id"
                        params={{ id: String(item.id) }}
                        title={`${renewalTypeLabel(item.type)} · ${item.name} · ${item.companyName ?? ""} · ${formatMoney(item.clientPrice)}`}
                        className={cn(
                          "block truncate rounded-md border border-line px-1.5 py-0.5 text-[12px] font-medium transition-colors hover:border-line-strong",
                          item.current && date < data.today
                            ? "bg-danger-soft text-danger"
                            : "bg-panel-tint text-ink",
                          !item.current && "opacity-70",
                        )}
                      >
                        {item.name}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      </div>
    </Panel>
  );
}

/** Managers set how many days ahead each type reminds its owner. */
function LeadTimesDialog({ onClose }: { onClose: () => void }) {
  const { data } = useQuery(renewalOptionsQuery);
  const [type, setType] = useState<string>("domain");
  const [text, setText] = useState<string | null>(null);
  const current = (data?.leadDays[type] ?? []).join(", ");
  const value = text ?? current;
  const save = useOptimistic({
    mutationFn: () => {
      const days = value
        .split(/[,\s]+/)
        .filter(Boolean)
        .map(Number)
        .filter((n) => Number.isInteger(n) && n >= 0);
      return call(api.renewals["lead-times"].$put({ json: { type, days } }));
    },
    invalidate: [[...renewalOptionsQuery.queryKey]],
    success: (r) => r.message,
    onSuccess: () => setText(null),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Reminder times"
        description="How many days before the due date the owner is reminded. Managers are also told in the last week if the client has not been contacted, and when a renewal goes overdue."
      >
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(undefined);
          }}
        >
          <Field label="Type">
            {(p) => (
              <Select
                {...p}
                value={type}
                onChange={(e) => {
                  setType(e.target.value);
                  setText(null);
                }}
                options={RENEWAL_TYPES.map((t) => ({ value: t.key, label: t.label }))}
              />
            )}
          </Field>
          <Field label="Days before the due date" hint="Separate with commas, for example 60, 30, 15, 7, 1.">
            {(p) => (
              <Input {...p} value={value} onChange={(e) => setText(e.target.value)} inputMode="numeric" />
            )}
          </Field>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Close
            </Button>
            <Button type="submit" loading={save.isPending} disabled={text === null || !value.trim()}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
