import { DAY_STATUS, type DayStatus, hoursLabel, type MonthTotals } from "@crm/shared/attendance";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge, Panel } from "@/components/ui/display";
import { cn } from "@/lib/utils";
import { clock, type MonthData, monthTitle, shiftMonth } from "./queries";

export function StatusBadge({ status, className }: { status: DayStatus; className?: string }) {
  const s = DAY_STATUS[status];
  if (!s.label) return null;
  return (
    <Badge tone={s.tone} className={className}>
      {s.label}
    </Badge>
  );
}

/** Day-cell colours, one per status (tinted backgrounds that read in light and dark). */
export const CELL: Record<DayStatus, string> = {
  present: "bg-success-soft text-success",
  wfh_approved: "bg-accent-soft text-accent",
  wfh_pending: "bg-warning-soft text-warning",
  leave: "bg-danger-soft text-danger",
  absent: "bg-danger-soft/60 text-danger",
  holiday: "bg-[color-mix(in_srgb,#7a5ce0_13%,transparent)] text-[#6a4fd0] dark:text-[#a993ff]",
  holiday_worked: "bg-[color-mix(in_srgb,#7a5ce0_13%,transparent)] text-[#6a4fd0] dark:text-[#a993ff]",
  weekly_off: "bg-panel-tint text-faint",
  not_in: "text-soft",
  upcoming: "text-faint",
  none: "text-faint",
};

/** Short code for the register grid. */
export const CODE: Record<DayStatus, string> = {
  present: "P",
  wfh_approved: "W",
  wfh_pending: "W?",
  leave: "L",
  absent: "A",
  holiday: "H",
  holiday_worked: "H+",
  weekly_off: "–",
  not_in: "·",
  upcoming: "",
  none: "",
};

export function MonthNav({
  month,
  onChange,
  thisMonth,
}: {
  month: string;
  onChange: (m: string) => void;
  thisMonth: string;
}) {
  return (
    <div className="flex min-w-0 items-center gap-1">
      <h2 className="min-w-0 flex-1 truncate text-[16px] font-bold sm:text-[17px]">{monthTitle(month)}</h2>
      <Button
        variant="ghost"
        size="icon"
        aria-label="Previous month"
        onClick={() => onChange(shiftMonth(month, -1))}
      >
        <ChevronLeft />
      </Button>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => onChange(thisMonth)}
        disabled={month === thisMonth}
      >
        This month
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label="Next month"
        onClick={() => onChange(shiftMonth(month, 1))}
      >
        <ChevronRight />
      </Button>
    </div>
  );
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** A Monday-first month grid of day statuses. */
export function AttendanceCalendar({
  data,
  onPick,
  picked,
}: {
  data: MonthData;
  onPick?: (date: string) => void;
  picked?: string | null;
}) {
  const first = data.days[0]!.date;
  const lead = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7;
  const cells: Array<MonthData["days"][number] | null> = [
    ...Array.from({ length: lead }, () => null),
    ...data.days,
  ];
  while (cells.length % 7) cells.push(null);
  return (
    <div>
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
      <div className="grid grid-cols-[repeat(7,minmax(0,1fr))]">
        {cells.map((d, i) =>
          d ? (
            <button
              key={d.date}
              type="button"
              onClick={() => onPick?.(d.date)}
              className={cn(
                "flex min-h-16 flex-col items-start gap-1 border-b border-r border-line p-1.5 text-left transition-colors sm:min-h-20 sm:p-2 [&:nth-child(7n)]:border-r-0",
                onPick ? "hover:bg-panel-tint" : "cursor-default",
                picked === d.date && "ring-2 ring-inset ring-primary",
              )}
              aria-label={`${d.date}: ${DAY_STATUS[d.status].label || "no record"}${d.holiday ? `, ${d.holiday}` : ""}`}
            >
              <span
                className={cn(
                  "grid size-6 place-items-center rounded-full text-[12.5px] font-bold",
                  d.date === data.today && "bg-primary text-primary-ink",
                )}
              >
                {Number(d.date.slice(8))}
              </span>
              {DAY_STATUS[d.status].label && (
                <span
                  className={cn(
                    "max-w-full truncate rounded px-1 py-0.5 text-[10.5px] font-semibold sm:text-[11.5px]",
                    CELL[d.status],
                  )}
                >
                  <span className="sm:hidden">{CODE[d.status]}</span>
                  <span className="hidden sm:inline">{d.holiday ?? DAY_STATUS[d.status].label}</span>
                </span>
              )}
              {d.record && (
                <span className="hidden text-[11px] text-soft sm:block">
                  {clock(d.record.punchInAt)}
                  {d.record.punchOutAt
                    ? `–${clock(d.record.punchOutAt)}`
                    : d.record.missedPunchOut
                      ? " · no out"
                      : ""}
                </span>
              )}
            </button>
          ) : (
            <span
              key={`blank-${i}`}
              className="min-h-16 border-b border-r border-line bg-panel-tint/50 sm:min-h-20 [&:nth-child(7n)]:border-r-0"
            />
          ),
        )}
      </div>
    </div>
  );
}

export function Totals({ totals, className }: { totals: MonthTotals; className?: string }) {
  const items: Array<[string, React.ReactNode, string]> = [
    ["Present", totals.present, "text-success"],
    ["WFH", totals.wfh, "text-accent"],
    ["Pending", totals.wfhPending, "text-warning"],
    ["Leave", totals.leave, "text-danger"],
    ["Absent", totals.absent, "text-danger"],
    ["Holidays", totals.holidays + totals.holidayWorked, "text-[#6a4fd0] dark:text-[#a993ff]"],
    ["Hours", hoursLabel(totals.minutes), "text-ink"],
  ];
  return (
    <Panel
      className={cn(
        "grid grid-cols-[repeat(4,minmax(0,1fr))] gap-px overflow-hidden sm:grid-cols-[repeat(7,minmax(0,1fr))]",
        className,
      )}
    >
      {items.map(([label, value, tone]) => (
        <div key={label} className="bg-panel px-3 py-2.5">
          <div className="text-[11.5px] font-semibold uppercase tracking-wide text-faint">{label}</div>
          <div className={cn("text-[20px] font-bold tabular-nums", tone)}>{value}</div>
        </div>
      ))}
    </Panel>
  );
}
