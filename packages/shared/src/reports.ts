// The reports someone can open, and the shape they come in. Each is a plain table, so the page, the Excel
// file and the CSV file are all drawn from the same rows.
import { type Grants, type ModuleKey, seesOthers } from "./access";

export type ReportColumn = {
  key: string;
  label: string;
  type?: "text" | "date" | "number" | "money";
  /** The row's `caseId` or `visitId` opens from this column. */
  link?: "case" | "visit";
};
export type ReportRow = Record<string, string | number | null>;

export type ReportDef = {
  key: string;
  label: string;
  hint: string;
  module: ModuleKey;
  /** What "status" means here, if it can be filtered by it. */
  statuses?: Array<{ value: string; label: string }>;
  /** Can be filtered by the case's stage. */
  stage?: boolean;
  /** Can be filtered by the visit's outcome. */
  outcome?: boolean;
  /** Says how things stand now, whatever the dates. */
  noDates?: boolean;
  /** Lender and priority mean something here. */
  recovery?: boolean;
};

export const REPORTS = [
  {
    key: "people",
    label: "Work by person",
    hint: "Each person's attendance, visits, follow-ups and tasks over the dates.",
    module: "cases",
    recovery: true,
  },
  {
    key: "visits",
    label: "Visits",
    hint: "Every visit planned in the dates: who, when, the outcome and where it was checked in.",
    module: "cases",
    recovery: true,
    stage: true,
    outcome: true,
    statuses: [
      { value: "scheduled", label: "Planned" },
      { value: "started", label: "Under way" },
      { value: "completed", label: "Completed" },
      { value: "unsuccessful", label: "Unsuccessful" },
      { value: "cancelled", label: "Cancelled" },
    ],
  },
  {
    key: "pending",
    label: "Pending work",
    hint: "What is still to do, late first: cases, visits, follow-ups and tasks. Unsuccessful tasks stay for 30 days.",
    module: "cases",
    recovery: true,
    noDates: true,
    statuses: [
      { value: "unassigned", label: "Case not assigned" },
      { value: "missed", label: "Missed visit" },
      { value: "failed", label: "Unsuccessful, nothing planned" },
      { value: "late", label: "Follow-up overdue" },
      { value: "due", label: "Follow-up due today" },
      { value: "task_late", label: "Task overdue" },
      { value: "task_unassigned", label: "Task not assigned" },
      { value: "task_failed", label: "Task unsuccessful" },
      { value: "task_open", label: "Task given" },
      { value: "planned", label: "Visit planned" },
      { value: "moved", label: "Moved visits and tasks" },
    ],
  },
  {
    key: "activity",
    label: "Case activity",
    hint: "The trail of every case over the dates, newest first.",
    module: "cases",
    recovery: true,
    stage: true,
  },
  {
    key: "payments",
    label: "Promises and payments",
    hint: "What borrowers promised and what they reported paying. Only verified ones are confirmed.",
    module: "cases",
    recovery: true,
    stage: true,
    statuses: [
      { value: "open", label: "Promise waiting" },
      { value: "kept", label: "Promise kept" },
      { value: "broken", label: "Promise broken" },
      { value: "unverified", label: "Reported, not verified" },
      { value: "verified", label: "Verified" },
      { value: "rejected", label: "Could not verify" },
      { value: "withdrawn", label: "Withdrawn as a mistake" },
    ],
  },
  {
    key: "attendance",
    label: "Attendance",
    hint: "Day by day: in, out, hours, and anything unusual.",
    module: "attendance",
  },
  {
    key: "tasks",
    label: "Tasks",
    hint: "Tasks due in the dates, with who has them and how they stand.",
    module: "tasks",
    statuses: [
      { value: "open", label: "Open" },
      { value: "late", label: "Overdue" },
      { value: "done", label: "Finished" },
      { value: "failed", label: "Unsuccessful" },
      { value: "cancelled", label: "Cancelled" },
      { value: "moved", label: "Moved to another day" },
    ],
  },
] as const satisfies ReportDef[];
export type ReportKey = (typeof REPORTS)[number]["key"];

/** Reports are about other people's work, so they need a role that shows others. */
export const reportsFor = (grants: Grants): ReportDef[] =>
  (REPORTS as ReportDef[]).filter((r) => seesOthers(grants, r.module));
