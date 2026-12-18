import { type AttendanceMode, DAY_STATUS, hoursLabel, REQUEST_DAYS_BACK } from "@crm/shared/attendance";
import { addDays, todayIst } from "@crm/shared/time";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Building2, House, LogIn, LogOut, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/layout/app-shell";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader, Skeleton } from "@/components/ui/display";
import { Input } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { api, call } from "@/lib/api";
import { oversees, useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import { formatDay } from "@/lib/utils";
import { AttendanceCalendar, MonthNav, StatusBadge, Totals } from "./bits";
import { DayEvidence, PunchDialog, useEvidence } from "./evidence";
import { clock, monthQuery, punchesQuery, todayQuery } from "./queries";
import { CorrectionDialog, MyRequests } from "./requests";

const MODES: ReadonlyArray<{ value: AttendanceMode; label: React.ReactNode }> = [
  {
    value: "office",
    label: (
      <span className="inline-flex items-center gap-1.5">
        <Building2 className="size-4" aria-hidden /> Office
      </span>
    ),
  },
  {
    value: "wfh",
    label: (
      <span className="inline-flex items-center gap-1.5">
        <House className="size-4" aria-hidden /> Work from home
      </span>
    ),
  },
];

/** Minutes since an instant, ticking every 30 seconds. */
function useElapsed(since: string | null | undefined) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!since) return;
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, [since]);
  return since ? Math.max(0, Math.round((now - new Date(since).getTime()) / 60_000)) : 0;
}

/** Punching in and out. Also a dashboard panel. */
export function TodayCard() {
  const me = useMe();
  const navigate = useNavigate();
  const { data } = useQuery(todayQuery);
  const [mode, setMode] = useState<AttendanceMode>("office");
  const record = data?.record ?? null;
  const inNow = record && !record.punchOutAt;
  const elapsed = useElapsed(inNow ? (record.punchInAt as unknown as string) : null);
  const keys = [["attendance"]];
  const punchIn = useOptimistic({
    mutationFn: (m: AttendanceMode) => call(api.attendance["punch-in"].$post({ json: { mode: m } })),
    invalidate: keys,
    success: (r) =>
      r.record?.mode === "wfh" ? "Punched in, working from home. Sent for approval." : "Punched in.",
  });
  const punchOut = useOptimistic({
    mutationFn: () => call(api.attendance["punch-out"].$post()),
    invalidate: keys,
    success: "Punched out. See you tomorrow.",
    onSuccess: () => offerSummary(),
  });
  // Punching out is the moment to write the day's summary.
  const offerSummary = () => {
    if (me.modules.includes("team_work"))
      toast("Write today's work summary?", {
        action: { label: "Open", onClick: () => navigate({ to: "/team-work", search: { tab: "day" } }) },
        duration: 8000,
      });
  };
  // Straight away, or through the selfie and location first when the company asks for them.
  const evidence = useEvidence();
  const [punching, setPunching] = useState<{ kind: "in" | "out"; mode: AttendanceMode } | null>(null);
  const start = (kind: "in" | "out", m: AttendanceMode) => {
    if (evidence[kind].selfie || evidence[kind].location) setPunching({ kind, mode: m });
    else if (kind === "in") punchIn.mutate(m);
    else punchOut.mutate(undefined);
  };
  const switchMode = useOptimistic({
    mutationFn: (m: AttendanceMode) => call(api.attendance.mode.$post({ json: { mode: m } })),
    invalidate: keys,
    success: (r) =>
      r.record?.mode === "wfh" ? "Switched to work from home. Sent for approval." : "Switched to office.",
  });

  if (!data || !evidence.ready) return <Skeleton className="h-44" />;
  const locked = Boolean(record?.decision);
  const worked = record?.minutes ?? (inNow ? elapsed : 0);

  return (
    <Panel>
      <PanelHeader
        title={formatDay(data.date, { weekday: "long", day: "numeric", month: "long" })}
        description={
          data.holiday
            ? `Holiday: ${data.holiday}`
            : !data.workingDay
              ? "Not a working day"
              : "Punch in when you start and out when you finish."
        }
        actions={<StatusBadge status={data.status} />}
      />
      <div className="flex min-w-0 flex-col gap-4 p-4 sm:flex-row sm:items-center">
        {!record ? (
          <>
            <div className="min-w-0 flex-1">
              <p className="mb-2 text-[13.5px] text-soft">Where are you working today?</p>
              <Segmented label="Work location" value={mode} onChange={setMode} options={MODES} />
              {mode === "wfh" && (
                <p className="mt-2 text-[12.5px] text-soft">
                  A manager approves work-from-home days. A rejected day counts as leave.
                </p>
              )}
            </div>
            <Button size="lg" loading={punchIn.isPending} onClick={() => start("in", mode)}>
              <LogIn aria-hidden />
              Punch in
            </Button>
          </>
        ) : (
          <>
            <div className="grid min-w-0 flex-1 grid-cols-[repeat(3,minmax(0,1fr))] gap-3">
              <div>
                <div className="text-[11.5px] font-semibold uppercase tracking-wide text-faint">In</div>
                <div className="text-[20px] font-bold tabular-nums">{clock(record.punchInAt)}</div>
              </div>
              <div>
                <div className="text-[11.5px] font-semibold uppercase tracking-wide text-faint">Out</div>
                <div className="text-[20px] font-bold tabular-nums">
                  {record.punchOutAt ? clock(record.punchOutAt) : "—"}
                </div>
              </div>
              <div>
                <div className="text-[11.5px] font-semibold uppercase tracking-wide text-faint">Worked</div>
                <div className="text-[20px] font-bold tabular-nums">{hoursLabel(worked)}</div>
              </div>
              <div className="col-span-3">
                {locked ? (
                  <p className="text-[13px] text-soft">
                    {record.mode === "wfh" ? "Work from home" : "Office"} · {DAY_STATUS[data.status].label}
                    {record.decisionNote ? ` · “${record.decisionNote}”` : ""}
                  </p>
                ) : (
                  <Segmented
                    size="sm"
                    label="Work location"
                    value={record.mode}
                    onChange={(m) => switchMode.mutate(m)}
                    options={MODES}
                  />
                )}
              </div>
            </div>
            {inNow ? (
              <Button
                size="lg"
                variant="secondary"
                loading={punchOut.isPending}
                onClick={() => start("out", record.mode)}
              >
                <LogOut aria-hidden />
                Punch out
              </Button>
            ) : (
              <Button
                size="lg"
                variant="secondary"
                loading={punchIn.isPending}
                onClick={() => start("in", record.mode)}
              >
                <LogIn aria-hidden />
                Punch in again
              </Button>
            )}
          </>
        )}
      </div>
      {punching && (
        <PunchDialog
          {...punching}
          need={evidence[punching.kind]}
          onClose={() => setPunching(null)}
          onDone={() => punching.kind === "out" && offerSummary()}
        />
      )}
    </Panel>
  );
}

/** The selfies and locations kept with someone's own punches, so they see what their manager sees. */
function MyPunches({ today }: { today: string }) {
  const me = useMe();
  const [day, setDay] = useState(today);
  const { data } = useQuery(punchesQuery(me.id, day));
  return (
    <Panel>
      <PanelHeader
        title="My punch records"
        description="Your selfies and locations. Your managers see them too."
        actions={
          <Input
            type="date"
            aria-label="Day"
            className="h-9 w-40"
            value={day}
            max={today}
            onChange={(e) => e.target.value && setDay(e.target.value)}
          />
        }
      />
      <div className="px-4 pb-4">
        {!data ? (
          <Skeleton className="mt-3 h-14" />
        ) : data.punches.length ? (
          <DayEvidence userId={me.id} day={day} />
        ) : (
          <p className="pt-3 text-[13.5px] text-faint">Nothing was recorded on this day.</p>
        )}
      </div>
    </Panel>
  );
}

export function MyAttendancePage() {
  const me = useMe();
  const thisMonth = todayIst().slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  const { data } = useQuery(monthQuery(month));
  // undefined: closed; null: open with no day chosen; a date: open for that day.
  const [fixing, setFixing] = useState<string | null | undefined>(undefined);
  const today = todayIst();
  // Clicking a recent past day opens "Fix a day" for it.
  const pick = (date: string) => {
    if (date < today && date >= addDays(today, -REQUEST_DAYS_BACK)) setFixing(date);
  };
  return (
    <div className="grid gap-4">
      <PageHeader
        title="Attendance"
        subtitle="Your punches and this month's record · India Standard Time"
        actions={
          oversees(me, "attendance") && (
            <Button asChild variant="secondary">
              <Link to="/attendance/team">
                <Users aria-hidden />
                Team attendance
              </Link>
            </Button>
          )
        }
      />
      <TodayCard />
      <Panel className="overflow-hidden">
        <div className="border-b border-line px-3 py-2.5 sm:px-4">
          <MonthNav month={month} onChange={setMonth} thisMonth={thisMonth} />
        </div>
        {data ? <AttendanceCalendar data={data} onPick={pick} /> : <Skeleton className="m-4 h-80" />}
      </Panel>
      {data && <Totals totals={data.totals} />}
      <MyPunches today={today} />
      <MyRequests onFix={setFixing} />
      {fixing !== undefined && <CorrectionDialog day={fixing} onClose={() => setFixing(undefined)} />}
    </div>
  );
}
