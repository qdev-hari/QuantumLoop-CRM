import {
  CODE_LEGEND,
  DAY_STATUS,
  type DayStatus,
  dayCode,
  hoursLabel,
  LEAVE_LABELS,
  WEEKDAY_NAMES,
} from "@crm/shared/attendance";
import { todayIst } from "@crm/shared/time";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { CalendarOff, Check, CheckCheck, Download, Pencil, Plus, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Avatar, EmptyState, Panel, PanelHeader, Skeleton } from "@/components/ui/display";
import { Checkbox, Field, Input } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { api, call } from "@/lib/api";
import { can, useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import { cn, formatDay } from "@/lib/utils";
import { AttendanceCalendar, CELL, MonthNav, StatusBadge, Totals } from "./bits";
import { DayEvidence, PunchReviews } from "./evidence";
import { LastLocations } from "./last-locations";
import {
  approvalsQuery,
  clock,
  holidaysQuery,
  type MonthData,
  monthQuery,
  registerQuery,
  settingsQuery,
  teamQuery,
} from "./queries";
import { RequestsQueue } from "./requests";

export type TeamTab = "today" | "locations" | "approvals" | "register" | "holidays" | "settings";
const KEYS = [["attendance"]];

export function TeamAttendancePage({ tab: asked }: { tab: TeamTab }) {
  const navigate = useNavigate();
  const me = useMe();
  const decides = can(me, "attendance.approve");
  const manager = me.role === "manager";
  const allowed = (t: TeamTab) =>
    t === "approvals" ? decides : t === "holidays" || t === "settings" ? manager : true;
  const tab = allowed(asked) ? asked : "today";
  const { data: approvals } = useQuery({ ...approvalsQuery, enabled: decides });
  const pending =
    (approvals?.items.length ?? 0) + (approvals?.requests.length ?? 0) + (approvals?.punches.length ?? 0);
  return (
    <div className="grid gap-4">
      <PageHeader
        title="Team attendance"
        subtitle="Who is in, work-from-home approvals, the monthly register and holidays"
        back={
          <Link to="/attendance" className="text-[13px] text-link hover:underline">
            ← My attendance
          </Link>
        }
      />
      <Segmented
        label="Team attendance views"
        value={tab}
        onChange={(t) => navigate({ to: "/attendance/team", search: { tab: t }, replace: true })}
        options={(
          [
            { value: "today", label: "Today" },
            { value: "locations", label: "Locations" },
            { value: "approvals", label: "Approvals", count: pending || undefined },
            { value: "register", label: "Register" },
            { value: "holidays", label: "Holidays" },
            { value: "settings", label: "Working days" },
          ] as const
        ).filter((o) => allowed(o.value))}
      />
      {tab === "today" && <TodayTab />}
      {tab === "locations" && <LastLocations />}
      {tab === "approvals" && (
        <>
          <ApprovalsTab />
          <RequestsQueue />
          <PunchReviews />
        </>
      )}
      {tab === "register" && <RegisterTab />}
      {tab === "holidays" && <HolidaysTab />}
      {tab === "settings" && (
        <>
          <SettingsTab />
          <EvidenceSettings />
        </>
      )}
    </div>
  );
}

// ---------- today ----------

const TODAY_GROUPS: Array<{ title: string; statuses: DayStatus[] }> = [
  { title: "In the office", statuses: ["present"] },
  { title: "Working from home", statuses: ["wfh_pending", "wfh_approved"] },
  { title: "On leave", statuses: ["on_leave", "leave"] },
  { title: "Not in yet", statuses: ["not_in"] },
  { title: "Off today", statuses: ["holiday", "holiday_worked", "weekly_off", "none", "upcoming", "absent"] },
];

function TodayTab() {
  const { data } = useQuery(teamQuery);
  if (!data) return <Skeleton className="h-64" />;
  return (
    <div className="grid gap-4 lg:grid-cols-[repeat(2,minmax(0,1fr))]">
      {TODAY_GROUPS.map((g) => {
        const people = data.people.filter((p) => g.statuses.includes(p.status));
        if (!people.length && g.title === "Off today") return null;
        return (
          <Panel key={g.title}>
            <PanelHeader title={`${g.title} · ${people.length}`} />
            {people.length ? (
              <ul>
                {people.map((p) => (
                  <li
                    key={p.id}
                    className="flex min-h-12 items-center gap-3 border-b border-line px-4 py-2 last:border-b-0"
                  >
                    <Avatar name={p.name} className="size-8" />
                    <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">{p.name}</span>
                    {p.record && (
                      <span className="text-[12.5px] tabular-nums text-soft">
                        {clock(p.record.punchInAt)}
                        {p.record.punchOutAt ? `–${clock(p.record.punchOutAt)}` : ""}
                      </span>
                    )}
                    <StatusBadge status={p.status} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-4 py-3 text-[13.5px] text-soft">Nobody.</p>
            )}
          </Panel>
        );
      })}
    </div>
  );
}

// ---------- approvals ----------

function ApprovalsTab() {
  const { data } = useQuery(approvalsQuery);
  const [chosen, setChosen] = useState<Set<number>>(new Set());
  const [note, setNote] = useState("");
  const items = data?.items ?? [];
  useEffect(() => {
    // Forget choices that are no longer pending.
    setChosen((old) => new Set([...old].filter((id) => items.some((i) => i.id === id))));
  }, [items]);
  const decide = useOptimistic({
    mutationFn: (v: { ids: number[]; decision: "approved" | "rejected" }) =>
      call(api.attendance.approvals.$post({ json: { ...v, note } })),
    invalidate: KEYS,
    success: (r) => r.message,
    onSuccess: () => {
      setChosen(new Set());
      setNote("");
    },
  });
  const reject = async (ids: number[]) => {
    const ok = await confirmAction({
      title: ids.length === 1 ? "Reject this WFH day?" : `Reject ${ids.length} WFH days?`,
      description: "A rejected day counts as leave. The person is told.",
      confirmLabel: "Reject",
      danger: true,
    });
    if (ok) decide.mutate({ ids, decision: "rejected" });
  };

  if (!data) return <Skeleton className="h-48" />;
  if (!items.length)
    return (
      <Panel>
        <EmptyState icon={<CheckCheck />} title="No work-from-home days waiting">
          They appear here when someone punches in from home.
        </EmptyState>
      </Panel>
    );
  const all = chosen.size === items.length;
  return (
    <Panel>
      <PanelHeader
        title={`Waiting for a decision · ${items.length}`}
        description="Approved days count as present. Rejected days count as leave."
      />
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
        <Checkbox
          checked={all}
          onChange={(e) => setChosen(e.target.checked ? new Set(items.map((i) => i.id)) : new Set())}
          aria-label="Choose all"
        />
        <span className="text-[13px] text-soft">{chosen.size ? `${chosen.size} chosen` : "Choose all"}</span>
        <Input
          className="ml-auto h-8 w-full sm:w-64"
          placeholder="Note for the person (optional)"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={500}
        />
        <Button
          size="sm"
          disabled={!chosen.size}
          loading={decide.isPending}
          onClick={() => decide.mutate({ ids: [...chosen], decision: "approved" })}
        >
          <Check aria-hidden /> Approve
        </Button>
        <Button size="sm" variant="danger" disabled={!chosen.size} onClick={() => reject([...chosen])}>
          <X aria-hidden /> Reject
        </Button>
      </div>
      <ul>
        {items.map((i) => (
          <li
            key={i.id}
            className="flex min-h-14 flex-wrap items-center gap-3 border-b border-line px-4 py-2 last:border-b-0"
          >
            <Checkbox
              checked={chosen.has(i.id)}
              onChange={(e) =>
                setChosen((old) => {
                  const next = new Set(old);
                  if (e.target.checked) next.add(i.id);
                  else next.delete(i.id);
                  return next;
                })
              }
              aria-label={`Choose ${i.name} on ${i.day}`}
            />
            <Avatar name={i.name} className="size-8" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14px] font-semibold">{i.name}</span>
              <span className="block text-[12.5px] text-soft">
                {formatDay(i.day, { weekday: "short", day: "numeric", month: "short" })} ·{" "}
                {clock(i.punchInAt)}
                {i.punchOutAt
                  ? `–${clock(i.punchOutAt)} · ${hoursLabel(i.minutes)}`
                  : i.missedPunchOut
                    ? " · no punch-out"
                    : " · still working"}
              </span>
            </span>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => decide.mutate({ ids: [i.id], decision: "approved" })}
            >
              Approve
            </Button>
            <Button size="sm" variant="ghost" onClick={() => reject([i.id])}>
              Reject
            </Button>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

// ---------- register ----------

function RegisterTab() {
  const thisMonth = todayIst().slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  const [person, setPerson] = useState<{ id: number; name: string } | null>(null);
  const me = useMe();
  const { data } = useQuery(registerQuery(month));
  return (
    <>
      <Panel className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2.5 sm:px-4">
          <div className="min-w-0 flex-1">
            <MonthNav month={month} onChange={setMonth} thisMonth={thisMonth} />
          </div>
          {can(me, "reports.export") && (
            <Button asChild size="sm" variant="secondary">
              <a href={`/api/attendance/register.xlsx?month=${month}`} download>
                <Download aria-hidden /> Download Excel
              </a>
            </Button>
          )}
        </div>
        {!data ? (
          <Skeleton className="m-4 h-64" />
        ) : !data.people.length ? (
          <EmptyState title="Nobody on the register this month" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[12.5px]">
              <thead>
                <tr className="bg-panel-tint">
                  <th className="sticky left-0 z-10 min-w-40 bg-panel-tint px-3 py-2 text-left font-bold">
                    Person
                  </th>
                  {data.dates.map((d) => (
                    <th
                      key={d}
                      className={cn(
                        "min-w-8 px-0.5 py-2 text-center font-semibold text-faint",
                        d === data.today && "text-primary",
                      )}
                      title={data.holidays[d] ?? undefined}
                    >
                      {Number(d.slice(8))}
                    </th>
                  ))}
                  {["P", "W", "L", "A", "Hours"].map((h) => (
                    <th key={h} className="px-2 py-2 text-right font-bold">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.people.map((p) => (
                  <tr key={p.id} className="border-t border-line">
                    <td className="sticky left-0 z-10 bg-panel px-3 py-1.5">
                      <button
                        type="button"
                        className="truncate text-left font-semibold text-link hover:underline"
                        onClick={() => setPerson({ id: p.id, name: p.name })}
                      >
                        {p.name}
                      </button>
                    </td>
                    {p.days.map((d, i) => (
                      <td key={data.dates[i]} className="px-0.5 py-1 text-center">
                        {dayCode(d.status, d.leaveType) && (
                          <span
                            className={cn(
                              "inline-grid h-6 min-w-6 place-items-center rounded px-0.5 font-bold",
                              CELL[d.status],
                              d.missedPunchOut && "ring-1 ring-warning",
                            )}
                            title={`${d.leaveType ? LEAVE_LABELS[d.leaveType] : DAY_STATUS[d.status].label}${d.missedPunchOut ? " · missed punch-out" : ""}`}
                          >
                            {dayCode(d.status, d.leaveType)}
                          </span>
                        )}
                      </td>
                    ))}
                    <td className="px-2 text-right tabular-nums">
                      {p.totals.present + p.totals.holidayWorked}
                    </td>
                    <td className="px-2 text-right tabular-nums">{p.totals.wfh}</td>
                    <td className="px-2 text-right tabular-nums">{p.totals.leave}</td>
                    <td className="px-2 text-right tabular-nums">{p.totals.absent}</td>
                    <td className="px-2 text-right tabular-nums">{hoursLabel(p.totals.minutes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="px-4 py-2.5 text-[12px] text-soft">
              {CODE_LEGEND}. An outlined cell is a missed punch-out. Click a name to see their days.
            </p>
          </div>
        )}
      </Panel>
      {person && <PersonDialog person={person} initialMonth={month} onClose={() => setPerson(null)} />}
    </>
  );
}

function PersonDialog({
  person,
  initialMonth,
  onClose,
}: {
  person: { id: number; name: string };
  initialMonth: string;
  onClose: () => void;
}) {
  const thisMonth = todayIst().slice(0, 7);
  const [month, setMonth] = useState(initialMonth);
  const [picked, setPicked] = useState<string | null>(null);
  const { data } = useQuery(monthQuery(month, person.id));
  const day = data?.days.find((d) => d.date === picked) ?? null;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={person.name} description="Click a day to see it." size="lg">
        <div className="mb-2">
          <MonthNav
            month={month}
            onChange={(m) => {
              setMonth(m);
              setPicked(null);
            }}
            thisMonth={thisMonth}
          />
        </div>
        {data ? (
          <div className="overflow-hidden rounded-lg border border-line">
            <AttendanceCalendar data={data} onPick={setPicked} picked={picked} />
          </div>
        ) : (
          <Skeleton className="h-72" />
        )}
        {data && <Totals totals={data.totals} className="mt-3" />}
        {day && <DayDetail key={day.date} userId={person.id} day={day} />}
      </DialogContent>
    </Dialog>
  );
}

function DayDetail({ userId, day }: { userId: number; day: MonthData["days"][number] }) {
  const decides = can(useMe(), "attendance.approve");
  const [reason, setReason] = useState("");
  const r = day.record;
  const [punchIn, setPunchIn] = useState(r ? clock(r.punchInAt) : "");
  const [punchOut, setPunchOut] = useState(r?.punchOutAt ? clock(r.punchOutAt) : "");
  useEffect(() => {
    setPunchIn(r ? clock(r.punchInAt) : "");
    setPunchOut(r?.punchOutAt ? clock(r.punchOutAt) : "");
  }, [r]);
  const save = useOptimistic({
    mutationFn: () =>
      call(
        api.attendance.days[":id"].$patch({
          param: { id: String(r!.id) },
          json: { punchIn, punchOut: punchOut || null, reason },
        }),
      ),
    invalidate: KEYS,
    success: (x) => x.message,
    onSuccess: () => setReason(""),
  });
  return (
    <Panel className="mt-3 p-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className="text-[14px] font-bold">
          {formatDay(day.date, { weekday: "long", day: "numeric", month: "long" })}
        </span>
        <StatusBadge status={day.status} />
        {day.holiday && <span className="text-[13px] text-soft">{day.holiday}</span>}
      </div>
      {r ? (
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Punch in">
            {(p) => (
              <Input
                {...p}
                type="time"
                disabled={!decides}
                value={punchIn}
                onChange={(e) => setPunchIn(e.target.value)}
              />
            )}
          </Field>
          <Field label="Punch out">
            {(p) => (
              <Input
                {...p}
                type="time"
                disabled={!decides}
                value={punchOut}
                onChange={(e) => setPunchOut(e.target.value)}
              />
            )}
          </Field>
          {decides && (
            <>
              <Field label="Reason" className="min-w-48 flex-1" required>
                {(p) => (
                  <Input
                    {...p}
                    value={reason}
                    maxLength={500}
                    placeholder="For example: forgot to punch out"
                    onChange={(e) => setReason(e.target.value)}
                  />
                )}
              </Field>
              <Button
                loading={save.isPending}
                disabled={!reason.trim()}
                onClick={() => save.mutate(undefined)}
              >
                <Pencil aria-hidden /> Save times
              </Button>
            </>
          )}
          <p className="basis-full text-[12.5px] text-soft">
            {r.mode === "wfh" ? "Work from home" : "Office"}
            {r.missedPunchOut ? " · missed punch-out" : ""}
            {r.corrected ? " · times corrected by a manager" : ""}
            {r.decisionNote ? ` · note: “${r.decisionNote}”` : ""}
          </p>
        </div>
      ) : (
        <p className="text-[13.5px] text-soft">No punch-in on this day.</p>
      )}
      {r && <DayEvidence userId={userId} day={day.date} />}
    </Panel>
  );
}

// ---------- holidays ----------

type Holiday = { id: number; day: string; name: string };

function HolidaysTab() {
  const [year, setYear] = useState(Number(todayIst().slice(0, 4)));
  const { data } = useQuery(holidaysQuery(year));
  const [editing, setEditing] = useState<Holiday | "new" | null>(null);
  const remove = useOptimistic({
    mutationFn: (h: Holiday) => call(api.attendance.holidays[":id"].$delete({ param: { id: String(h.id) } })),
    invalidate: KEYS,
    success: (r) => r.message,
  });
  return (
    <Panel>
      <PanelHeader
        title={`Holidays ${year}`}
        description="Adding a past date is fine: that day becomes a holiday for everyone, and WFH on it no longer needs approval."
        actions={
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="sm" onClick={() => setYear(year - 1)}>
              {year - 1}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setYear(year + 1)}>
              {year + 1}
            </Button>
            <Button size="sm" onClick={() => setEditing("new")}>
              <Plus aria-hidden /> Add holiday
            </Button>
          </div>
        }
      />
      {!data ? (
        <Skeleton className="m-4 h-32" />
      ) : !data.holidays.length ? (
        <EmptyState icon={<CalendarOff />} title={`No holidays in ${year} yet`} />
      ) : (
        <ul>
          {data.holidays.map((h) => (
            <li
              key={h.id}
              className="flex min-h-12 items-center gap-3 border-b border-line px-4 py-2 last:border-b-0"
            >
              <span className="w-36 shrink-0 text-[13px] tabular-nums text-soft">
                {formatDay(h.day, { weekday: "short", day: "numeric", month: "short" })}
              </span>
              <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">{h.name}</span>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`Edit ${h.name}`}
                onClick={() => setEditing(h)}
              >
                <Pencil />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`Remove ${h.name}`}
                onClick={async () => {
                  const ok = await confirmAction({
                    title: `Remove ${h.name}?`,
                    description: "That day goes back to a normal day for everyone.",
                    confirmLabel: "Remove",
                    danger: true,
                  });
                  if (ok) remove.mutate(h);
                }}
              >
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <HolidayDialog holiday={editing === "new" ? null : editing} onClose={() => setEditing(null)} />
      )}
    </Panel>
  );
}

function HolidayDialog({ holiday, onClose }: { holiday: Holiday | null; onClose: () => void }) {
  const [day, setDay] = useState(holiday?.day ?? todayIst());
  const [name, setName] = useState(holiday?.name ?? "");
  const save = useOptimistic({
    mutationFn: () =>
      holiday
        ? call(
            api.attendance.holidays[":id"].$patch({ param: { id: String(holiday.id) }, json: { day, name } }),
          )
        : call(api.attendance.holidays.$post({ json: { day, name } })),
    invalidate: KEYS,
    success: (r) => r.message,
    onSuccess: onClose,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={holiday ? "Edit holiday" : "Add holiday"} size="sm">
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(undefined);
          }}
        >
          <Field label="Date" required>
            {(p) => (
              <Input {...p} type="date" value={day} onChange={(e) => setDay(e.target.value)} required />
            )}
          </Field>
          <Field label="Name" required>
            {(p) => (
              <Input
                {...p}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Pongal"
                maxLength={100}
                required
              />
            )}
          </Field>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------- working days ----------

/** Saved as soon as it is ticked. */
function EvidenceSettings() {
  const { data } = useQuery(settingsQuery);
  const save = useOptimistic({
    mutationFn: (evidence: { selfieIn: boolean; selfieOut: boolean; location: boolean }) =>
      call(api.attendance.settings.$put({ json: { workingDays: data!.workingDays, evidence } })),
    invalidate: KEYS,
    success: (r) => r.message,
  });
  if (!data) return null;
  const { selfieIn, selfieOut, location } = data;
  const tick = (key: "selfieIn" | "selfieOut" | "location", label: string) => (
    <Checkbox
      label={label}
      checked={data[key]}
      disabled={save.isPending}
      onChange={(e) => save.mutate({ selfieIn, selfieOut, location, [key]: e.target.checked })}
    />
  );
  return (
    <Panel>
      <PanelHeader
        title="Ask for when punching"
        description="If one can't be given, the person says why and the punch appears under Approvals."
      />
      <div className="grid px-4 py-2">
        {tick("selfieIn", "A selfie when punching in")}
        {tick("selfieOut", "A selfie when punching out")}
        {tick("location", "Their location at both, fetched when they tap the button")}
      </div>
    </Panel>
  );
}

function SettingsTab() {
  const { data } = useQuery(settingsQuery);
  const [days, setDays] = useState<number[] | null>(null);
  const current = days ?? data?.workingDays ?? [];
  const dirty = useMemo(
    () => days !== null && [...days].sort().join() !== [...(data?.workingDays ?? [])].sort().join(),
    [days, data],
  );
  const save = useOptimistic({
    mutationFn: () => call(api.attendance.settings.$put({ json: { workingDays: current } })),
    invalidate: KEYS,
    success: (r) => r.message,
    onSuccess: () => setDays(null),
  });
  if (!data) return <Skeleton className="h-40" />;
  return (
    <Panel>
      <PanelHeader
        title="Working days"
        description="Days that are not working days count as weekly offs, not absences. This applies to past months too."
      />
      <div className="flex flex-wrap gap-2 p-4">
        {WEEKDAY_NAMES.map((name, i) => {
          const on = current.includes(i);
          return (
            <button
              key={name}
              type="button"
              aria-pressed={on}
              onClick={() => setDays(on ? current.filter((d) => d !== i) : [...current, i])}
              className={cn(
                "rounded-control border px-3 py-1.5 text-[13px] font-semibold transition-colors",
                on
                  ? "border-primary bg-primary text-primary-ink"
                  : "border-control-line bg-field text-soft hover:text-ink",
              )}
            >
              {name}
            </button>
          );
        })}
      </div>
      <div className="flex justify-end gap-2 border-t border-line px-4 py-2.5">
        <Button variant="ghost" disabled={!dirty} onClick={() => setDays(null)}>
          Reset
        </Button>
        <Button disabled={!dirty} loading={save.isPending} onClick={() => save.mutate(undefined)}>
          Save
        </Button>
      </div>
    </Panel>
  );
}
