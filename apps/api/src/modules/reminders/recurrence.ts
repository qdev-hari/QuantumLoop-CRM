// Repeating personal reminders (app.py L2659-2760, SPEC 13.1). Pure functions over IST wall-clock
// times written "YYYY-MM-DDTHH:MM" (Flask's REMINDER_TIME), which sort and compare as text.
// Conversion to and from the stored timestamptz goes through istParts / istToDate.
import { addDays, daysBetween, daysInMonth, istParts, istToDate } from "@crm/shared/time";

export type RepeatUnit = "" | "day" | "week" | "month" | "year";

/** "YYYY-MM-DDTHH:MM" in IST. */
export type WallTime = string;

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** The IST wall-clock time of an instant, to the minute. */
export function toWall(at: Date): WallTime {
  const p = istParts(at);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

/** The instant of an IST wall-clock time. */
export function fromWall(when: WallTime): Date {
  return istToDate(when.slice(0, 10), when.slice(11, 16));
}

/** Monday = 0 … Sunday = 6 for a YYYY-MM-DD date (Python's date.weekday()). */
export function weekdayOf(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return (new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay() + 6) % 7;
}

function withDate(when: WallTime, date: string): WallTime {
  return `${date}${when.slice(10)}`;
}

/**
 * The occurrence after `when` for a repeating reminder, or null (`_next_reminder_time`).
 * - day: add N days.
 * - week: the next chosen weekday (0 = Monday) whose Monday-based week is a multiple of N weeks
 *   from the starting week; no valid weekday chosen means the start's weekday.
 * - month / year: add N months (12 N), aiming for the stored day (`days[0]`, else the start's day)
 *   and clamping to the month's length, so the 31st becomes the 28th in February and returns to
 *   the 31st afterwards. Past year 9998 there is no next time.
 */
export function nextReminderTime(
  when: WallTime,
  unit: string,
  every: number | null | undefined,
  days: number[],
): WallTime | null {
  const n = Math.max(1, every || 1);
  const date = when.slice(0, 10);
  if (unit === "day") return withDate(when, addDays(date, n));
  if (unit === "week") {
    const valid = [...new Set(days.filter((d) => d >= 0 && d <= 6))].sort((a, b) => a - b);
    const chosen = valid.length ? valid : [weekdayOf(date)];
    const firstWeek = addDays(date, -weekdayOf(date));
    for (let step = 1; step < 7 * n + 8; step += 1) {
      const candidate = addDays(date, step);
      const wd = weekdayOf(candidate);
      const weeks = Math.floor(daysBetween(firstWeek, addDays(candidate, -wd)) / 7);
      if (chosen.includes(wd) && weeks % n === 0) return withDate(when, candidate);
    }
    return withDate(when, addDays(date, 7 * n));
  }
  if (unit === "month" || unit === "year") {
    const [y, m, d] = date.split("-").map(Number);
    // Python would raise on a stored day below 1; clamp to the 1st instead.
    const target = Math.max(1, days.length ? days[0]! : d!);
    const months = y! * 12 + m! - 1 + (unit === "month" ? n : 12 * n);
    const year = Math.floor(months / 12);
    const month = (months % 12) + 1;
    if (year > 9998) return null;
    const day = Math.min(target, daysInMonth(year, month));
    return withDate(when, `${pad(year, 4)}-${pad(month)}-${pad(day)}`);
  }
  return null;
}

export type RepeatingRow = {
  remindAt: WallTime;
  completed: boolean;
  repeatUnit: string;
  repeatEvery: number;
  repeatDays: number[];
  repeatUntil: string | null;
};

/** Later occurrences of a repeating reminder that fall on first..last (dates), at most 800 steps. */
export function reminderOccurrences(row: RepeatingRow, first: string, last: string): WallTime[] {
  if (!row.repeatUnit || row.completed) return [];
  const until = row.repeatUntil || "9999-12-31";
  const found: WallTime[] = [];
  let when: WallTime | null = row.remindAt;
  for (let i = 0; i < 800; i += 1) {
    when = nextReminderTime(when, row.repeatUnit, row.repeatEvery, row.repeatDays);
    if (when === null) break;
    const date = when.slice(0, 10);
    if (date > last || date > until) break;
    if (date >= first) found.push(when);
  }
  return found;
}

/**
 * Completing a repeating reminder moves the series to its first time after `now`, skipping
 * missed ones (at most 800 steps). Null means the series has ended (no next time, or past
 * repeat_until) and should be deleted.
 */
export function advancePast(row: Omit<RepeatingRow, "completed">, now: WallTime): WallTime | null {
  let when: WallTime | null = row.remindAt;
  for (let i = 0; i < 800; i += 1) {
    when = nextReminderTime(when, row.repeatUnit, row.repeatEvery, row.repeatDays);
    if (when === null || when > now) break;
  }
  if (when === null || (row.repeatUntil && when.slice(0, 10) > row.repeatUntil)) return null;
  return when;
}

const WEEKDAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Every weekday", "Every 2 weeks on Mon, Thu until 5 Mar 2027" (`_reminder_repeat_label`). */
export function repeatLabel(
  row: Pick<RepeatingRow, "repeatUnit" | "repeatEvery" | "repeatDays" | "repeatUntil">,
): string {
  const unit = row.repeatUnit;
  const every = row.repeatEvery || 1;
  if (!unit) return "";
  const days = row.repeatDays;
  let label: string;
  if (unit === "week" && every === 1 && days.join(",") === "0,1,2,3,4") label = "Every weekday";
  else {
    label = every === 1 ? `Every ${unit}` : `Every ${every} ${unit}s`;
    if (unit === "week" && days.length)
      label += ` on ${days
        .filter((d) => d >= 0 && d <= 6)
        .map((d) => WEEKDAY_NAMES[d])
        .join(", ")}`;
  }
  if (row.repeatUntil) {
    const [y, m, d] = row.repeatUntil.split("-").map(Number);
    label += ` until ${d} ${MONTHS[m! - 1]} ${y}`;
  }
  return label;
}

export type RepeatPreset = "" | "daily" | "weekdays" | "weekly" | "monthly" | "yearly" | "custom";

/** Which option of the Repeats menu matches a saved reminder (`_reminder_preset`). */
export function repeatPreset(
  row: Pick<RepeatingRow, "repeatUnit" | "repeatEvery" | "repeatDays" | "remindAt">,
): RepeatPreset {
  if (!row.repeatUnit) return "";
  const every = row.repeatEvery || 1;
  const days = row.repeatDays.join(",");
  if (every === 1) {
    if (row.repeatUnit === "day") return "daily";
    if (row.repeatUnit === "week" && days === "0,1,2,3,4") return "weekdays";
    if (row.repeatUnit === "week" && (days === "" || days === String(weekdayOf(row.remindAt.slice(0, 10)))))
      return "weekly";
    if (row.repeatUnit === "month") return "monthly";
    if (row.repeatUnit === "year") return "yearly";
  }
  return "custom";
}

export const REMINDER_ERRORS = {
  when: "Enter a reminder and a valid date and time.",
  custom: "Choose how often the reminder repeats: every 1 to 365 days, weeks, months or years.",
  preset: "Choose how often the reminder repeats.",
  untilBefore: "Choose an end date on or after the reminder's date.",
  untilInvalid: "Enter a valid end date.",
} as const;

export type ReminderInput = {
  title: string;
  date: string;
  time: string;
  notes: string;
  repeat: string;
  unit: string;
  every: number | null;
  days: number[];
  until: string;
};

export type ReminderFields = {
  title: string;
  notes: string;
  remindAt: WallTime;
  repeatUnit: RepeatUnit;
  repeatEvery: number;
  repeatDays: number[];
  repeatUntil: string | null;
};

function validDate(s: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const t = new Date(Date.UTC(y!, m! - 1, d!));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m! - 1 && t.getUTCDate() === d;
}

/**
 * The add/edit form rules of `edit_reminder` (app.py L2816-2861): returns the fields to store, or
 * the error Flask would show. As in Flask, a later problem's message replaces an earlier one.
 */
export function buildReminder(
  input: ReminderInput,
): { ok: true; fields: ReminderFields } | { ok: false; error: string } {
  const title = input.title.trim().slice(0, 300);
  const notes = input.notes.trim().slice(0, 2000);
  const every = input.every && Number.isInteger(input.every) ? input.every : 1;
  const chosenDays = [...new Set(input.days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort(
    (a, b) => a - b,
  );
  const untilText = input.until.trim();
  let error: string | null = null;
  let date: string | null = null;
  const year = Number(input.date.slice(0, 4));
  if (
    validDate(input.date) &&
    /^([01]\d|2[0-3]):[0-5]\d$/.test(input.time) &&
    year > 1 &&
    year < 9999 &&
    title
  ) {
    date = input.date;
  } else {
    error = REMINDER_ERRORS.when;
  }
  let unit = "";
  let repeatEvery = 1;
  let days: number[] = [];
  let until: string | null = null;
  if (date && input.repeat) {
    const preset = input.repeat;
    if (preset === "custom") {
      unit = input.unit;
      repeatEvery = every;
      if (!["day", "week", "month", "year"].includes(unit) || repeatEvery < 1 || repeatEvery > 365)
        error = REMINDER_ERRORS.custom;
      days = unit === "week" ? chosenDays : [];
    } else if (["daily", "weekdays", "weekly", "monthly", "yearly"].includes(preset)) {
      unit = { daily: "day", weekdays: "week", weekly: "week", monthly: "month", yearly: "year" }[preset]!;
      days = preset === "weekdays" ? [0, 1, 2, 3, 4] : [];
    } else {
      error = REMINDER_ERRORS.preset;
    }
    if (unit === "week" && !days.length) days = [weekdayOf(date)];
    if (unit === "month" || unit === "year") days = [Number(date.slice(8, 10))];
    if (untilText) {
      if (validDate(untilText)) {
        until = untilText;
        if (until < date) error = REMINDER_ERRORS.untilBefore;
      } else {
        error = REMINDER_ERRORS.untilInvalid;
      }
    }
    // A weekly reminder starts on the first chosen weekday on or after the date entered.
    if (!error && unit === "week") while (!days.includes(weekdayOf(date))) date = addDays(date, 1);
  }
  if (error || !date) return { ok: false, error: error ?? REMINDER_ERRORS.when };
  return {
    ok: true,
    fields: {
      title,
      notes,
      remindAt: `${date}T${input.time}`,
      repeatUnit: unit as RepeatUnit,
      repeatEvery,
      repeatDays: days,
      repeatUntil: until,
    },
  };
}
