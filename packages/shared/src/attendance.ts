// Attendance rules shared by the API and the web app. A day's status is never stored: it is worked
// out from the punch record, the holiday list, the working days and the WFH decision, so changing
// any of those (a holiday added afterwards, a decision) is reflected everywhere at once.

export const ATTENDANCE_MODES = ["office", "wfh"] as const;
export type AttendanceMode = (typeof ATTENDANCE_MODES)[number];

export const WFH_DECISIONS = ["approved", "rejected"] as const;
export type WfhDecision = (typeof WFH_DECISIONS)[number];

export type DayStatus =
  | "present" // punched in, office
  | "wfh_pending" // punched in, WFH, waiting for a manager
  | "wfh_approved" // counted as present
  | "leave" // WFH that was rejected
  | "holiday" // on the holiday list, no punch
  | "holiday_worked" // on the holiday list, punched in anyway
  | "weekly_off" // not a working day, no punch
  | "absent" // a past working day with no punch
  | "not_in" // today, a working day, no punch yet
  | "upcoming" // a future day
  | "none"; // before the person joined, or after they were deactivated

export const DAY_STATUS: Record<
  DayStatus,
  { label: string; tone: "success" | "accent" | "warning" | "danger" | "violet" | "neutral" }
> = {
  present: { label: "Present", tone: "success" },
  wfh_pending: { label: "WFH · pending", tone: "warning" },
  wfh_approved: { label: "WFH", tone: "accent" },
  leave: { label: "Leave", tone: "danger" },
  holiday: { label: "Holiday", tone: "violet" },
  holiday_worked: { label: "Worked on holiday", tone: "violet" },
  weekly_off: { label: "Weekly off", tone: "neutral" },
  absent: { label: "Absent", tone: "danger" },
  not_in: { label: "Not in yet", tone: "neutral" },
  upcoming: { label: "", tone: "neutral" },
  none: { label: "", tone: "neutral" },
};

/** Monday = 0 … Sunday = 6, as reminders use. Default working days: Monday to Saturday. */
export const DEFAULT_WORKING_DAYS = [0, 1, 2, 3, 4, 5];
export const WEEKDAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export function weekdayIndex(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return (new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay() + 6) % 7;
}

export type DayRecord = { mode: AttendanceMode; decision: WfhDecision | null };

export function dayStatus(input: {
  date: string;
  today: string;
  record: DayRecord | null;
  holiday: boolean;
  workingDays: readonly number[];
  /** First and last day the person counts (joined / deactivated); null = no limit. */
  from?: string | null;
  until?: string | null;
}): DayStatus {
  const { date, today, record, holiday } = input;
  if (record) {
    if (holiday) return "holiday_worked";
    if (record.mode === "office") return "present";
    if (record.decision === "approved") return "wfh_approved";
    if (record.decision === "rejected") return "leave";
    return "wfh_pending";
  }
  if ((input.from && date < input.from) || (input.until && date > input.until)) return "none";
  if (holiday) return "holiday";
  if (!input.workingDays.includes(weekdayIndex(date))) return "weekly_off";
  if (date > today) return "upcoming";
  if (date === today) return "not_in";
  return "absent";
}

/** A WFH day a manager still has to decide: WFH, undecided, and not on a holiday. */
export function needsDecision(record: DayRecord, holiday: boolean) {
  return record.mode === "wfh" && !record.decision && !holiday;
}

export type MonthTotals = Record<
  "present" | "wfh" | "wfhPending" | "leave" | "absent" | "holidays" | "holidayWorked" | "weeklyOff",
  number
> & { minutes: number };

export function emptyTotals(): MonthTotals {
  return {
    present: 0,
    wfh: 0,
    wfhPending: 0,
    leave: 0,
    absent: 0,
    holidays: 0,
    holidayWorked: 0,
    weeklyOff: 0,
    minutes: 0,
  };
}

export function addToTotals(totals: MonthTotals, status: DayStatus, minutes: number | null) {
  const key = (
    {
      present: "present",
      wfh_approved: "wfh",
      wfh_pending: "wfhPending",
      leave: "leave",
      absent: "absent",
      holiday: "holidays",
      holiday_worked: "holidayWorked",
      weekly_off: "weeklyOff",
    } as const
  )[status as "present"];
  if (key) totals[key] += 1;
  // Hours count for days that count as worked.
  if (minutes && (status === "present" || status === "wfh_approved" || status === "holiday_worked"))
    totals.minutes += minutes;
  return totals;
}

export function hoursLabel(minutes: number | null | undefined) {
  if (!minutes) return "0h";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}
