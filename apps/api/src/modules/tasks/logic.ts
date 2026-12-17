// Pure task rules shared by the API and the web app (the web imports this file directly, so it must
// only depend on @crm/shared). Ported from app.py L4273-5135; every function here has a Flask twin
// named in its comment.
import { isClosedTask } from "@crm/shared/enums";
import { addDays, daysBetween, daysInMonth, isIsoDate, isTime } from "@crm/shared/time";

export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const FULL_MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
/** Sunday first, as Python's %A via Calendar(firstweekday=6). Index = Date.getUTCDay(). */
export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export const REPEAT_LABELS: Record<string, string> = {
  "": "Does not repeat",
  daily: "Every day",
  weekly: "Every week",
  monthly: "Every month",
};

const pad = (n: number) => String(n).padStart(2, "0");

function parts(iso: string) {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return { y: y!, m: m!, d: d! };
}

/** "26 Nov" (Flask f"{day.day} {day.strftime('%b')}"). */
export function dayMon(iso: string) {
  const { m, d } = parts(iso);
  return `${d} ${MONTHS[m - 1]}`;
}

/** "26 Nov 2026" (_plain_day). */
export function dayMonYear(iso: string) {
  const { y, m, d } = parts(iso);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** "2:15 PM" from "14:15" (strftime("%I:%M %p").lstrip("0")). */
export function clock12(hhmm: string) {
  const [h = 0, mi = 0] = hhmm.split(":").map(Number);
  return `${h % 12 || 12}:${pad(mi)} ${h < 12 ? "AM" : "PM"}`;
}

/** _moment_label */
export function momentLabel(day: string | null | undefined, clock?: string | null) {
  if (!day) return "";
  let text = dayMon(day);
  if (clock) text += ` ${clock12(clock)}`;
  return text;
}

/** _schedule_label */
export function scheduleLabel(
  start: string | null,
  startTime: string | null,
  due: string | null,
  dueTime: string | null,
) {
  const items = [momentLabel(start, startTime), momentLabel(due, dueTime)].filter(Boolean);
  const unique = new Set(items);
  return (unique.size === 1 ? items.slice(0, 1) : items).join(" to ") || "no dates";
}

/** Tags typed as "a, b, c": whitespace collapsed, lowercased, 40 chars each, de-duplicated, 12 max. */
export function normalizeTags(input: string | readonly string[] | null | undefined): string[] {
  const raw = Array.isArray(input) ? input.join(",") : String(input ?? "");
  const out: string[] = [];
  for (const piece of raw.split(",")) {
    const tag = piece.split(/\s+/).filter(Boolean).join(" ").toLowerCase().slice(0, 40);
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out.slice(0, 12);
}

// ---------- repeats (_next_repeat_date, _spawn_next_task) ----------

export function nextRepeatDate(day: string, repeat: string): string {
  if (repeat === "daily") return addDays(day, 1);
  if (repeat === "weekly") return addDays(day, 7);
  const { y, m, d } = parts(day);
  const year = m === 12 ? y + 1 : y;
  const month = (m % 12) + 1;
  return `${year}-${pad(month)}-${pad(Math.min(d, daysInMonth(year, month)))}`;
}

/** Dates of the next occurrence of a repeating task. Both dates move by the same number of days. */
export function nextOccurrence(
  task: { startDate: string | null; dueDate: string | null; repeat: string },
  today: string,
): { startDate: string | null; dueDate: string | null } {
  const start = task.startDate && isIsoDate(task.startDate) ? task.startDate : null;
  const due = task.dueDate && isIsoDate(task.dueDate) ? task.dueDate : null;
  const anchor = due ?? start ?? today;
  let following = nextRepeatDate(anchor, task.repeat);
  while (following <= today) following = nextRepeatDate(following, task.repeat);
  const shift = daysBetween(anchor, following);
  return {
    startDate: start ? addDays(start, shift) : null,
    dueDate: due ? addDays(due, shift) : start ? null : following,
  };
}

// ---------- file folders (_folder_name, _task_folder) ----------

export const TASK_FILE_KINDS: Record<string, [mime: string, kind: string]> = {
  ".png": ["image/png", "Image"],
  ".jpg": ["image/jpeg", "Image"],
  ".jpeg": ["image/jpeg", "Image"],
  ".webp": ["image/webp", "Image"],
  ".gif": ["image/gif", "Image"],
  ".pdf": ["application/pdf", "PDF"],
  ".xls": ["application/vnd.ms-excel", "Excel"],
  ".xlsx": ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Excel"],
  ".csv": ["text/csv", "CSV"],
  ".ppt": ["application/vnd.ms-powerpoint", "PowerPoint"],
  ".pptx": ["application/vnd.openxmlformats-officedocument.presentationml.presentation", "PowerPoint"],
  ".doc": ["application/msword", "Word"],
  ".docx": ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "Word"],
  ".txt": ["text/plain", "Text"],
};

/** os.path.splitext(name)[1].lower() */
export function extensionOf(name: string) {
  const base = name.slice(name.lastIndexOf("/") + 1);
  let leading = 0;
  while (base[leading] === ".") leading += 1;
  const dot = base.lastIndexOf(".");
  return dot >= leading && dot > 0 ? base.slice(dot).toLowerCase() : "";
}

/** os.path.splitext(name)[0] */
export function stemOf(name: string) {
  const ext = extensionOf(name);
  return ext ? name.slice(0, name.length - ext.length) : name;
}

export function fileSizeLabel(size: number) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: Windows forbids control characters in names
const FOLDER_UNSAFE = /[<>:"/\\|?*\x00-\x1f]+/g;
const FOLDER_RESERVED = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  ...Array.from({ length: 9 }, (_, i) => `COM${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `LPT${i + 1}`),
]);

const stripDotsSpaces = (s: string) => s.replace(/^[ .]+|[ .]+$/g, "");

/** A name that is safe as one folder or file-name part on Windows and Linux. */
export function folderName(text: string | null | undefined, fallback: string, limit = 40) {
  const cleaned = stripDotsSpaces(
    String(text ?? "")
      .replace(FOLDER_UNSAFE, " ")
      .replace(/\s+/g, " "),
  );
  const name = stripDotsSpaces(Array.from(cleaned).slice(0, limit).join(""));
  return !name || FOLDER_RESERVED.has(name.toUpperCase()) ? fallback : name;
}

/** Project/[Parent]/Task, relative to the attachments folder. */
export function taskFolder(task: {
  id: number;
  title: string;
  projectName: string | null;
  parentId: number | null;
  parentTitle: string | null;
}) {
  const out = [folderName(task.projectName ?? "", "No project")];
  if (task.parentId && task.parentTitle !== null)
    out.push(folderName(task.parentTitle, `Task ${task.parentId}`));
  out.push(folderName(task.title, `Task ${task.id}`));
  return out.join("/");
}

// ---------- links (_URL_PATTERN, _find_links, linkify, task_link_add) ----------

const URL_PATTERN = /(?:https?:\/\/|www\.)[^\s<>"']+/gi;
const URL_FULL = /^(?:https?:\/\/|www\.)[^\s<>"']+$/i;

export type TextPart = string | { text: string; href: string };

/** Split text into plain strings and web links, for rendering with React elements. */
export function linkifyParts(text: string | null | undefined): TextPart[] {
  const source = String(text ?? "");
  const out: TextPart[] = [];
  let position = 0;
  for (const match of source.matchAll(URL_PATTERN)) {
    const shown = match[0].replace(/[.,;:!?)\]}]+$/, "");
    if (!shown) continue;
    const start = match.index ?? 0;
    if (start > position) out.push(source.slice(position, start));
    out.push({ text: shown, href: shown.toLowerCase().startsWith("http") ? shown : `https://${shown}` });
    position = start + shown.length;
  }
  if (position < source.length) out.push(source.slice(position));
  return out;
}

/** The web addresses typed into the Links box: up to 10, http(s) only, host with a dot. */
export function parseLinkInput(text: string): Array<{ href: string; shown: string }> {
  const out: Array<{ href: string; shown: string }> = [];
  for (const typed of text.split(/\s+/).filter(Boolean).slice(0, 10)) {
    const shown = typed.replace(/^[.,;]+|[.,;]+$/g, "").slice(0, 300);
    const href = /^https?:\/\//i.test(shown) ? shown : `https://${shown}`;
    let host = "";
    try {
      const url = new URL(href);
      if (url.protocol !== "http:" && url.protocol !== "https:") continue;
      host = url.hostname;
    } catch {
      continue;
    }
    if (!host.replace(/^\.+|\.+$/g, "").includes(".") || !URL_FULL.test(href)) continue;
    out.push({ href, shown });
  }
  return out;
}

// ---------- visibility scope (_task_scope) ----------

export type ScopeItem = {
  id: number;
  parentId: number | null;
  projectId: number | null;
  status: string;
  assignees: ReadonlyArray<{ id: number }>;
};

export type Nested<T> = T & { subtasks: Nested<T>[] };

/**
 * Nest subtasks under their parents (a subtask whose parent is not in the list is top-level), then
 * apply the view filters. `top` keeps every subtask of a kept parent; `all` is flat.
 */
export function scopeTasks<T extends ScopeItem>(
  items: readonly T[],
  filters: { meId: number; assignee?: string | null; project?: number | null },
) {
  const nested = items.map((item) => ({ ...item, subtasks: [] as Nested<T>[] })) as Nested<T>[];
  const byId = new Map(nested.map((n) => [n.id, n]));
  const top: Nested<T>[] = [];
  for (const item of nested) {
    const parent = item.parentId ? byId.get(item.parentId) : undefined;
    (parent ? parent.subtasks : top).push(item);
  }
  const a = filters.assignee ?? "";
  const assigneeId = a === "me" ? filters.meId : /^\d+$/.test(a) ? Number(a) : null;
  const involves = (t: ScopeItem) => !assigneeId || t.assignees.some((p) => p.id === assigneeId);
  const inProject = (t: ScopeItem) => !filters.project || t.projectId === filters.project;
  return {
    top: top.filter((t) => inProject(t) && (involves(t) || t.subtasks.some(involves))),
    all: nested.filter((t) => inProject(t) && involves(t)),
  };
}

// ---------- the Gantt (_task_moments, _tasks_gantt_day, tasks_gantt, _gantt_grouped) ----------

export type GanttScale = "day" | "week" | "month" | "quarter";
export const GANTT_SCALES: GanttScale[] = ["day", "week", "month", "quarter"];
/** Pixel width of one step: 15 minutes on the day scale, one day elsewhere. */
export const GANTT_UNIT_WIDTH: Record<GanttScale, number> = { day: 16, week: 36, month: 16, quarter: 6 };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** An IST wall-clock moment as milliseconds on a UTC axis (no time zone maths needed afterwards). */
export function wallMs(day: string, clock?: string | null) {
  const { y, m, d } = parts(day);
  const [h = 0, mi = 0] = (clock ?? "0:0").split(":").map(Number);
  return Date.UTC(y, m - 1, d, h, mi);
}

/** "YYYY-MM-DDTHH:MM" for a wall-clock millisecond value. */
export function wallStamp(ms: number) {
  const t = new Date(ms);
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}T${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`;
}

/** The current IST wall clock on the same axis. */
export function nowWallMs(now = Date.now()) {
  return now + 330 * MINUTE;
}

type Dated = {
  startDate: string | null;
  dueDate: string | null;
  startTime: string | null;
  dueTime: string | null;
};

/**
 * When a task starts and ends, to the minute, or null if it has no dates. A start date with no time
 * begins at 00:00; a due date with no time ends at the next midnight; with only one date the other
 * end is one hour away if that date has a time, else one day; at least 15 minutes long.
 */
export function taskMoments(task: Dated): [number, number] | null {
  const moment = (day: string | null, clock: string | null, atEnd: boolean) => {
    if (!day || !isIsoDate(day)) return null;
    if (clock && isTime(clock)) return wallMs(day, clock);
    return wallMs(day) + (atEnd ? DAY : 0);
  };
  let start = moment(task.startDate, task.startTime, false);
  let end = moment(task.dueDate, task.dueTime, true);
  if (start === null && end === null) return null;
  if (start === null) start = end! - (task.dueTime ? HOUR : DAY);
  if (end === null) end = start + (task.startTime ? HOUR : DAY);
  return [start, Math.max(end, start + 15 * MINUTE)];
}

/** First and last day of a task on the whole-day scales; one date takes that single day. */
export function daySpan(task: Pick<Dated, "startDate" | "dueDate">): [string, string] | null {
  const days = [task.startDate, task.dueDate].filter((d): d is string => !!d && isIsoDate(d));
  if (!days.length) return null;
  days.sort();
  return [days[0]!, days[days.length - 1]!];
}

export type GanttTask = Dated & {
  id: number;
  status: string;
  project: { id: number; name: string } | null;
  subtasks: GanttTask[];
};

export type GanttBar = {
  start: number;
  n: number;
  label: string;
  has: "both" | "start" | "due";
  clipped: boolean;
};

export type GanttRow<T> =
  | { kind: "group"; name: string; count: number; summary: { start: number; n: number } | null }
  | { kind: "task"; task: T; sub: boolean; bar: GanttBar | null; dated: boolean };

export type GanttHeaderCell = { n: number; label: string; current?: boolean; off?: boolean };

export type GanttLayout<T> = {
  scale: GanttScale;
  rows: GanttRow<T>[];
  units: number;
  unitMinutes: number;
  unitWidth: number;
  /** Wall-clock ms of the first step. */
  firstMs: number;
  firstDay: string;
  todayOffset: number | null;
  top: GanttHeaderCell[];
  middle: GanttHeaderCell[];
  bottom: GanttHeaderCell[];
  rangeLabel: string;
  total: number;
  unscheduled: number;
  paged: boolean;
  prevStart: string | null;
  nextStart: string | null;
};

/** The earlier / later of two ISO dates (string comparison). */
const earlier = (a: string, b: string) => (b < a ? b : a);
const later = (a: string, b: string) => (b > a ? b : a);

function stamp(ms: number) {
  const iso = wallStamp(ms);
  return `${dayMon(iso)} ${clock12(iso.slice(11))}`;
}

function weekOfYear(iso: string) {
  // Python %U: weeks start on Sunday; days before the first Sunday are week 0.
  const { y, m, d } = parts(iso);
  const t = Date.UTC(y, m - 1, d);
  const yday = Math.round((t - Date.UTC(y, 0, 1)) / DAY);
  return Math.floor((yday + 7 - new Date(t).getUTCDay()) / 7);
}

function grouped<T extends GanttTask>(rows: Extract<GanttRow<T>, { kind: "task" }>[]): GanttRow<T>[] {
  const blocks: Array<typeof rows> = [];
  for (const row of rows) {
    if (row.sub && blocks.length) blocks[blocks.length - 1]!.push(row);
    else blocks.push([row]);
  }
  const groups = new Map<string | null, typeof rows>();
  for (const block of blocks) {
    const name = block[0]!.task.project?.name ?? null;
    const list = groups.get(name) ?? [];
    list.push(...block);
    groups.set(name, list);
  }
  const names = [...groups.keys()].sort((a, b) => {
    if ((a === null) !== (b === null)) return a === null ? 1 : -1;
    const x = (a ?? "").toLowerCase();
    const y = (b ?? "").toLowerCase();
    return x < y ? -1 : x > y ? 1 : 0;
  });
  const out: GanttRow<T>[] = [];
  for (const name of names) {
    const members = groups.get(name)!;
    const bars = members.map((r) => r.bar).filter((b): b is GanttBar => !!b);
    let summary: { start: number; n: number } | null = null;
    if (bars.length) {
      const start = Math.min(...bars.map((b) => b.start));
      summary = { start, n: Math.max(...bars.map((b) => b.start + b.n)) - start };
    }
    out.push({ kind: "group", name: name ?? "No project", count: members.length, summary });
    out.push(...members);
  }
  return out;
}

/**
 * Rows, bars and headings for the Gantt at one scale. `top` is the scoped task list with subtasks
 * nested; `today` is the IST date and `nowMs` the IST wall clock (nowWallMs()).
 */
export function ganttLayout<T extends GanttTask>(
  top: readonly T[],
  opts: {
    scale: GanttScale;
    showClosed: boolean;
    group: boolean;
    today: string;
    nowMs: number;
    /** Day scale only: first day of the two-week window (paging). */
    dayStart?: string | null;
  },
): GanttLayout<T> {
  const { scale, today } = opts;
  const shown = (t: GanttTask) => opts.showClosed || !isClosedTask(t.status);
  const unitWidth = GANTT_UNIT_WIDTH[scale];

  if (scale === "day") {
    const step = 15 * MINUTE;
    const dayCount = 14;
    const paged = !!opts.dayStart && isIsoDate(opts.dayStart);
    const opening = paged ? opts.dayStart! : addDays(today, -3);
    const first = wallMs(opening);
    const last = first + dayCount * DAY;
    const key = (t: GanttTask) => {
      const when = taskMoments(t);
      return [when ? 0 : 1, when ? when[0] : opts.nowMs, t.id] as const;
    };
    const order = (a: GanttTask, b: GanttTask) => {
      const x = key(a);
      const y = key(b);
      return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
    };
    const rows: Extract<GanttRow<T>, { kind: "task" }>[] = [];
    for (const item of [...top].filter(shown).sort(order)) {
      const list: Array<[T, boolean]> = [[item, false]];
      for (const sub of [...item.subtasks].filter(shown).sort(order)) list.push([sub as T, true]);
      for (const [task, sub] of list) {
        const when = taskMoments(task);
        let bar: GanttBar | null = null;
        if (when && when[1] > first && when[0] < last) {
          const s = Math.max(when[0], first);
          const e = Math.min(when[1], last);
          const offset = Math.floor((s - first) / step);
          bar = {
            start: offset,
            n: Math.max(1, Math.ceil((e - first) / step) - offset),
            label: `${stamp(when[0])} to ${stamp(when[1])}`,
            has: "both",
            clipped: s !== when[0] || e !== when[1],
          };
        }
        rows.push({ kind: "task", task, sub, bar, dated: !!when });
      }
    }
    const days = Array.from({ length: dayCount }, (_, i) => addDays(opening, i));
    const nowHour = new Date(opts.nowMs).getUTCHours();
    const finalRows = opts.group ? grouped(rows) : rows;
    const lastDay = days[days.length - 1]!;
    return {
      scale,
      rows: finalRows,
      units: dayCount * 96,
      unitMinutes: 15,
      unitWidth,
      firstMs: first,
      firstDay: opening,
      todayOffset:
        first <= opts.nowMs && opts.nowMs < last
          ? Math.round(((opts.nowMs - first) / step - 0.5) * 100) / 100
          : null,
      top: days.map((d) => ({
        n: 96,
        label: `${WEEKDAYS[new Date(wallMs(d)).getUTCDay()]!.slice(0, 3)} ${dayMon(d)}`,
      })),
      middle: days.flatMap((d) =>
        Array.from({ length: 24 }, (_, hour) => ({
          n: 4,
          label: `${hour % 12 || 12} ${hour < 12 ? "AM" : "PM"}`,
          current: d === today && hour === nowHour,
        })),
      ),
      bottom: [],
      rangeLabel: `${parts(opening).d} ${FULL_MONTHS[parts(opening).m - 1]} to ${parts(lastDay).d} ${FULL_MONTHS[parts(lastDay).m - 1]} ${parts(lastDay).y}`,
      total: rows.filter((r) => r.bar).length,
      unscheduled: rows.filter((r) => !r.bar).length,
      paged,
      prevStart: addDays(opening, -7),
      nextStart: addDays(opening, 7),
    };
  }

  const key = (t: GanttTask) => {
    const when = daySpan(t);
    return [when ? 0 : 1, when ? when[0] : today, t.id] as const;
  };
  const order = (a: GanttTask, b: GanttTask) => {
    const x = key(a);
    const y = key(b);
    return x[0] - y[0] || (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0) || x[2] - y[2];
  };
  const listed: Array<[T, boolean]> = [];
  for (const item of [...top].filter(shown).sort(order)) {
    listed.push([item, false]);
    for (const sub of [...item.subtasks].filter(shown).sort(order)) listed.push([sub as T, true]);
  }
  const spans = listed.map(([t]) => daySpan(t)).filter((s): s is [string, string] => !!s);
  const earliest = addDays(today, -365);
  const latest = addDays(today, 730);
  const minOf = (xs: string[]) => xs.reduce(earlier);
  const maxOf = (xs: string[]) => xs.reduce(later);
  let first = maxOf([addDays(minOf([...spans.map((s) => s[0]), today]), -14), earliest]);
  let last = minOf([addDays(maxOf([...spans.map((s) => s[1]), today]), 28), latest]);
  last = maxOf([last, addDays(first, Math.floor(1600 / unitWidth))]);
  const weekday = (iso: string) => (new Date(wallMs(iso)).getUTCDay() + 6) % 7; // 0 = Monday
  first = addDays(first, -((weekday(first) + 1) % 7));
  last = addDays(last, (5 - weekday(last) + 7) % 7);
  const units = daysBetween(first, last) + 1;

  const rows: Extract<GanttRow<T>, { kind: "task" }>[] = [];
  for (const [task, sub] of listed) {
    const when = daySpan(task);
    let bar: GanttBar | null = null;
    if (when && when[1] >= first && when[0] <= last) {
      const s = later(when[0], first);
      const e = earlier(when[1], last);
      let label = dayMon(when[0]);
      if (when[1] !== when[0]) label += ` to ${dayMon(when[1])}`;
      bar = {
        start: daysBetween(first, s),
        n: daysBetween(s, e) + 1,
        label,
        has: task.startDate && task.dueDate ? "both" : task.startDate ? "start" : "due",
        clipped: s !== when[0] || e !== when[1],
      };
    }
    rows.push({ kind: "task", task, sub, bar, dated: !!when });
  }

  const months: GanttHeaderCell[] = [];
  let cursor = first;
  while (cursor <= last) {
    const p = parts(cursor);
    const following = p.m === 12 ? `${p.y + 1}-01-01` : `${p.y}-${pad(p.m + 1)}-01`;
    const monthEnd = addDays(following, -1);
    const length = daysBetween(cursor, earlier(monthEnd, last)) + 1;
    months.push({ n: length, label: length * unitWidth >= 64 ? `${MONTHS[p.m - 1]} ${p.y}` : "" });
    cursor = following;
  }
  const weeks: GanttHeaderCell[] = [];
  for (let offset = 0; offset < units; offset += 7) {
    const start = addDays(first, offset);
    const end = addDays(start, 6);
    weeks.push({
      n: 7,
      label:
        unitWidth >= 16 ? `W${weekOfYear(start)} ${parts(start).d}–${parts(end).d}` : String(parts(start).d),
      current: start <= today && today <= end,
    });
  }
  const dayCells: GanttHeaderCell[] =
    scale === "week"
      ? Array.from({ length: units }, (_, i) => {
          const day = addDays(first, i);
          return {
            n: 1,
            label: `${WEEKDAYS[new Date(wallMs(day)).getUTCDay()]![0]} ${parts(day).d}`,
            off: weekday(day) >= 5,
            current: day === today,
          };
        })
      : [];
  const finalRows = opts.group ? grouped(rows) : rows;
  const fp = parts(first);
  const lp = parts(last);
  return {
    scale,
    rows: finalRows,
    units,
    unitMinutes: 1440,
    unitWidth,
    firstMs: wallMs(first),
    firstDay: first,
    todayOffset: daysBetween(first, today),
    top: months,
    middle: weeks,
    bottom: dayCells,
    rangeLabel: `${fp.d} ${FULL_MONTHS[fp.m - 1]} ${fp.y} to ${lp.d} ${FULL_MONTHS[lp.m - 1]} ${lp.y}`,
    total: rows.filter((r) => r.bar).length,
    unscheduled: rows.filter((r) => !r.bar).length,
    paged: false,
    prevStart: null,
    nextStart: null,
  };
}

/**
 * What the dates endpoint should receive after a bar was dragged to steps [s, s+n). Day scale sends
 * exact moments; whole-day scales send dates, and a one-date task stays one-date when moved.
 */
export function ganttSavePayload(
  layout: Pick<GanttLayout<unknown>, "firstMs" | "unitMinutes">,
  s: number,
  n: number,
  mode: "move" | "start" | "end" | "new",
  has: GanttBar["has"],
): { startAt: string; endAt: string } | { startDate: string; dueDate: string } {
  const at = (steps: number) => wallStamp(layout.firstMs + steps * layout.unitMinutes * MINUTE);
  if (layout.unitMinutes !== 1440) return { startAt: at(s), endAt: at(s + n) };
  let startDate = at(s).slice(0, 10);
  let dueDate = at(s + n - 1).slice(0, 10);
  if (mode === "move" && has === "due") startDate = "";
  if (mode === "move" && has === "start") dueDate = "";
  return { startDate, dueDate };
}

// ---------- activity feed (task_detail) ----------

const DATE_TOPICS = [
  "scheduled this task for ",
  "set start date to ",
  "set due date to ",
  "updated the description",
];
const ISO_DAY = /\b(\d{4})-(\d{2})-(\d{2})\b/g;

export type FeedEvent = {
  id: number;
  kind: string;
  body: string;
  userId: number | null;
  userName: string | null;
  createdAt: string | Date;
};

export type FeedDay<E> = { label: string; events: Array<E & { shown: string; time: string }> };

function istWall(at: string | Date) {
  return new Date(new Date(at).getTime() + 330 * MINUTE);
}

/**
 * Events grouped by IST day ("Thursday, 26 November"). A run of date changes (or description
 * edits) by the same person within 10 minutes reads as its latest line; ISO dates in "set … date to"
 * lines read as "26 Nov 2026".
 */
export function groupFeed<E extends FeedEvent>(events: readonly E[]): FeedDay<E>[] {
  const days: Array<
    FeedDay<E> & { meta: Array<{ topic: string | null; userId: number | null; at: number }> }
  > = [];
  for (const event of events) {
    const wall = istWall(event.createdAt);
    const label = `${WEEKDAYS[wall.getUTCDay()]}, ${wall.getUTCDate()} ${FULL_MONTHS[wall.getUTCMonth()]}`;
    if (!days.length || days[days.length - 1]!.label !== label) days.push({ label, events: [], meta: [] });
    const day = days[days.length - 1]!;
    let shown = event.body;
    let topic: string | null = null;
    if (event.kind !== "comment") {
      topic = DATE_TOPICS.find((p) => shown.startsWith(p)) ?? null;
      if (topic?.includes(" date to ")) {
        shown = shown.replace(ISO_DAY, (whole, y, m, d) => {
          const iso = `${y}-${m}-${d}`;
          return isIsoDate(iso) ? dayMonYear(iso) : whole;
        });
      }
      const last = day.meta[day.meta.length - 1];
      if (
        topic &&
        last &&
        last.topic === topic &&
        last.userId === event.userId &&
        (wall.getTime() - last.at) / 1000 <= 600
      ) {
        day.events.pop();
        day.meta.pop();
      }
    }
    const h = wall.getUTCHours();
    day.events.push({
      ...event,
      shown,
      time: `${h % 12 || 12}:${pad(wall.getUTCMinutes())} ${h < 12 ? "AM" : "PM"}`,
    });
    day.meta.push({ topic, userId: event.userId, at: wall.getTime() });
  }
  return days.map(({ label, events: list }) => ({ label, events: list }));
}

// ---------- time report (_period_range) ----------

export const TIME_PERIODS = [
  ["week", "This week"],
  ["last_week", "Last week"],
  ["month", "This month"],
  ["last_month", "Last month"],
] as const;
export type TimePeriod = (typeof TIME_PERIODS)[number][0];

export function periodRange(period: string, today: string): [string, string] {
  const weekday = (new Date(wallMs(today)).getUTCDay() + 6) % 7;
  const monday = addDays(today, -weekday);
  if (period === "last_week") return [addDays(monday, -7), addDays(monday, -1)];
  const monthStart = `${today.slice(0, 7)}-01`;
  if (period === "month") return [monthStart, today];
  if (period === "last_month") {
    const end = addDays(monthStart, -1);
    return [`${end.slice(0, 7)}-01`, end];
  }
  return [monday, addDays(monday, 6)];
}
