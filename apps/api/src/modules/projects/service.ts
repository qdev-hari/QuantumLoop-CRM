// Project business rules (SPEC 10, app.py L2296-2643): loading a visible project, form parsing
// that mirrors the Flask validation messages, and the report payload (SPEC 11).
import {
  matchOption,
  PRIORITIES,
  PROJECT_DELIVERABLES,
  PROJECT_DELIVERABLES_MAX,
  PROJECT_OPTION_MAX_LENGTH,
  PROJECT_STATUSES,
  PROJECT_TYPES,
} from "@crm/shared/enums";
import { isIsoDate, todayIst } from "@crm/shared/time";
import { and, asc, eq, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, type Tx } from "../../db/client";
import {
  companies,
  companySettings,
  leads,
  projects,
  users,
  workTaskAssignees,
  workTasks,
} from "../../db/schema";
import type { CurrentUser } from "../../lib/context";
import { badRequest, notFound } from "../../lib/errors";
import { visibleProjects } from "./policy";

export const projectManager = alias(users, "project_manager");

export const NOT_FOUND = "Project not found, or it is not assigned to you.";

type User = Pick<CurrentUser, "id" | "role">;

/** The project with manager, company and lead names, if the user may see it (else 404). */
export async function loadVisibleProject(user: User, id: number, tx: Tx = db) {
  const row = (
    await tx
      .select({
        project: projects,
        managerName: projectManager.name,
        companyName: companies.name,
        leadName: leads.name,
        leadStage: leads.stage,
      })
      .from(projects)
      .leftJoin(projectManager, eq(projectManager.id, projects.projectManagerId))
      .leftJoin(companies, eq(companies.id, projects.companyId))
      .leftJoin(leads, eq(leads.id, projects.leadId))
      .where(and(eq(projects.id, id), visibleProjects(user)))
      .limit(1)
  )[0];
  if (!row) throw notFound(NOT_FOUND);
  return row;
}
export type LoadedProject = Awaited<ReturnType<typeof loadVisibleProject>>;

// ---------- form value parsing (Flask's request.form.get(..., type=int) etc.) ----------

export type RawId = number | string | null | undefined;

/** "", null and undefined → null; a positive integer → it; anything else → NaN (invalid). */
export function parseId(value: RawId): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const n = typeof value === "number" ? value : Number(value.trim());
  return Number.isInteger(n) && n > 0 ? n : Number.NaN;
}

/** Blank → null; a finite number → it; otherwise undefined (invalid). */
export function parseBudget(value: number | string | null | undefined): number | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  const t = value.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
}

/** Blank → null; a real calendar date → it; otherwise undefined (invalid). */
export function parseDate(value: string | null | undefined): string | null | undefined {
  const t = (value ?? "").trim();
  if (!t) return null;
  return isIsoDate(t) ? t : undefined;
}

export function memberIdSet(values: Array<number | string> | undefined): Set<number> {
  const out = new Set<number>();
  for (const v of values ?? []) {
    const n = parseId(v);
    if (n !== null && !Number.isNaN(n)) out.add(n);
  }
  return out;
}

export const isStatus = (s: string) => (PROJECT_STATUSES as readonly string[]).includes(s);
export const isPriority = (s: string) => (PRIORITIES as readonly string[]).includes(s);
/** A listed type in its listed spelling, or any custom one; "" when blank or too long. */
export function parseType(value: string | null | undefined): string {
  const t = (value ?? "").trim().replace(/\s+/g, " ");
  if (!t || t.length > PROJECT_OPTION_MAX_LENGTH) return "";
  return matchOption(PROJECT_TYPES, t) || t;
}

/** Listed or custom deliverables, blanks and repeats dropped; undefined when one is too long or there are too many. */
export function parseDeliverables(values: readonly string[] | null | undefined): string[] | undefined {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values ?? []) {
    const t = raw.trim().replace(/\s+/g, " ");
    if (!t) continue;
    if (t.length > PROJECT_OPTION_MAX_LENGTH) return undefined;
    const item = matchOption(PROJECT_DELIVERABLES, t) || t;
    if (seen.has(item.toLowerCase())) continue;
    seen.add(item.toLowerCase());
    out.push(item);
  }
  return out.length > PROJECT_DELIVERABLES_MAX ? undefined : out;
}

/** Budget and dates as on edit (SPEC 10; v2 C7 applies this on create too). */
export function parseBudgetAndDates(input: {
  budget?: number | string | null;
  startDate?: string | null;
  targetDate?: string | null;
}) {
  const budget = parseBudget(input.budget);
  const start = parseDate(input.startDate);
  const target = parseDate(input.targetDate);
  if (budget === undefined || start === undefined || target === undefined)
    throw badRequest("Enter a valid budget and dates.");
  if (start && target && target < start) throw badRequest("Choose a target date on or after the start date.");
  return { budget, startDate: start, targetDate: target };
}

// ---------- tasks of a project ----------

export type ProjectTask = {
  id: number;
  parentId: number | null;
  title: string;
  status: string;
  startDate: string | null;
  dueDate: string | null;
  estimateMinutes: number | null;
  assignees: Array<{ id: number; name: string }>;
};

/** Every task and subtask filed under the project, in id order, with assignees by name. */
export async function projectTasks(projectId: number, tx: Tx = db): Promise<ProjectTask[]> {
  const rows = await tx
    .select({
      id: workTasks.id,
      parentId: workTasks.parentId,
      title: workTasks.title,
      status: workTasks.status,
      startDate: workTasks.startDate,
      dueDate: workTasks.dueDate,
      estimateMinutes: workTasks.estimateMinutes,
    })
    .from(workTasks)
    .where(eq(workTasks.projectId, projectId))
    .orderBy(asc(workTasks.id));
  if (!rows.length) return [];
  const people = await tx
    .select({ taskId: workTaskAssignees.taskId, id: users.id, name: users.name })
    .from(workTaskAssignees)
    .innerJoin(users, eq(users.id, workTaskAssignees.userId))
    .where(
      inArray(
        workTaskAssignees.taskId,
        rows.map((r) => r.id),
      ),
    )
    .orderBy(asc(users.name), asc(users.id));
  const byTask = new Map<number, Array<{ id: number; name: string }>>();
  for (const p of people) {
    const list = byTask.get(p.taskId) ?? [];
    list.push({ id: p.id, name: p.name });
    byTask.set(p.taskId, list);
  }
  return rows.map((r) => ({ ...r, assignees: byTask.get(r.id) ?? [] }));
}

/** Top-level tasks ordered by start, else due, else last, then id; each followed by its subtasks. */
export function reportRows(tasks: ProjectTask[]) {
  const ids = new Set(tasks.map((t) => t.id));
  const top: ProjectTask[] = [];
  const subs = new Map<number, ProjectTask[]>();
  for (const t of tasks) {
    if (t.parentId !== null && ids.has(t.parentId)) {
      const list = subs.get(t.parentId) ?? [];
      list.push(t);
      subs.set(t.parentId, list);
    } else top.push(t);
  }
  const key = (t: ProjectTask) => t.startDate || t.dueDate || "9999";
  top.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : a.id - b.id));
  const out: Array<{
    title: string;
    status: string;
    start: string | null;
    due: string | null;
    level: 0 | 1;
    assignees: string[];
  }> = [];
  const push = (t: ProjectTask, level: 0 | 1) =>
    out.push({
      title: t.title,
      status: t.status,
      start: t.startDate,
      due: t.dueDate,
      level,
      assignees: t.assignees.map((a) => a.name),
    });
  for (const t of top) {
    push(t, 0);
    for (const s of subs.get(t.id) ?? []) push(s, 1);
  }
  return out;
}

/** The project-report payload (SPEC 11) and its download name. */
export async function reportPayload(row: LoadedProject) {
  const p = row.project;
  const settings = (await db.select().from(companySettings).where(eq(companySettings.id, 1)).limit(1))[0];
  const today = todayIst();
  const payload = {
    company: { name: settings?.name ?? "", website: settings?.website ?? "" },
    project: {
      name: p.name,
      client: row.companyName,
      type: p.projectType,
      status: p.status,
      start: p.startDate,
      target: p.targetDate,
      manager: row.managerName,
      description: p.description,
    },
    tasks: reportRows(await projectTasks(p.id)),
    today,
  };
  const safe = p.name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "project";
  return { payload, filename: `${safe}-report-${today}.pdf` };
}
