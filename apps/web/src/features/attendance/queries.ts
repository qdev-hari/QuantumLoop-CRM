import { queryOptions } from "@tanstack/react-query";
import { api, call } from "@/lib/api";

// Every key starts with "attendance": the server's live "invalidate attendance" refreshes them all.
export const todayQuery = queryOptions({
  queryKey: ["attendance", "today"],
  queryFn: () => call(api.attendance.today.$get()),
});

const fetchMonth = (month: string, userId?: number) =>
  call(api.attendance.month.$get({ query: { month, ...(userId ? { userId: String(userId) } : {}) } }));

export const monthQuery = (month: string, userId?: number) =>
  queryOptions({
    queryKey: ["attendance", "month", month, userId ?? "me"],
    queryFn: () => fetchMonth(month, userId),
  });

export const teamQuery = queryOptions({
  queryKey: ["attendance", "team"],
  queryFn: () => call(api.attendance.team.$get()),
});

export const approvalsQuery = queryOptions({
  queryKey: ["attendance", "approvals"],
  queryFn: () => call(api.attendance.approvals.$get()),
});

export const registerQuery = (month: string) =>
  queryOptions({
    queryKey: ["attendance", "register", month],
    queryFn: () => call(api.attendance.register.$get({ query: { month } })),
  });

export const holidaysQuery = (year: number) =>
  queryOptions({
    queryKey: ["attendance", "holidays", year],
    queryFn: () => call(api.attendance.holidays.$get({ query: { year: String(year) } })),
  });

export const punchesQuery = (userId: number, day: string) =>
  queryOptions({
    queryKey: ["attendance", "punches", userId, day],
    queryFn: () => call(api.attendance.punches.$get({ query: { day, userId: String(userId) } })),
  });

export const settingsQuery = queryOptions({
  queryKey: ["attendance", "settings"],
  queryFn: () => call(api.attendance.settings.$get()),
});

export type MonthData = Awaited<ReturnType<typeof fetchMonth>>;
export type DayRecord = NonNullable<MonthData["days"][number]["record"]>;

export function shiftMonth(month: string, delta: number) {
  const [y, m] = month.split("-").map(Number);
  const total = y! * 12 + (m! - 1) + delta;
  return `${String(Math.floor(total / 12)).padStart(4, "0")}-${String((total % 12) + 1).padStart(2, "0")}`;
}

export function monthTitle(month: string) {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, 1)).toLocaleDateString("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** "09:30" in IST for an instant. */
export function clock(at: string | Date | null | undefined) {
  if (!at) return "";
  return new Date(at).toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Kolkata",
  });
}
