// India Standard Time helpers. IST is a fixed +05:30 with no daylight saving (app.py L48).
// All "today", "this month" and "overdue" logic goes through these, never through new Date() directly.

export const IST_OFFSET_MINUTES = 330;
const OFFSET_MS = IST_OFFSET_MINUTES * 60_000;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function pad(n: number, w = 2) {
  return String(n).padStart(w, "0");
}

/** The wall-clock parts of an instant, in IST. */
export function istParts(at: Date = new Date()) {
  const d = new Date(at.getTime() + OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
    weekday: (d.getUTCDay() + 6) % 7, // 0 = Monday
  };
}

/** Today's date in IST as YYYY-MM-DD. */
export function todayIst(at: Date = new Date()): string {
  const p = istParts(at);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** First day of this IST month, YYYY-MM-DD. */
export function monthStartIst(at: Date = new Date()): string {
  const p = istParts(at);
  return `${p.year}-${pad(p.month)}-01`;
}

/** Current IST time as HH:MM. */
export function nowTimeIst(at: Date = new Date()): string {
  const p = istParts(at);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

/** The instant for an IST wall-clock date and time ("YYYY-MM-DD", "HH:MM[:SS]"). */
export function istToDate(date: string, time = "00:00:00"): Date {
  const [y, m, d] = date.split("-").map(Number);
  const [hh = 0, mm = 0, ss = 0] = time.split(":").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!, hh, mm, ss) - OFFSET_MS);
}

/** Format an instant as IST "YYYY-MM-DD HH:MM:SS" (the Flask storage format). */
export function istStamp(at: Date | string | null | undefined): string {
  if (!at) return "";
  const p = istParts(new Date(at));
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`;
}

/** Add days to a YYYY-MM-DD date. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y!, m! - 1, d! + days));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** Whole days from a to b (b - a), both YYYY-MM-DD. */
export function daysBetween(a: string, b: string): number {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.round((Date.UTC(by!, bm! - 1, bd!) - Date.UTC(ay!, am! - 1, ad!)) / 86_400_000);
}

export function isIsoDate(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  const t = new Date(Date.UTC(y!, m! - 1, d!));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m! - 1 && t.getUTCDate() === d;
}

export function isTime(v: unknown): v is string {
  return typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** "26 Nov", or "26 Nov 2025" when not in the current IST year. */
export function shortDate(date: string | null | undefined, now: Date = new Date()): string {
  if (!date) return "";
  const [y, m, d] = date.slice(0, 10).split("-").map(Number);
  const label = `${d} ${MONTHS[m! - 1]}`;
  return y === istParts(now).year ? label : `${label} ${y}`;
}

/** "26 Nov 2026" */
export function longDate(date: string | null | undefined): string {
  if (!date) return "";
  const [y, m, d] = date.slice(0, 10).split("-").map(Number);
  return `${d} ${MONTHS[m! - 1]} ${y}`;
}

/** time_ago from app.py L669 */
export function timeAgo(at: Date | string | null | undefined, now: Date = new Date()): string {
  if (!at) return "";
  const seconds = (now.getTime() - new Date(at).getTime()) / 1000;
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 86400 * 30) return `${Math.floor(seconds / 86400)}d ago`;
  if (seconds < 86400 * 365) return `${Math.floor(seconds / (86400 * 30))}mo ago`;
  return `${Math.floor(seconds / (86400 * 365))}y ago`;
}

/** _due_view from app.py L4565: label plus overdue flag for a follow-up date. */
export function dueView(
  date: string | null | undefined,
  stage?: string | null,
  now: Date = new Date(),
): { label: string; overdue: boolean; today: boolean } | null {
  if (!date || !isIsoDate(date.slice(0, 10))) return null;
  const today = todayIst(now);
  const diff = daysBetween(today, date.slice(0, 10));
  let label: string;
  if (diff === 0) label = "Today";
  else if (diff === 1) label = "Tomorrow";
  else if (diff === -1) label = "Yesterday";
  else if (diff >= -7 && diff <= -2) label = `${-diff} days ago`;
  else label = shortDate(date, now);
  const closed = stage === "Won" || stage === "Lost";
  return { label, overdue: diff < 0 && !closed, today: diff === 0 };
}

/** _initials: first letter of the first and last words that start with a letter or digit. */
export function initials(name: string | null | undefined): string {
  const words = String(name ?? "")
    .split(/\s+/)
    .filter((w) => /^[\p{L}\p{N}]/u.test(w));
  if (!words.length) return "?";
  const first = words[0]![0]!;
  const last = words.length > 1 ? words[words.length - 1]![0]! : "";
  return (first + last).toUpperCase();
}

/** Duration label: 45s / 12m / 2h / 2h 5m */
export function durationLabel(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h) return m ? `${h}h ${m}m` : `${h}h`;
  return m ? `${m}m` : `${s}s`;
}

/** H:MM:SS for a running timer */
export function clockLabel(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  return `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

/** _parse_duration: "2h", "90m", "1.5h", "2h 30m", or a bare number of hours. Returns minutes or null. */
export function parseDuration(input: string | null | undefined): number | null {
  const text = String(input ?? "")
    .trim()
    .toLowerCase();
  if (!text) return null;
  let minutes: number;
  const m = text.match(/^(?:(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?)?\s*(?:(\d+)\s*m(?:in(?:ute)?s?)?)?$/);
  if (m && (m[1] || m[2])) {
    minutes = Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0);
  } else if (/^\d*\.?\d+$/.test(text)) {
    minutes = Number(text) * 60;
  } else {
    return null;
  }
  minutes = Math.round(minutes);
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > 60000) return null;
  return minutes;
}
