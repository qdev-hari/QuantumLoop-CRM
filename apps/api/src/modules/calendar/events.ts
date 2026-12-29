// What a task, reminder, lead follow-up or meeting looks like as a Google Calendar event. Pure functions:
// times are IST wall clock ("YYYY-MM-DD", "HH:MM") and go to Google with the Asia/Kolkata zone.

import { createHash } from "node:crypto";
import { addDays, daysInMonth } from "@crm/shared/time";
import { currentTenant } from "../../tenancy/context";
import { tenantOrigin } from "../../tenancy/registry";
import { type GoogleEvent, TIME_ZONE } from "./google";

export type Kind = "task" | "reminder" | "lead" | "meeting";

/** Google event ids allow a-v and 0-9; a fixed id per item makes a retried insert harmless. */
export function eventId(kind: Kind, itemId: number, userId: number) {
  return `qlcrm${kind[0]}${itemId}u${userId}`;
}

export function contentHash(event: GoogleEvent) {
  return createHash("sha256").update(JSON.stringify(event)).digest("base64url");
}

const link = (path: string) => `${tenantOrigin(currentTenant())}${path}`;
const pad = (n: number) => String(n).padStart(2, "0");

/** "YYYY-MM-DDTHH:MM" plus some minutes, on the wall clock. */
function addMinutes(date: string, time: string, minutes: number) {
  const [y, m, d] = date.split("-").map(Number);
  const [h, mi] = time.split(":").map(Number);
  const t = new Date(Date.UTC(y!, m! - 1, d!, h!, mi! + minutes));
  return {
    date: `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`,
    time: `${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`,
  };
}

const at = (date: string, time: string) => ({ dateTime: `${date}T${time}:00`, timeZone: TIME_ZONE });

function details(lines: Array<string | null | undefined | false>) {
  return lines.filter((l) => l !== null && l !== undefined && l !== false).join("\n");
}

function base(kind: Kind, itemId: number, userId: number, summary: string, description: string, url: string) {
  return {
    id: eventId(kind, itemId, userId),
    status: "confirmed",
    summary: summary.slice(0, 300),
    description: description.slice(0, 4000),
    source: { title: "QuantumLoop CRM", url },
    extendedProperties: { private: { crmKind: kind, crmId: String(itemId) } },
  };
}

export type TaskRow = {
  id: number;
  title: string;
  description: string | null;
  status: string;
  /** Its status and priority as the company calls them. */
  priority: string | null;
  closedAs: string | null;
  startDate: string | null;
  dueDate: string | null;
  startTime: string | null;
  dueTime: string | null;
  estimateMinutes: number | null;
  projectName: string | null;
};

/** The start and end of a task's event, or null for a task with no dates. */
export function taskTiming(t: TaskRow) {
  const first = t.startDate ?? t.dueDate;
  const last = t.dueDate ?? t.startDate;
  if (!first || !last) return null;
  const length = Math.max(15, Math.min(t.estimateMinutes ?? 30, 12 * 60));
  const startTime = t.startDate ? t.startTime : null;
  const dueTime = t.dueDate ? t.dueTime : null;
  if (startTime && dueTime) return { start: at(first, startTime), end: at(last, dueTime), allDay: false };
  if (first === last && dueTime) {
    // Due at a time: the event ends then, lasting the estimate.
    const s = addMinutes(last, dueTime, -length);
    return { start: at(s.date, s.time), end: at(last, dueTime), allDay: false };
  }
  if (first === last && startTime) {
    const e = addMinutes(first, startTime, length);
    return { start: at(first, startTime), end: at(e.date, e.time), allDay: false };
  }
  return { start: { date: first }, end: { date: addDays(last, 1) }, allDay: true };
}

export function taskEvent(t: TaskRow, userId: number): GoogleEvent | null {
  const timing = taskTiming(t);
  if (!timing) return null;
  const url = link(`/tasks/${t.id}`);
  const done = t.closedAs !== null;
  return {
    ...base(
      "task",
      t.id,
      userId,
      `${done ? "✓ " : ""}${t.title}`,
      details([
        t.projectName && `Project: ${t.projectName}`,
        `Status: ${t.status}`,
        t.priority && `Priority: ${t.priority}`,
        t.description?.trim() && `\n${t.description.trim()}`,
        `\nOpen in CRM: ${url}`,
      ]),
      url,
    ),
    start: timing.start,
    end: timing.end,
    // All-day tasks and finished tasks do not block the person's time.
    transparency: timing.allDay || done ? "transparent" : "opaque",
    reminders: { useDefault: true },
  };
}

export type ReminderRow = {
  id: number;
  title: string;
  notes: string | null;
  remindAt: string; // IST wall clock "YYYY-MM-DDTHH:MM"
  completed: boolean;
  repeatUnit: string;
  repeatEvery: number;
  repeatDays: number[];
  repeatUntil: string | null;
};

const BYDAY = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"]; // the CRM's 0 = Monday

/**
 * The RRULE for a repeating reminder, matching recurrence.ts. Months aim for a day and fall back to
 * the month's last day when it is shorter (31st → 28th in February): BYMONTHDAY lists the days
 * from 28 up to the target and BYSETPOS=-1 takes the latest that exists.
 */
export function reminderRule(r: ReminderRow): string | null {
  if (!r.repeatUnit || r.completed) return null;
  const n = Math.max(1, r.repeatEvery || 1);
  const date = r.remindAt.slice(0, 10);
  const [y, m, d] = date.split("-").map(Number);
  const parts: string[] = [];
  if (r.repeatUnit === "day") parts.push("FREQ=DAILY");
  else if (r.repeatUnit === "week") {
    const valid = [...new Set(r.repeatDays.filter((x) => x >= 0 && x <= 6))].sort((a, b) => a - b);
    const days = valid.length ? valid : [(new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay() + 6) % 7];
    parts.push("FREQ=WEEKLY", "WKST=MO", `BYDAY=${days.map((x) => BYDAY[x]).join(",")}`);
  } else if (r.repeatUnit === "month" || r.repeatUnit === "year") {
    const target = Math.min(31, Math.max(1, r.repeatDays.length ? r.repeatDays[0]! : d!));
    parts.push(r.repeatUnit === "month" ? "FREQ=MONTHLY" : "FREQ=YEARLY");
    if (r.repeatUnit === "year") parts.push(`BYMONTH=${m}`);
    if (target <= 28 || (r.repeatUnit === "year" && target <= daysInMonth(2001, m!)))
      parts.push(`BYMONTHDAY=${target}`);
    else {
      const days = [];
      for (let x = 28; x <= target; x += 1) days.push(x);
      parts.push(`BYMONTHDAY=${days.join(",")}`, "BYSETPOS=-1");
    }
  } else return null;
  if (n > 1) parts.push(`INTERVAL=${n}`);
  // The end of repeat_until in IST (23:59:59 IST = 18:29:59 UTC).
  if (r.repeatUntil) parts.push(`UNTIL=${r.repeatUntil.replaceAll("-", "")}T182959Z`);
  return `RRULE:${parts.join(";")}`;
}

export function reminderEvent(r: ReminderRow, userId: number): GoogleEvent {
  const url = link("/reminders");
  const date = r.remindAt.slice(0, 10);
  const time = r.remindAt.slice(11, 16);
  const end = addMinutes(date, time, 15);
  const rule = reminderRule(r);
  return {
    ...base(
      "reminder",
      r.id,
      userId,
      `${r.completed ? "✓ " : ""}${r.title}`,
      details([r.notes?.trim(), `${r.notes?.trim() ? "\n" : ""}Open in CRM: ${url}`]),
      url,
    ),
    start: at(date, time),
    end: at(end.date, end.time),
    ...(rule ? { recurrence: [rule] } : {}),
    transparency: "transparent",
    reminders: { useDefault: false, overrides: r.completed ? [] : [{ method: "popup", minutes: 0 }] },
  };
}

export type LeadRow = {
  id: number;
  name: string;
  phone: string;
  stage: string;
  followUpDate: string;
  companyName: string | null;
  followupNote: string | null;
};

export function leadEvent(l: LeadRow, userId: number): GoogleEvent {
  const url = link(`/leads/${l.id}`);
  return {
    ...base(
      "lead",
      l.id,
      userId,
      `Follow up: ${l.name}`,
      details([
        `Phone: ${l.phone}`,
        l.companyName && `Company: ${l.companyName}`,
        `Stage: ${l.stage}`,
        l.followupNote?.trim() && `Note: ${l.followupNote.trim()}`,
        `\nOpen in CRM: ${url}`,
      ]),
      url,
    ),
    start: { date: l.followUpDate },
    end: { date: addDays(l.followUpDate, 1) },
    transparency: "transparent",
    reminders: { useDefault: true },
  };
}

export type MeetingRow = {
  id: number;
  title: string;
  notes: string | null;
  startsAt: string; // IST wall clock "YYYY-MM-DDTHH:MM"
  durationMinutes: number;
  meetUrl: string;
  /** Who set it up, when it is not the calendar's owner. */
  by: string | null;
};

/** A Google Meet meeting: busy time, the link as the place, and a pop-up five minutes before. */
export function meetingEvent(m: MeetingRow, userId: number): GoogleEvent {
  const date = m.startsAt.slice(0, 10);
  const time = m.startsAt.slice(11, 16);
  const end = addMinutes(date, time, Math.max(5, m.durationMinutes));
  const url = link(`/reminders?day=${date}&meeting=${m.id}`);
  return {
    ...base(
      "meeting",
      m.id,
      userId,
      m.title,
      details([
        `Join with Google Meet: ${m.meetUrl}`,
        m.by && `Set up by ${m.by}`,
        m.notes?.trim() && `\n${m.notes.trim()}`,
        `\nOpen in CRM: ${url}`,
      ]),
      url,
    ),
    location: m.meetUrl,
    start: at(date, time),
    end: at(end.date, end.time),
    transparency: "opaque",
    reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 5 }] },
  };
}
