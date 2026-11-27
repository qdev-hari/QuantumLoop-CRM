import type { Role } from "@crm/shared/enums";
import type { Glyph } from "./nav-icons";

export type NavItem = {
  to: string;
  label: string;
  glyph: Glyph;
  roles?: Role[];
  /** Live badge key from LiveCounts */
  badge?: "chat" | "tasks" | "leads" | "remindersDue";
  /** Extra path prefixes that mark this item active */
  match?: string[];
  exact?: boolean;
};

export type NavSection = {
  key: string;
  label: string;
  glyph: Glyph;
  items: NavItem[];
  roles?: Role[];
  /** Badge on the rail button, as in Flask: workspace shows chat + tasks, sales shows leads. */
  railBadge?: "all" | "leads";
};

// Same categories, order, labels and icons as templates/_navigation.html.
export const NAV: NavSection[] = [
  {
    key: "workspace",
    label: "Workspace",
    glyph: "workspace",
    railBadge: "all",
    items: [
      { to: "/", label: "Dashboard", glyph: "dashboard", exact: true },
      { to: "/chat", label: "Chat", glyph: "chat", badge: "chat" },
      {
        to: "/tasks",
        label: "Tasks",
        glyph: "tasks",
        badge: "tasks",
        match: ["/tasks", "/my-tasks", "/planner"],
      },
      { to: "/projects", label: "Projects", glyph: "projects" },
      { to: "/reminders", label: "My reminders", glyph: "calendar", badge: "remindersDue" },
    ],
  },
  {
    key: "sales",
    label: "Sales",
    glyph: "sales",
    railBadge: "leads",
    items: [
      { to: "/leads", label: "Leads (List)", glyph: "list", badge: "leads", match: ["/leads"] },
      { to: "/leads/kanban", label: "Leads (Kanban)", glyph: "kanban", exact: true },
      { to: "/contacts", label: "Companies", glyph: "companies" },
      { to: "/field-visits", label: "Field Sales", glyph: "pin", roles: ["manager", "field_sales"] },
    ],
  },
  {
    key: "billing",
    label: "Billing",
    glyph: "billing",
    roles: ["manager"],
    items: [
      { to: "/invoices", label: "Invoices", glyph: "invoices" },
      { to: "/settings/company", label: "Invoice Settings", glyph: "settings" },
    ],
  },
  {
    key: "admin",
    label: "Administration",
    glyph: "admin",
    roles: ["manager"],
    items: [
      { to: "/users", label: "Users", glyph: "users" },
      { to: "/activity-logs", label: "Activity Logs", glyph: "logs" },
    ],
  },
];

export function navFor(role: Role): NavSection[] {
  return NAV.filter((s) => !s.roles || s.roles.includes(role))
    .map((s) => ({ ...s, items: s.items.filter((i) => !i.roles || i.roles.includes(role)) }))
    .filter((s) => s.items.length);
}

export function isActive(item: NavItem, pathname: string) {
  if (item.exact) return pathname === item.to;
  if (item.to === "/leads")
    return pathname === "/leads" || (pathname.startsWith("/leads/") && pathname !== "/leads/kanban");
  const prefixes = item.match ?? [item.to];
  return prefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** The section that owns the current page (Workspace when nothing matches, as in Flask). */
export function currentSection(sections: NavSection[], pathname: string) {
  return sections.find((s) => s.items.some((i) => isActive(i, pathname))) ?? sections[0]!;
}
