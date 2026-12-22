import {
  type Grants,
  grantsOf,
  type ModuleKey,
  type PermissionKey,
  presetFor,
  seesOthers,
} from "@crm/shared/access";
import type { Role } from "@crm/shared/enums";
import { reportsFor } from "@crm/shared/reports";
import type { Glyph } from "./nav-icons";

export type NavItem = {
  to: string;
  label: string;
  glyph: Glyph;
  /** Shown when the person's roles include this module. */
  module?: ModuleKey;
  /** Shown only at the Manager level. */
  managerOnly?: boolean;
  /** Shown to people with this permission. */
  permission?: PermissionKey;
  /** Shown to people whose roles show them others in the item's module. */
  others?: boolean;
  /** Shown to people with at least one report. */
  reports?: boolean;
  /** Live badge key from LiveCounts */
  badge?: "chat" | "tasks" | "leads" | "renewals" | "remindersDue" | "attendance" | "cases";
  /** Extra path prefixes that mark this item active */
  match?: string[];
  exact?: boolean;
};

export type NavSection = {
  key: string;
  label: string;
  glyph: Glyph;
  items: NavItem[];
  /** Badge on the rail button, as in Flask: workspace shows chat + tasks, sales shows leads. */
  railBadge?: "all" | "leads" | "cases";
};

// Same categories, order, labels and icons as templates/_navigation.html.
export const NAV: NavSection[] = [
  {
    key: "workspace",
    label: "Workspace",
    glyph: "workspace",
    railBadge: "all",
    items: [
      { to: "/", label: "Dashboard", glyph: "dashboard", exact: true, module: "dashboard" },
      { to: "/chat", label: "Chat", glyph: "chat", badge: "chat", module: "chat" },
      {
        to: "/tasks",
        label: "Tasks",
        glyph: "tasks",
        badge: "tasks",
        match: ["/tasks", "/my-tasks", "/planner"],
        module: "tasks",
      },
      { to: "/projects", label: "Projects", glyph: "projects", module: "projects" },
      {
        to: "/reminders",
        label: "My reminders",
        glyph: "calendar",
        badge: "remindersDue",
        module: "reminders",
      },
      { to: "/team-work", label: "Team Work", glyph: "team", module: "team_work" },
      { to: "/attendance", label: "Attendance", glyph: "clock", module: "attendance", exact: true },
      {
        to: "/attendance/team",
        label: "Team attendance",
        glyph: "users",
        badge: "attendance",
        module: "attendance",
        others: true,
      },
      { to: "/reports", label: "Reports", glyph: "logs", reports: true },
    ],
  },
  {
    key: "sales",
    label: "Sales",
    glyph: "sales",
    railBadge: "leads",
    items: [
      {
        to: "/leads",
        label: "Leads (List)",
        glyph: "list",
        badge: "leads",
        match: ["/leads"],
        module: "leads",
      },
      { to: "/leads/kanban", label: "Leads (Kanban)", glyph: "kanban", exact: true, module: "leads" },
      { to: "/contacts", label: "Companies", glyph: "companies", module: "companies" },
      { to: "/field-visits", label: "Field Sales", glyph: "pin", module: "field_visits" },
    ],
  },
  {
    key: "recovery",
    label: "Recovery",
    glyph: "pin",
    railBadge: "cases",
    items: [
      { to: "/cases", label: "Cases", glyph: "list", badge: "cases", module: "cases" },
      { to: "/cases/daily", label: "Daily report", glyph: "logs", module: "cases" },
      { to: "/cases/lenders", label: "Lenders", glyph: "companies", module: "cases", managerOnly: true },
    ],
  },
  {
    key: "billing",
    label: "Billing",
    glyph: "billing",
    items: [
      { to: "/invoices", label: "Invoices", glyph: "invoices", module: "invoices" },
      { to: "/renewals", label: "Renewals", glyph: "calendar", badge: "renewals", module: "renewals" },
      { to: "/settings/company", label: "Invoice Settings", glyph: "settings", module: "invoice_settings" },
    ],
  },
  {
    key: "admin",
    label: "Administration",
    glyph: "admin",
    items: [
      // Everyone has a profile, so this section shows for everyone with at least this item.
      { to: "/profile", label: "My profile", glyph: "users" },
      { to: "/appearance", label: "Appearance", glyph: "theme" },
      { to: "/users", label: "Users", glyph: "users", permission: "people.manage" },
      { to: "/branches", label: "Branches", glyph: "pin", managerOnly: true },
      { to: "/roles", label: "Roles", glyph: "admin", managerOnly: true },
      { to: "/customize", label: "Customise", glyph: "settings", managerOnly: true },
      { to: "/email-notifications", label: "Email notifications", glyph: "mail", managerOnly: true },
      { to: "/help", label: "Help and support", glyph: "chat", managerOnly: true },
      { to: "/activity-logs", label: "Activity Logs", glyph: "logs", module: "activity_logs" },
    ],
  },
];

/** Who is looking: their level and the modules their roles switch on. */
export type Viewer = { role: Role; modules: readonly ModuleKey[]; grants: Grants };

/** The menu for a person. Given just one of the original roles, that role's preset is used. */
export function navFor(
  who: Viewer | Role,
  /** What the company calls its records, by module. */
  names?: Partial<Record<ModuleKey, { Many: string }>>,
): NavSection[] {
  const viewer: Viewer =
    typeof who === "string"
      ? { role: who, modules: presetFor(who).modules, grants: grantsOf([presetFor(who)]) }
      : who;
  const allowed = (i: NavItem) =>
    (!i.managerOnly || viewer.role === "manager") &&
    (!i.permission || Boolean(viewer.grants.can[i.permission])) &&
    (!i.reports || reportsFor(viewer.grants).length > 0) &&
    (!i.others || !i.module || seesOthers(viewer.grants, i.module)) &&
    (!i.module || viewer.modules.includes(i.module));
  // Records go by the names the company gave them.
  const named = (i: NavItem) => {
    // Lenders and the daily report keep their own names.
    const own = i.module && !["/cases/lenders", "/cases/daily"].includes(i.to) && names?.[i.module];
    if (!own) return i;
    return { ...i, label: i.module === "leads" ? i.label.replace("Leads", own.Many) : own.Many };
  };
  return NAV.map((s) => ({ ...s, items: s.items.filter(allowed).map(named) })).filter((s) => s.items.length);
}

export function isActive(item: NavItem, pathname: string) {
  if (item.exact) return pathname === item.to;
  if (item.to === "/leads")
    return pathname === "/leads" || (pathname.startsWith("/leads/") && pathname !== "/leads/kanban");
  if (item.to === "/cases" && (pathname === "/cases/lenders" || pathname === "/cases/daily")) return false;
  const prefixes = item.match ?? [item.to];
  return prefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** The section that owns the current page (Workspace when nothing matches, as in Flask). */
export function currentSection(sections: NavSection[], pathname: string) {
  return sections.find((s) => s.items.some((i) => isActive(i, pathname))) ?? sections[0]!;
}
