// Project business rules (SPEC 10, app.py L2296-2643): loading a visible project, form parsing
// that mirrors the Flask validation messages, and the report payload (SPEC 11).
import { seesOthers } from "@crm/shared/access";
import { PROJECT_DELIVERABLES_MAX, PROJECT_OPTION_MAX_LENGTH } from "@crm/shared/enums";
import {
  cleanValue,
  findField,
  findStage,
  missingFields,
  moveProblem,
  type Option,
  optionLabel,
  type RecordConfig,
  type StageTone,
  stageLabel,
} from "@crm/shared/records";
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
import { cleanCustom, projectConfig, taskConfig } from "../customize/service";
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
  const t = value.replace(/[₹,\s]/g, "");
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

/** The option meant, by key or name, or what was typed. */
function listed(options: Option[], text: string) {
  const same = (a: string) => a.toLowerCase() === text.toLowerCase();
  return (options.find((o) => o.key === text) ?? options.find((o) => !o.off && same(o.label)))?.key ?? text;
}
/** A type the company offers, or any other one typed; "" when blank or too long. */
export function parseType(value: string | null | undefined, options: Option[]): string {
  const t = (value ?? "").trim().replace(/\s+/g, " ");
  if (!t || t.length > PROJECT_OPTION_MAX_LENGTH) return "";
  return listed(options, t);
}

/** Everything a project says about itself, checked against the company's setup. */
export async function projectValues(
  tx: Tx,
  me: CurrentUser,
  config: RecordConfig,
  given: Partial<
    Record<"projectType" | "priority" | "startDate" | "targetDate" | "description", string | null>
  > & {
    deliverables?: string[] | null;
    budget?: number | string | null;
    custom?: Record<string, unknown>;
  },
  old: typeof projects.$inferSelect | null,
) {
  const options = (key: string) => findField(config, key)?.options ?? [];
  const projectType = parseType(given.projectType, options("projectType"));
  if (given.projectType?.trim() && !projectType)
    throw badRequest("Choose a project type.", { projectType: "Choose a shorter name." });
  const deliverables = parseDeliverables(given.deliverables, options("deliverables"));
  if (!deliverables) throw badRequest("Enter valid project deliverables.");
  const { budget, startDate, targetDate } = parseBudgetAndDates(given);
  const description = (given.description ?? "").trim();
  const priorityField = findField(config, "priority")!;
  let priority = old?.priority ?? "";
  if (!priorityField.hidden) {
    const r = cleanValue(priorityField, given.priority ?? null, old?.priority);
    if ("problem" in r) throw badRequest(r.problem, { priority: r.problem });
    priority = (r.value as string | null) ?? "";
  }
  const own = {
    projectType: projectType || null,
    deliverables,
    priority,
    startDate,
    targetDate,
    budget,
    description,
  };
  const custom = await cleanCustom(tx, config, given.custom, old?.custom, { me, type: "project" });
  const all: Record<string, unknown> = own;
  const missing = missingFields("project", config, (k) => (k in all ? all[k] : custom[k]), !old);
  const first = Object.values(missing)[0];
  if (first) throw badRequest(first, missing);
  return { ...own, custom };
}

/** Whether a project may go to this status. Only its owner and managers ever ask. */
export function checkProjectStatus(me: CurrentUser, config: RecordConfig, from: string, to: string) {
  if (from === to) return;
  if (!findStage(config, to)) throw badRequest("Choose a valid project status.");
  const problem = moveProblem(config, from, to, {
    manager: me.role === "manager",
    oversees: seesOthers(me.grants, "projects"),
  });
  if (problem) throw badRequest(problem);
}

/** Listed or custom deliverables, blanks and repeats dropped; undefined when one is too long or there are too many. */
export function parseDeliverables(
  values: readonly string[] | null | undefined,
  options: Option[],
): string[] | undefined {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values ?? []) {
    const t = raw.trim().replace(/\s+/g, " ");
    if (!t) continue;
    if (t.length > PROJECT_OPTION_MAX_LENGTH) return undefined;
    const item = listed(options, t);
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
  closedAs: string | null;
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
      closedAs: workTasks.closedAs,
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
    closedAs: string | null;
    start: string | null;
    due: string | null;
    level: 0 | 1;
    assignees: string[];
  }> = [];
  const push = (t: ProjectTask, level: 0 | 1) =>
    out.push({
      title: t.title,
      status: t.status,
      closedAs: t.closedAs,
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

const REPORT_COLOURS: Record<StageTone, string> = {
  neutral: "#A8B3C7",
  blue: "#2F5FA8",
  violet: "#7A5CE0",
  orange: "#C9762B",
  warning: "#E39A1E",
  danger: "#D8383E",
  success: "#2E9964",
};

/** The project-report payload (SPEC 11) and its download name. */
export async function reportPayload(row: LoadedProject) {
  const p = row.project;
  const settings = (await db.select().from(companySettings).where(eq(companySettings.id, 1)).limit(1))[0];
  const today = todayIst();
  const [config, tasks] = [await projectConfig(), await taskConfig()];
  const first = tasks.stages[0]!.key;
  const payload = {
    company: { name: settings?.name ?? "", website: settings?.website ?? "" },
    project: {
      name: p.name,
      client: row.companyName,
      type: p.projectType && optionLabel(findField(config, "projectType")?.options ?? [], p.projectType),
      status: stageLabel(config, p.status),
      start: p.startDate,
      target: p.targetDate,
      manager: row.managerName,
      description: p.description,
    },
    statuses: tasks.stages.map((s) => ({ label: s.label, colour: REPORT_COLOURS[s.tone] })),
    tasks: reportRows(await projectTasks(p.id)).map(({ closedAs, ...t }) => ({
      ...t,
      status: stageLabel(tasks, t.status),
      done: closedAs === "won",
      closed: closedAs !== null,
      // Anything past the first status has been begun.
      active: closedAs === null && t.status !== first,
    })),
    today,
  };
  const safe = p.name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "project";
  return { payload, filename: `${safe}-report-${today}.pdf` };
}
