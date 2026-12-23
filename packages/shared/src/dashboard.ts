// What a dashboard can show, who may see each part, and how a layout is kept.
//
// A layout is a list of widgets in order, each with a width and a height. Managers arrange one per role
// and anyone can arrange their own. A layout never gives access: every widget is checked against the
// viewer's modules and permissions each time it is drawn, and the server checks again when it is filled.
import { type Grants, type ModuleKey, type PermissionKey, seesOthers } from "./access";
import type { Role } from "./enums";

export type DashboardViewer = { role: Role; modules: readonly ModuleKey[]; grants: Grants };

export type WidgetDef = {
  key: string;
  label: string;
  hint: string;
  group: string;
  /** One number, or a panel with a list, table or chart. */
  kind: "number" | "panel";
  module?: ModuleKey;
  /** Needs to see other people in the module. */
  others?: boolean;
  /** Enough to see other people in any one of these, instead of `module`. */
  anyOf?: ModuleKey[];
  permission?: PermissionKey;
  managerOnly?: boolean;
  /** Where a number leads. */
  to?: string;
  search?: Record<string, string>;
  /** Uses the dashboard's filters (day, branch, person, lender, priority). */
  filtered?: boolean;
};

/**
 * Cards sit on a grid of twelve columns, and rows of one height: `w` and `h` count them. On phones
 * numbers go two to a row and panels take it all, whatever their size here.
 */
export const COLUMNS = 12;
/** Small enough to be useful, large enough to read. */
export const sizeLimits = (def: Pick<WidgetDef, "kind">) =>
  def.kind === "number" ? { minW: 2, minH: 1, maxH: 3 } : { minW: 3, minH: 2, maxH: 8 };

export type LayoutItem = { key: string; w: number; h: number };
export const MAX_WIDGETS = 40;

const number = (
  group: string,
  module: ModuleKey,
  key: string,
  label: string,
  hint: string,
  more: Partial<WidgetDef> = {},
): WidgetDef => ({ key, label, hint, group, kind: "number", module, ...more });
const panel = (group: string, key: string, label: string, hint: string, more: Partial<WidgetDef> = {}) =>
  ({ key, label, hint, group, kind: "panel", ...more }) satisfies WidgetDef;

const R = "Recovery";
const cases = (key: string, label: string, hint: string, more: Partial<WidgetDef> = {}) =>
  number(R, "cases", key, label, hint, { filtered: true, to: "/cases", ...more });
const visits = { search: { tab: "visits" } };
const followUps = { search: { tab: "followups" } };
const caseList = { search: { tab: "cases" } };

const A = "Attendance";
const attendance = (key: string, label: string, hint: string, more: Partial<WidgetDef> = {}) =>
  number(A, "attendance", key, label, hint, {
    others: true,
    filtered: true,
    to: "/attendance/team",
    ...more,
  });

export const WIDGETS: WidgetDef[] = [
  // ---- recovery ----
  cases("cases_open", "Open cases", "Cases that are not finished", caseList),
  cases("cases_unassigned", "Not assigned", "Open cases nobody works on", {
    permission: "cases.manage",
    search: { tab: "cases", assignee: "none" },
  }),
  cases("cases_priority", "High priority", "Open cases with the top priority", caseList),
  cases("cases_amount", "Amount due", "Across open cases", caseList),
  cases("visits_today", "Visits today", "Planned for the day, or under way", visits),
  cases("visits_done", "Visits completed", "On the day", visits),
  cases("visits_failed", "Visits unsuccessful", "On the day", visits),
  cases("visits_missed", "Missed visits", "Planned for an earlier day and never started", {
    search: { tab: "visits", view: "overdue" },
  }),
  cases("case_followups_due", "Case follow-ups due", "Due on the day", followUps),
  cases("case_followups_late", "Case follow-ups overdue", "Due on an earlier day and still open", followUps),
  cases("promises_due", "Promises due", "Promised payments whose day has come", {
    search: { tab: "cases", money: "promises" },
  }),
  cases("payments_to_verify", "Payments to verify", "Reported by borrowers, not checked yet", {
    permission: "cases.close",
    search: { tab: "cases", money: "verify" },
  }),
  cases("payments_month", "Verified this month", "Reported payments confirmed with the bank", {
    to: "/reports",
    search: { report: "payments", status: "verified" },
  }),
  panel(R, "case_visits_list", "Visits for the day", "Who goes where, and how it went", {
    module: "cases",
    filtered: true,
  }),
  panel(R, "case_followups_list", "Case follow-ups", "Due and overdue", { module: "cases", filtered: true }),
  panel(R, "case_stages", "Cases by stage", "How many cases stand where", {
    module: "cases",
    filtered: true,
  }),
  panel(R, "case_team", "Team activity", "Visits and overdue work, person by person", {
    module: "cases",
    others: true,
    filtered: true,
  }),
  panel(R, "case_trend", "Visits over 14 days", "Completed and unsuccessful, day by day", {
    module: "cases",
    filtered: true,
  }),
  panel(R, "case_priority_list", "High-priority cases", "With their stage and who works on them", {
    module: "cases",
    filtered: true,
  }),

  // ---- sales ----
  number("Sales", "leads", "leads_open", "Open leads", "Not won or lost yet", { to: "/leads" }),
  number("Sales", "leads", "leads_today", "Leads added today", "", { to: "/leads" }),
  number("Sales", "leads", "leads_week", "Leads added, last 7 days", "", { to: "/leads" }),
  number("Sales", "leads", "leads_conversion", "Conversion", "Won ÷ all leads", { to: "/leads" }),
  number("Sales", "leads", "leads_followups_today", "Lead follow-ups today", "", { to: "/leads" }),
  number("Sales", "leads", "leads_followups_late", "Lead follow-ups overdue", "", { to: "/leads" }),
  number("Sales", "leads", "calls_today", "Calls logged today", "", { to: "/leads" }),
  panel("Sales", "leads_trend", "Leads added", "Day by day, over 30 days", { module: "leads" }),
  panel("Sales", "leads_pipeline", "Pipeline", "Leads by stage", { module: "leads" }),
  panel("Sales", "leads_followups", "Follow-ups", "Leads due today and overdue", { module: "leads" }),
  panel("Sales", "leads_team", "Telecaller team", "Calls and leads, person by person", {
    module: "leads",
    managerOnly: true,
  }),
  panel("Sales", "leads_month", "This month", "Leads created since the 1st", {
    module: "leads",
    managerOnly: true,
  }),
  panel("Sales", "field_sales", "Field sales today", "Visits, people out and outcomes", {
    module: "field_visits",
    managerOnly: true,
  }),

  // ---- attendance ----
  attendance("att_on_duty", "On duty now", "Punched in and not out yet"),
  attendance("att_checked_in", "Checked in", "Everyone who punched in on the day"),
  attendance("att_checked_out", "Checked out", "Finished for the day"),
  attendance("att_not_in", "Not in", "Not punched in, or absent"),
  attendance("att_leave", "On leave", "Approved leave for the day"),
  attendance("att_wfh", "Working from home", "On the day"),
  attendance("att_waiting", "Attendance to approve", "Leave, corrections, home days and punches", {
    permission: "attendance.approve",
    filtered: false,
    search: { tab: "approvals" },
  }),
  panel(A, "my_attendance", "My attendance", "Punch in and out from here", { module: "attendance" }),
  panel(A, "attendance_today", "Attendance today", "The whole team at a glance", {
    module: "attendance",
    others: true,
  }),

  panel(A, "last_locations", "Last locations", "Where each person last fetched it, and when", {
    anyOf: ["attendance", "cases", "field_visits"],
  }),

  // ---- work ----
  number("Work", "tasks", "tasks_due", "Tasks due", "Due on the day", { to: "/tasks", filtered: true }),
  number("Work", "tasks", "tasks_overdue", "Overdue tasks", "", { to: "/tasks", filtered: true }),
  number("Work", "tasks", "tasks_open", "Open tasks", "", { to: "/tasks", filtered: true }),
  number("Work", "tasks", "tasks_done", "Tasks finished, last 7 days", "", {
    to: "/tasks",
    search: { when: "completed" },
    filtered: true,
  }),
  panel("Work", "my_tasks", "My tasks", "What is yours, soonest first", { module: "tasks" }),
  number("Work", "projects", "projects_active", "Active projects", "", { to: "/projects" }),
  number("Work", "projects", "projects_late", "Projects past their date", "", { to: "/projects" }),
  panel("Work", "team_work", "Team work", "Who is working on what", { module: "team_work", others: true }),

  // ---- billing ----
  number("Billing", "invoices", "invoices_month", "Invoiced this month", "", { to: "/invoices" }),
  number("Billing", "invoices", "invoices_unpaid", "Still to be paid", "Across all invoices", {
    to: "/invoices",
  }),
  number("Billing", "renewals", "renewals_due", "Renewals due in 2 weeks", "Overdue ones included", {
    to: "/renewals",
  }),
  panel("Billing", "renewals_list", "Renewals needing attention", "Overdue or due in two weeks", {
    module: "renewals",
  }),

  // ---- everyone ----
  panel("General", "shortcuts", "Shortcuts", "Links to the pages you can open"),
  panel("General", "celebrations", "Celebrations", "Birthdays and work anniversaries"),
];
const BY_KEY = new Map(WIDGETS.map((w) => [w.key, w]));
export const findWidget = (key: string) => BY_KEY.get(key);

export function mayUse(w: WidgetDef, who: DashboardViewer): boolean {
  if (w.managerOnly && who.role !== "manager") return false;
  if (w.module && !who.modules.includes(w.module)) return false;
  if (w.anyOf && !w.anyOf.some((m) => who.modules.includes(m) && seesOthers(who.grants, m))) return false;
  if (w.others && w.module && !seesOthers(who.grants, w.module)) return false;
  return !w.permission || Boolean(who.grants.can[w.permission]);
}
export const widgetsFor = (who: DashboardViewer) => WIDGETS.filter((w) => mayUse(w, who));

const fits = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;

/** The layout as this person may see it: known widgets only, each once, and only with access. */
export function cleanLayout(items: readonly LayoutItem[], who: DashboardViewer): LayoutItem[] {
  const seen = new Set<string>();
  const out: LayoutItem[] = [];
  for (const { key, w, h } of items) {
    const def = findWidget(key);
    if (!def || seen.has(key) || !mayUse(def, who)) continue;
    seen.add(key);
    const limits = sizeLimits(def);
    const usual = defaultSize(def);
    out.push({
      key,
      w: fits(w, limits.minW, COLUMNS) ? w : usual.w,
      h: fits(h, limits.minH, limits.maxH) ? h : usual.h,
    });
  }
  return out.slice(0, MAX_WIDGETS);
}

const SIZES: Record<string, [w: number, h: number]> = {
  leads_trend: [8, 3],
  leads_pipeline: [4, 6],
  leads_followups: [8, 3],
  leads_team: [6, 3],
  leads_month: [6, 3],
  field_sales: [6, 3],
  attendance_today: [12, 2],
  my_attendance: [12, 2],
  team_work: [6, 2],
  shortcuts: [12, 2],
  celebrations: [6, 2],
  case_team: [8, 3],
  case_stages: [4, 3],
};
export function defaultSize(def: WidgetDef) {
  const [w, h] = def.kind === "number" ? [3, 1] : (SIZES[def.key] ?? [6, 3]);
  return { w, h };
}

/** What someone sees before anything is arranged: the useful parts of what they can open. */
export function defaultLayout(who: DashboardViewer): LayoutItem[] {
  const leads = who.modules.includes("leads");
  const recovery = who.modules.includes("cases");
  const keys: string[] = [];
  if (recovery)
    keys.push(
      ...(seesOthers(who.grants, "cases")
        ? [
            "cases_open",
            "cases_unassigned",
            "visits_today",
            "visits_done",
            "visits_failed",
            "visits_missed",
            "case_followups_late",
            "payments_to_verify",
            "case_visits_list",
            "case_followups_list",
            "case_team",
            "case_stages",
            "last_locations",
          ]
        : [
            "my_attendance",
            "visits_today",
            "visits_done",
            "case_followups_due",
            "case_followups_late",
            "case_visits_list",
            "case_followups_list",
          ]),
    );
  if (leads)
    keys.push(
      "leads_open",
      "leads_today",
      "leads_week",
      "leads_conversion",
      // Telecallers start with whom to call.
      ...(who.role === "telecaller"
        ? ["leads_followups", "leads_pipeline", "leads_trend"]
        : ["leads_trend", "leads_pipeline", "leads_followups"]),
    );
  if (!leads) keys.push("tasks_due", "tasks_overdue", "my_tasks");
  keys.push("attendance_today", "team_work", "leads_team", "leads_month", "field_sales", "renewals_list");
  if (!leads && !recovery) keys.push("shortcuts");
  keys.push("celebrations");
  return cleanLayout(
    keys.map((key) => ({ key, ...defaultSize(findWidget(key)!) })),
    who,
  );
}
