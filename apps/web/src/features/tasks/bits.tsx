// Small shared pieces of the task screens (templates/_task_bits.html).
import { dueView } from "@crm/shared/time";
import { Link, useNavigate } from "@tanstack/react-router";
import { Briefcase, FolderClosed, UserRound } from "lucide-react";
import { createContext, useContext } from "react";
import { Avatar, Tag } from "@/components/ui/display";
import { useMe } from "@/lib/auth";
import { cn } from "@/lib/utils";

/** Text colour per status; the icon and badge take their colour from it (tasks.css --tk-*). */
export const STATUS_TONE: Record<string, string> = {
  "To Do": "text-soft",
  Planning: "text-[#6a4fd0] dark:text-[#a993ff]",
  "In Progress": "text-[#2f5fa8] dark:text-[#6ea8fe]",
  "At Risk": "text-danger",
  "Update Required": "text-warning",
  "On Hold": "text-[#86765a] dark:text-[#cdb98f]",
  Complete: "text-success",
  Unsuccessful: "text-danger",
  Cancelled: "text-faint",
};

export function StatusIcon({ status, className }: { status: string; className?: string }) {
  const ring = <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" />;
  let body: React.ReactNode;
  switch (status) {
    case "Complete":
      body = (
        <>
          <circle cx="8" cy="8" r="7" fill="currentColor" />
          <path
            d="M4.8 8.2 7 10.4l4.2-4.6"
            fill="none"
            stroke="var(--panel)"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      );
      break;
    case "Unsuccessful":
    case "Cancelled":
      body = (
        <>
          {ring}
          <path
            d={status === "Cancelled" ? "M5 8h6" : "M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4"}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </>
      );
      break;
    case "To Do":
      body = (
        <circle
          cx="8"
          cy="8"
          r="6.25"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeDasharray="2.6 2.3"
        />
      );
      break;
    case "Planning":
      body = (
        <>
          {ring}
          <circle cx="8" cy="8" r="2" fill="currentColor" />
        </>
      );
      break;
    case "In Progress":
      body = (
        <>
          {ring}
          <path
            d="M8 4.5V8l2.4 1.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </>
      );
      break;
    case "At Risk":
      body = (
        <>
          {ring}
          <path d="M8 4.5v4.2" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          <circle cx="8" cy="11.2" r=".9" fill="currentColor" />
        </>
      );
      break;
    case "On Hold":
      body = (
        <>
          {ring}
          <path
            d="M6.3 5.5v5M9.7 5.5v5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </>
      );
      break;
    default:
      body = (
        <>
          {ring}
          <path d="M8 8V1.75A6.25 6.25 0 0 1 13.4 11.1Z" fill="currentColor" />
        </>
      );
  }
  return (
    <svg
      viewBox="0 0 16 16"
      width="16"
      height="16"
      aria-hidden
      className={cn("shrink-0", STATUS_TONE[status], className)}
    >
      {body}
    </svg>
  );
}

export function StatusBadge({ status, className }: { status: string; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex h-6 items-center gap-1.5 rounded-full bg-[color-mix(in_srgb,currentColor_12%,transparent)] px-2.5 text-[12px] font-bold",
        STATUS_TONE[status],
        className,
      )}
    >
      <StatusIcon status={status} className="size-3.5" />
      <span className="text-ink">{status}</span>
    </span>
  );
}

const PRIORITY_TONE: Record<string, string> = {
  Urgent: "text-danger",
  High: "text-warning",
  Normal: "text-[#2f5fa8] dark:text-[#6ea8fe]",
  Low: "text-faint",
};

export function PriorityFlag({ value, showLabel = true }: { value: string | null; showLabel?: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 text-[12.5px] font-semibold",
        value ? PRIORITY_TONE[value] : "text-faint/60",
      )}
      role="img"
      aria-label={value ? `${value} priority` : "No priority"}
      title={value ? `${value} priority` : "No priority"}
    >
      <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden>
        <path d="M3.5 14V2.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        <path
          d="M3.5 3h8.3l-2 3 2 3H3.5Z"
          fill={value ? "currentColor" : "none"}
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
      </svg>
      {showLabel && value && <span className="text-ink">{value}</span>}
    </span>
  );
}

/** Today / Tomorrow / 3 days ago / 26 Nov; red when overdue and not complete. */
export function DueLabel({
  date,
  done,
  className,
}: {
  date: string | null;
  done?: boolean;
  className?: string;
}) {
  const view = dueView(date, done);
  if (!view) return <span className={cn("text-[12.5px] text-faint", className)}>—</span>;
  return (
    <span
      className={cn(
        "tabular whitespace-nowrap text-[12.5px] font-semibold",
        view.overdue ? "text-danger" : view.today ? "text-warning" : "text-soft",
        className,
      )}
    >
      {view.label}
    </span>
  );
}

export function AvatarStack({
  people,
  limit = 3,
  size = "xs",
}: {
  people: Array<{ id: number; name: string }>;
  limit?: number;
  size?: "xs" | "sm";
}) {
  if (!people.length)
    return (
      <span className="text-faint/70" role="img" aria-label="Unassigned" title="Unassigned">
        <UserRound className="size-4" aria-hidden />
      </span>
    );
  return (
    <span
      className="flex items-center -space-x-1.5"
      role="img"
      aria-label={`Assigned to ${people.map((p) => p.name).join(", ")}`}
    >
      {people.slice(0, limit).map((p) => (
        <Avatar key={p.id} name={p.name} id={p.id} size={size} className="ring-2 ring-panel" />
      ))}
      {people.length > limit && (
        <span className="grid size-6 place-items-center rounded-full bg-panel-tint text-[10px] font-bold text-soft ring-2 ring-panel">
          +{people.length - limit}
        </span>
      )}
    </span>
  );
}

export function TagList({ tags, className }: { tags: readonly string[]; className?: string }) {
  if (!tags.length) return null;
  return (
    <span className={cn("inline-flex min-w-0 flex-wrap gap-1", className)}>
      {tags.map((t) => (
        <Tag key={t} tag={t} />
      ))}
    </span>
  );
}

export function ProjectChip({
  project,
  className,
}: {
  project: { id: number; name: string } | null;
  className?: string;
}) {
  if (!project) return null;
  return (
    <Link
      to="/projects/$id"
      params={{ id: String(project.id) }}
      onClick={(e) => e.stopPropagation()}
      className={cn(
        "inline-flex h-5.5 min-w-0 max-w-48 items-center gap-1 rounded border border-line px-1.5 text-[11.5px] font-semibold text-soft hover:border-line-strong hover:text-ink",
        className,
      )}
      title={`Project: ${project.name}`}
    >
      <FolderClosed className="size-3 shrink-0" aria-hidden />
      <span className="truncate">{project.name}</span>
    </Link>
  );
}

/** The case a task is about, by its number. */
export function CaseChip({ task }: { task: { caseId: number | null; caseNumber: string | null } }) {
  const opens = useMe().modules.includes("cases");
  if (!task.caseId) return null;
  const look =
    "inline-flex h-5.5 items-center gap-1 rounded border border-line px-1.5 text-[11.5px] font-semibold text-soft";
  const inside = (
    <>
      <Briefcase className="size-3 shrink-0" aria-hidden />
      {task.caseNumber}
    </>
  );
  return opens ? (
    <Link
      to="/cases/$id"
      params={{ id: String(task.caseId) }}
      onClick={(e) => e.stopPropagation()}
      className={cn(look, "hover:border-line-strong hover:text-ink")}
    >
      {inside}
    </Link>
  ) : (
    <span className={look}>{inside}</span>
  );
}

const RANK = ["Urgent", "High", "Normal", "Low"];
type Sortable = { dueDate: string | null; dueTime: string | null; priority: string | null; id: number };
/** Soonest first, then the more important; tasks without a date last. */
export function byDueAndPriority(a: Sortable, b: Sortable) {
  const when = (t: Sortable) => (t.dueDate ? `${t.dueDate} ${t.dueTime ?? "99"}` : "A");
  const rank = (t: Sortable) => (t.priority ? RANK.indexOf(t.priority) : RANK.length);
  const [x, y] = [when(a), when(b)];
  return (x < y ? -1 : x > y ? 1 : 0) || rank(a) - rank(b) || a.id - b.id;
}

// ---- opening a task: a dialog over the current view, or the full page ----

type Opener = (id: number) => void;
export const TaskOpenContext = createContext<Opener | null>(null);

export function useOpenTask(): Opener {
  const fromLayout = useContext(TaskOpenContext);
  const navigate = useNavigate();
  return fromLayout ?? ((id) => navigate({ to: "/tasks/$id", params: { id: String(id) } }));
}

/** A real link to /tasks/<id> (new tabs work); a plain click opens the dialog instead. */
export function TaskLink({
  id,
  className,
  children,
  title,
  ...rest
}: { id: number; className?: string; children: React.ReactNode; title?: string } & Omit<
  React.AnchorHTMLAttributes<HTMLAnchorElement>,
  "href" | "onClick" | "id"
>) {
  const open = useOpenTask();
  return (
    <Link
      to="/tasks/$id"
      params={{ id: String(id) }}
      className={className}
      title={title}
      draggable={false}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        open(id);
      }}
      {...rest}
    >
      {children}
    </Link>
  );
}

/** Lowercased text a task is searched by: title, tags and assignee names (Flask data-search). */
export function searchText(t: {
  title: string;
  tags: readonly string[];
  assignees: ReadonlyArray<{ name: string }>;
}) {
  return `${t.title} ${t.tags.join(" ")} ${t.assignees.map((a) => a.name).join(" ")}`.toLowerCase();
}
