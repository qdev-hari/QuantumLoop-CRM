import { addDays, isIsoDate, todayIst } from "@crm/shared/time";
import { queryOptions } from "@tanstack/react-query";
import { api, call } from "@/lib/api";

const fetchMonth = (month: string) => call(api.reminders.$get({ query: { month } }));
const fetchReminder = (id: number) => call(api.reminders[":id"].$get({ param: { id: String(id) } }));

export type MonthView = Awaited<ReturnType<typeof fetchMonth>>;
export type ReminderItem = MonthView["items"][number];

export const remindersQuery = (month: string) =>
  queryOptions({ queryKey: ["reminders", month], queryFn: () => fetchMonth(month), staleTime: 20_000 });

export const reminderQuery = (id: number) =>
  queryOptions({ queryKey: ["reminders", "one", id], queryFn: () => fetchReminder(id), staleTime: 0 });

/** The selected day from the URL, or today in IST (Flask's reminder_day). */
export function selectedDay(day: string | undefined) {
  if (day && isIsoDate(day)) {
    const year = Number(day.slice(0, 4));
    if (year > 1 && year < 9999) return day;
  }
  return todayIst();
}

export const monthOf = (day: string) => day.slice(0, 7);

export function shiftMonth(month: string, delta: number) {
  const [y, m] = month.split("-").map(Number);
  const total = y! * 12 + (m! - 1) + delta;
  return `${String(Math.floor(total / 12)).padStart(4, "0")}-${String((total % 12) + 1).padStart(2, "0")}`;
}

/** Monday-first weeks of a month: arrays of 7 dates or null for padding. */
export function monthWeeks(month: string): Array<Array<string | null>> {
  const first = `${month}-01`;
  const [y, m] = month.split("-").map(Number);
  const days = new Date(Date.UTC(y!, m!, 0)).getUTCDate();
  const lead = (new Date(Date.UTC(y!, m! - 1, 1)).getUTCDay() + 6) % 7;
  const cells: Array<string | null> = Array.from({ length: lead }, () => null);
  for (let i = 0; i < days; i += 1) cells.push(addDays(first, i));
  while (cells.length % 7) cells.push(null);
  const weeks: Array<Array<string | null>> = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

export function weekdayOf(date: string) {
  const [y, m, d] = date.split("-").map(Number);
  return (new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay() + 6) % 7;
}

export const PRESETS = [
  { value: "", label: "Does not repeat" },
  { value: "daily", label: "Every day" },
  { value: "weekdays", label: "Every weekday (Mon to Fri)" },
  { value: "weekly", label: "Every week" },
  { value: "monthly", label: "Every month" },
  { value: "yearly", label: "Every year" },
  { value: "custom", label: "Custom…" },
] as const;

export const UNITS = [
  { value: "day", label: "days" },
  { value: "week", label: "weeks" },
  { value: "month", label: "months" },
  { value: "year", label: "years" },
] as const;
