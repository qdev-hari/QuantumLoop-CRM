import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export const inr = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 2,
});
export const num = new Intl.NumberFormat("en-IN");

export function formatMoney(n: number | null | undefined) {
  return n === null || n === undefined ? "" : inr.format(n);
}

/** IST date-time label for an ISO timestamp, e.g. "26 Nov 2026, 4:10 pm". */
export function formatDateTime(iso: string | Date | null | undefined) {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(iso));
}

export function formatTime(iso: string | Date | null | undefined) {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(iso));
}

/** A long date for YYYY-MM-DD: "Thu, 26 Nov 2026". */
export function formatDay(day: string | null | undefined, opts: Intl.DateTimeFormatOptions = {}) {
  if (!day) return "";
  const [y, m, d] = day.slice(0, 10).split("-").map(Number);
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    ...opts,
  }).format(new Date(Date.UTC(y!, m! - 1, d!)));
}

export function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

/** Avatar colour tone 0-4 from a user id, as in Flask. */
export function toneOf(id: number | null | undefined) {
  return Math.abs(id ?? 0) % 5;
}

/** Tag colour 0-5: sum of char codes mod 6, as in Flask. */
export function tagTone(tag: string) {
  let s = 0;
  for (const ch of tag) s += ch.codePointAt(0) ?? 0;
  return s % 6;
}
