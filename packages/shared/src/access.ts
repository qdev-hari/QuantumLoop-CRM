// Access control. A role is a named set of modules plus a data-access level; a person can hold
// several roles and gets the union of their modules and the highest of their levels.
import type { Role } from "./enums";

/** The parts of the app a role can switch on. Users and roles administration is not a module:
 * it always belongs to the Manager level. */
export const MODULES = [
  { key: "dashboard", label: "Dashboard", group: "Workspace" },
  { key: "chat", label: "Chat", group: "Workspace" },
  { key: "tasks", label: "Tasks", group: "Workspace" },
  { key: "projects", label: "Projects", group: "Workspace" },
  { key: "reminders", label: "My reminders", group: "Workspace" },
  { key: "attendance", label: "Attendance", group: "Workspace" },
  { key: "team_work", label: "Team Work", group: "Workspace" },
  { key: "leads", label: "Leads", group: "Sales" },
  { key: "companies", label: "Companies", group: "Sales" },
  { key: "field_visits", label: "Field Sales", group: "Sales" },
  { key: "cases", label: "Recovery Cases", group: "Recovery" },
  { key: "invoices", label: "Invoices", group: "Billing" },
  { key: "invoice_settings", label: "Invoice Settings", group: "Billing" },
  { key: "renewals", label: "Renewals", group: "Billing" },
  { key: "activity_logs", label: "Activity Logs", group: "Administration" },
] as const;

export type ModuleKey = (typeof MODULES)[number]["key"];
export const MODULE_KEYS = MODULES.map((m) => m.key) as ModuleKey[];
export const isModuleKey = (value: unknown): value is ModuleKey =>
  typeof value === "string" && (MODULE_KEYS as string[]).includes(value);

/** A module that only works together with another one (its screens load the other's data). */
export const MODULE_REQUIRES: Partial<Record<ModuleKey, ModuleKey[]>> = {
  tasks: ["projects"],
  invoices: ["companies"],
  invoice_settings: ["invoices", "companies"],
  renewals: ["companies"],
};

/**
 * How much of the sales data a role sees, and whether it can administer. These are the three
 * behaviours the app has always had; a custom role picks one of them.
 */
export const ACCESS_LEVELS: Array<{ key: Role; label: string; description: string }> = [
  {
    key: "telecaller",
    label: "Own records",
    description: "Sees the leads they own and what is shared with them.",
  },
  {
    key: "field_sales",
    label: "Own records and field visits",
    description: "Also sees leads tied to their field visits, and can run visits.",
  },
  {
    key: "manager",
    label: "Manager",
    description: "Sees the whole team's records, approves work, and manages users and roles.",
  },
];
export const LEVEL_RANK: Record<Role, number> = { telecaller: 0, field_sales: 1, manager: 2 };

/** The highest level among several roles. */
export function highestLevel(levels: Role[]): Role {
  return levels.reduce<Role>((best, l) => (LEVEL_RANK[l] > LEVEL_RANK[best] ? l : best), "telecaller");
}

/** Add the modules the chosen ones depend on, in catalogue order. */
export function withRequiredModules(modules: Iterable<ModuleKey>): ModuleKey[] {
  const set = new Set(modules);
  for (let changed = true; changed; ) {
    changed = false;
    for (const key of [...set])
      for (const needed of MODULE_REQUIRES[key] ?? [])
        if (!set.has(needed)) {
          set.add(needed);
          changed = true;
        }
  }
  return MODULE_KEYS.filter((k) => set.has(k));
}

export type PresetRole = {
  key: string;
  name: string;
  description: string;
  level: Role;
  modules: ModuleKey[];
};

const WORKSPACE: ModuleKey[] = [
  "dashboard",
  "chat",
  "tasks",
  "projects",
  "reminders",
  "attendance",
  "team_work",
];

/** Ready-made roles. They cannot be edited; duplicate one to make a custom role. The first three
 * are the roles the app started with, and their keys match users.role. */
export const PRESET_ROLES: PresetRole[] = [
  {
    key: "manager",
    name: "Customer Relations Manager",
    description: "Everything, including users, roles and billing.",
    level: "manager",
    modules: [...MODULE_KEYS],
  },
  {
    key: "telecaller",
    name: "Telecaller",
    description: "Works their own leads and companies.",
    level: "telecaller",
    modules: [...WORKSPACE, "leads", "companies"],
  },
  {
    key: "field_sales",
    name: "Field Sales Executive",
    description: "Leads, companies and field visits.",
    level: "field_sales",
    modules: [...WORKSPACE, "leads", "companies", "field_visits"],
  },
  {
    key: "developer",
    name: "Developer",
    description: "Tasks, projects and chat. No sales or billing.",
    level: "telecaller",
    modules: [...WORKSPACE],
  },
  {
    key: "graphic_designer",
    name: "Graphic Designer",
    description: "Tasks, projects and chat. No sales or billing.",
    level: "telecaller",
    modules: [...WORKSPACE],
  },
  {
    key: "accountant",
    name: "Accountant",
    description: "Invoices, renewals, invoice settings and companies.",
    level: "telecaller",
    modules: [
      "dashboard",
      "chat",
      "reminders",
      "attendance",
      "team_work",
      "companies",
      "invoices",
      "invoice_settings",
      "renewals",
    ],
  },
  {
    key: "auditor",
    name: "Auditor",
    description: "Reads the activity logs.",
    level: "telecaller",
    modules: ["chat", "reminders", "attendance", "team_work", "activity_logs"],
  },
];

export const presetFor = (level: Role) => PRESET_ROLES.find((p) => p.key === level)!;

/** Which module a page belongs to, by its path. Pages not listed are open to everyone signed in. */
export const MODULE_PATHS: Array<[prefix: string, module: ModuleKey]> = [
  ["/chat", "chat"],
  ["/tasks", "tasks"],
  ["/my-tasks", "tasks"],
  ["/planner", "tasks"],
  ["/projects", "projects"],
  ["/reminders", "reminders"],
  ["/attendance", "attendance"],
  ["/team-work", "team_work"],
  ["/leads", "leads"],
  ["/contacts", "companies"],
  ["/field-visits", "field_visits"],
  ["/cases", "cases"],
  ["/invoices", "invoices"],
  ["/settings/company", "invoice_settings"],
  ["/renewals", "renewals"],
  ["/activity-logs", "activity_logs"],
];

export function moduleForPath(pathname: string): ModuleKey | null {
  if (pathname === "/") return "dashboard";
  const hit = MODULE_PATHS.find(([p]) => pathname === p || pathname.startsWith(`${p}/`));
  return hit ? hit[1] : null;
}

// ---------- how far a role reaches ----------

/**
 * Whose records a role opens, beyond the person's own. "team" follows reporting lines, however deep;
 * "branch" is the person's branch and any others they look after; "region" adds every branch in the
 * same regions. The Manager level always reaches everyone.
 */
export const REACHES = ["own", "team", "branch", "region", "all"] as const;
export type Reach = (typeof REACHES)[number];
export const REACH_LABELS: Record<Reach, string> = {
  own: "Only their own",
  team: "Their team",
  branch: "Their branch",
  region: "Their region",
  all: "Everyone",
};
const widest = (a: Reach | undefined, b: Reach): Reach =>
  a && REACHES.indexOf(a) >= REACHES.indexOf(b) ? a : b;

/** Things a role may do for the people it reaches. The Manager level may do all of them. */
export const PERMISSIONS = [
  {
    key: "people.manage",
    label: "Add and manage people",
    hint: "Edit details, set passwords, give roles no stronger than their own, and deactivate.",
    module: null,
  },
  {
    key: "attendance.approve",
    label: "Decide attendance",
    hint: "Approve leave, work from home and corrections, and correct times.",
    module: "attendance",
  },
  {
    key: "tasks.manage",
    label: "Manage other people's tasks",
    hint: "Reassign, move, cancel and reopen tasks that are linked to a case or under strict task rules.",
    module: "tasks",
  },
  {
    key: "cases.manage",
    label: "Create and assign cases",
    hint: "Add and edit cases, assign people, and schedule visits.",
    module: "cases",
  },
  {
    key: "cases.close",
    label: "Close cases and verify payments",
    hint: "Also reopen cases, and correct a visit after it was submitted.",
    module: "cases",
  },
  {
    key: "reports.export",
    label: "Download reports",
    hint: "Excel downloads. Each one is recorded in the activity log.",
    module: null,
  },
] as const satisfies ReadonlyArray<{ key: string; label: string; hint: string; module: ModuleKey | null }>;
export type PermissionKey = (typeof PERMISSIONS)[number]["key"];
export const PERMISSION_KEYS = PERMISSIONS.map((p) => p.key) as PermissionKey[];
export const isPermission = (v: unknown): v is PermissionKey =>
  typeof v === "string" && (PERMISSION_KEYS as string[]).includes(v);

export type RoleAccess = { level: Role; modules: string[]; reach?: string; permissions?: string[] };

/**
 * What someone's roles add up to. Reach is kept per module and per permission: a role that sees all
 * attendance must not widen another role's view of leads.
 */
export type Grants = {
  see: Partial<Record<ModuleKey, Reach>>;
  can: Partial<Record<PermissionKey, Reach>>;
};

export function grantsOf(roles: RoleAccess[], company: readonly ModuleKey[] = MODULE_KEYS): Grants {
  const out: Grants = { see: {}, can: {} };
  for (const r of roles) {
    const manager = r.level === "manager";
    const reach: Reach = manager
      ? "all"
      : (REACHES as readonly string[]).includes(r.reach ?? "")
        ? (r.reach as Reach)
        : "own";
    const modules = r.modules.filter(isModuleKey).filter((m) => company.includes(m));
    for (const m of modules) out.see[m] = widest(out.see[m], reach);
    if (reach === "own") continue; // nobody to do anything for
    for (const p of PERMISSIONS)
      if ((manager || r.permissions?.includes(p.key)) && (!p.module || modules.includes(p.module)))
        out.can[p.key] = widest(out.can[p.key], reach);
  }
  return out;
}

/**
 * Can this person be given cases (D2)? A role that includes cases and either reaches only their own
 * records, or may manage cases, or is the Manager level. Roles that see everyone but manage nothing
 * (an auditor, Accounts) cannot. Judged role by role, so an executive who also audits still counts.
 */
export function worksCases(roles: RoleAccess[], company: readonly ModuleKey[] = MODULE_KEYS): boolean {
  if (!company.includes("cases")) return false;
  return roles.some(
    (r) =>
      r.modules.includes("cases") &&
      (r.level === "manager" ||
        !(REACHES as readonly string[]).includes(r.reach ?? "") ||
        r.reach === "own" ||
        Boolean(r.permissions?.includes("cases.manage"))),
  );
}

/** Does the module show this person anyone besides themself? */
export const seesOthers = (g: Grants, m: ModuleKey) => (g.see[m] ?? "own") !== "own";

/** Is a role no stronger than what its giver has? Nobody can hand out more than they hold. */
export function roleWithin(giver: { role: Role; grants: Grants }, role: RoleAccess): boolean {
  if (giver.role === "manager") return true;
  if (LEVEL_RANK[role.level] > LEVEL_RANK[giver.role]) return false;
  const asked = grantsOf([role]);
  const ok = (mine: Reach | undefined, theirs: Reach) =>
    mine !== undefined && REACHES.indexOf(mine) >= REACHES.indexOf(theirs);
  return (
    (Object.entries(asked.see) as [ModuleKey, Reach][]).every(([m, r]) => ok(giver.grants.see[m], r)) &&
    (Object.entries(asked.can) as [PermissionKey, Reach][]).every(([p, r]) => ok(giver.grants.can[p], r))
  );
}

export type RoleTemplate = {
  name: string;
  description: string;
  reach: Reach;
  permissions: PermissionKey[];
  modules: ModuleKey[];
};
const EVERYDAY: ModuleKey[] = ["dashboard", "chat", "tasks", "projects", "reminders", "attendance", "cases"];
/** Starting points for a company with branches. Modules the company lacks are left out. */
export const ROLE_TEMPLATES: RoleTemplate[] = [
  {
    name: "Regional Manager",
    description: "Runs every branch in their region.",
    reach: "region",
    permissions: [...PERMISSION_KEYS],
    modules: [...EVERYDAY, "team_work", "activity_logs"],
  },
  {
    name: "Branch Manager",
    description: "Runs their branch and any others they look after.",
    reach: "branch",
    permissions: [...PERMISSION_KEYS],
    modules: [...EVERYDAY, "team_work", "activity_logs"],
  },
  {
    name: "Supervisor",
    description: "Follows the people who report to them.",
    reach: "team",
    permissions: ["attendance.approve", "tasks.manage", "cases.manage"],
    modules: [...EVERYDAY, "team_work"],
  },
  {
    name: "Field Executive",
    description: "Their own work and attendance.",
    reach: "own",
    permissions: [],
    modules: [...EVERYDAY],
  },
  {
    name: "Accounts",
    description: "Checks and verifies the payments reported, and downloads reports.",
    reach: "all",
    permissions: ["cases.close", "reports.export"],
    modules: ["dashboard", "chat", "reminders", "attendance", "cases"],
  },
  {
    name: "HR",
    description: "Adds and looks after people, and decides attendance.",
    reach: "all",
    permissions: ["people.manage", "attendance.approve", "reports.export"],
    modules: ["dashboard", "chat", "reminders", "attendance", "team_work"],
  },
  {
    name: "Read-only Auditor",
    description: "Looks at everyone's attendance, work and history. Changes nothing.",
    reach: "all",
    permissions: [],
    modules: ["dashboard", "attendance", "team_work", "cases", "activity_logs"],
  },
];
