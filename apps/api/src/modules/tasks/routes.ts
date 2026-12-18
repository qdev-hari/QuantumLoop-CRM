// Tasks API (app.py L4797-5685, SPEC 12). Every route answers 404 for a task the user cannot see.
import { TASK_FILE_MAX_BYTES, TASK_FILE_MAX_PER_TASK } from "@crm/shared/enums";
import {
  type CustomValues,
  caseNumber,
  cleanValue,
  closedAs,
  findField,
  findStage,
  firstStage,
  isBlank,
  missingFields,
  optionLabel,
  type RecordConfig,
  showValue,
} from "@crm/shared/records";
import {
  durationLabel,
  isIsoDate,
  isTime,
  istToDate,
  longDate,
  parseDuration,
  todayIst,
} from "@crm/shared/time";
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { db, type Tx } from "../../db/client";
import {
  borrowers,
  cases,
  companies,
  projects,
  users,
  workTaskEvents,
  workTaskFiles,
  workTaskLinks,
  workTasks,
  workTaskTags,
  workTaskTime,
} from "../../db/schema";
import { logActivity, logTaskEvent } from "../../lib/audit";
import { type CurrentUser, router } from "../../lib/context";
import { AppError, badRequest, forbidden, notFound } from "../../lib/errors";
import { istDate } from "../../lib/sqlx";
import { storage } from "../../lib/storage";
import { transaction } from "../../lib/tx";
import { idParam, optId, v } from "../../lib/validate";
import { assertAssignable, caseFor, mayWork, visibleCase, visibleCases } from "../cases/policy";
import { assertOpen } from "../cases/service";
import { caseConfig, cleanCustom, taskConfig } from "../customize/service";
import { dropFilesOf, tieFiles } from "../files/service";
import { markRead, notifyTaskComment } from "../notifications/service";
import { visibleProjects } from "../projects/policy";
import { fileKey, fileTaskFiles, folderForTask, freeStoredName, removeTaskFiles } from "./files";
import {
  dayMon,
  extensionOf,
  FULL_MONTHS,
  normalizeTags,
  parseLinkInput,
  periodRange,
  REPEAT_LABELS,
  scheduleLabel,
  TASK_FILE_KINDS,
  TIME_PERIODS,
  WEEKDAYS,
  wallMs,
  wallStamp,
} from "./logic";
import { canDeleteTask, visibleTasks } from "./policy";
import { assigneesOf, moveDates, needManage, needPart, noteTask, setAssignees, taskRules } from "./rules";
import {
  finishedSecondsByTask,
  getVisibleTask,
  noteOnProject,
  publishTaskChange,
  publishTimer,
  runningTimer,
  setTaskStatus,
  stopRunningTimer,
  taskItems,
} from "./service";

/** A priority the company offers, or the one the task has. Hidden: it keeps what it had. */
function cleanPriority(config: RecordConfig, raw: string | null | undefined, had: string | null) {
  const f = findField(config, "priority");
  if (!f || f.hidden) return had;
  const r = cleanValue(f, raw ?? null, had);
  if ("problem" in r) throw badRequest("Choose a valid status and priority.", { priority: r.problem });
  return r.value as string | null;
}
const nullableText = z.string().nullable().optional();

const createSchema = z.object({
  title: z.string().nullish(),
  status: z.string().nullish(),
  dueDate: z.string().nullish(),
  parentId: optId,
  projectId: optId,
  caseId: optId,
  custom: z.record(z.string(), z.unknown()).optional(),
  priority: z.string().nullish(),
  description: z.string().nullish(),
  assigneeIds: z.array(z.coerce.number().int()).max(500).default([]),
});
/** Why, where the rules ask for it (rules.ts). */
const reasonField = z
  .string()
  .max(1000)
  .default("")
  .transform((s) => s.trim().slice(0, 500));

const patchSchema = z.object({
  title: z.string().optional(),
  description: nullableText,
  status: z.string().optional(),
  priority: nullableText,
  startDate: nullableText,
  dueDate: nullableText,
  startTime: nullableText,
  dueTime: nullableText,
  estimate: nullableText,
  repeat: nullableText,
  assigneeIds: z.array(z.coerce.number().int()).max(500).optional(),
  tags: z.union([z.string(), z.array(z.string())]).optional(),
  projectId: z.union([z.number().int(), z.string()]).nullable().optional(),
  caseId: z.number().int().positive().nullable().optional(),
  custom: z.record(z.string(), z.unknown()).optional(),
  reason: reasonField,
});

const datesSchema = z.object({
  reason: reasonField,
  startAt: z.string().nullish(),
  endAt: z.string().nullish(),
  startDate: z.string().nullish(),
  dueDate: z.string().nullish(),
});

/** _clock: "HH:MM" or null when empty; throws on anything else. */
function clock(value: string | null | undefined) {
  const text = (value ?? "").trim().slice(0, 5);
  if (!text) return null;
  if (!isTime(text)) throw badRequest("Enter a valid start date and due date.");
  return text;
}

function day(value: string | null | undefined, message: string) {
  const text = (value ?? "").trim();
  if (!text) return null;
  if (!isIsoDate(text)) throw badRequest(message);
  return text;
}

async function isVisibleProject(
  user: { id: number; role: "manager" | "telecaller" | "field_sales" },
  projectId: number,
) {
  const rows = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), visibleProjects(user)))
    .limit(1);
  return rows.length > 0;
}

/** One line for each of the company's own fields that changed. */
async function logCustom(
  tx: Tx,
  config: RecordConfig,
  old: CustomValues,
  now: CustomValues,
  log: (text: string) => Promise<void>,
) {
  for (const f of config.fields) {
    if (f.builtIn || JSON.stringify(old[f.key] ?? null) === JSON.stringify(now[f.key] ?? null)) continue;
    const value = now[f.key] ?? null;
    const name =
      f.type === "person" && value
        ? (
            await tx
              .select({ name: users.name })
              .from(users)
              .where(eq(users.id, Number(value)))
          )[0]?.name
        : undefined;
    const shown = showValue(f, value, () => name);
    await log(shown ? `set ${f.label} to ${shown.slice(0, 200)}` : `cleared ${f.label}`);
  }
}

/** A case this person works on, that is still open. */
async function linkable(tx: Tx, me: CurrentUser, caseId: number) {
  const row = await visibleCase(tx, me, caseId);
  if (!me.modules.includes("cases") || !(await mayWork(tx, me, caseId)))
    throw badRequest("Choose a case you work on.");
  assertOpen(await caseConfig(tx), row);
}

function contentDisposition(kind: "inline" | "attachment", name: string) {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

async function caseName(me: CurrentUser, caseId: number) {
  if (!me.modules.includes("cases")) return null;
  const [row] = await db
    .select({ id: cases.id, borrowerName: borrowers.name })
    .from(cases)
    .innerJoin(borrowers, eq(borrowers.id, cases.borrowerId))
    .where(and(eq(cases.id, caseId), visibleCases(me)));
  return row ?? null;
}

const MAX_UPLOAD = 32 * 1024 * 1024;

export const tasksRoutes = router()
  // ---- views ----
  .get("/", async (c) => {
    const user = c.get("user");
    return c.json({ items: await taskItems(visibleTasks(user)), today: todayIst() });
  })

  .get("/timer", async (c) => c.json({ running: await runningTimer(db, c.get("user").id) }))

  .get(
    "/time-report",
    v(
      "query",
      z.object({
        period: z.string().optional(),
        assignee: z.string().optional(),
        project: z.string().optional(),
      }),
    ),
    async (c) => {
      const user = c.get("user");
      const q = c.req.valid("query");
      const period = TIME_PERIODS.some(([k]) => k === q.period) ? q.period! : "week";
      const today = todayIst();
      const [first, last] = periodRange(period, today);
      const a = q.assignee ?? "";
      const person =
        user.role !== "manager" ? user.id : a === "me" ? user.id : /^\d+$/.test(a) ? Number(a) : null;
      const projectFilter = /^\d+$/.test(q.project ?? "") ? Number(q.project) : null;

      const tasks = new Map(
        (
          await db
            .select({
              id: workTasks.id,
              title: workTasks.title,
              projectId: workTasks.projectId,
              projectName: projects.name,
              companyName: companies.name,
              estimateMinutes: workTasks.estimateMinutes,
            })
            .from(workTasks)
            .leftJoin(projects, eq(projects.id, workTasks.projectId))
            .leftJoin(companies, eq(companies.id, projects.companyId))
            .where(visibleTasks(user))
        ).map((t) => [t.id, t]),
      );
      const ever = await finishedSecondsByTask();
      const rows = await db
        .select({
          id: workTaskTime.id,
          taskId: workTaskTime.taskId,
          userId: workTaskTime.userId,
          userName: users.name,
          startedAt: workTaskTime.startedAt,
          seconds: workTaskTime.seconds,
        })
        .from(workTaskTime)
        .leftJoin(users, eq(users.id, workTaskTime.userId))
        .where(
          and(
            sql`${workTaskTime.endedAt} IS NOT NULL`,
            sql`${istDate(workTaskTime.startedAt)} BETWEEN ${first}::date AND ${last}::date`,
          ),
        )
        .orderBy(desc(workTaskTime.startedAt), desc(workTaskTime.id));

      const people = new Map<string, number>();
      const byProject = new Map<string, number>();
      const byClient = new Map<string, number>();
      const byTask = new Map<number, number>();
      const days: Array<{
        day: string;
        label: string;
        seconds: number;
        entries: Array<{
          id: number;
          userId: number | null;
          who: string;
          taskId: number;
          title: string;
          project: string;
          seconds: number;
        }>;
      }> = [];
      let total = 0;
      const add = (m: Map<string, number>, k: string, s: number) => m.set(k, (m.get(k) ?? 0) + s);
      for (const row of rows) {
        const task = tasks.get(row.taskId);
        if (!task || (person && row.userId !== person) || (projectFilter && task.projectId !== projectFilter))
          continue;
        const who = row.userName ?? "Former user";
        const hasProject = task.projectId !== null && task.projectName !== null;
        const project = hasProject ? task.projectName! : "No project";
        const client = hasProject ? task.companyName || "Internal" : "No project";
        total += row.seconds;
        add(people, who, row.seconds);
        add(byProject, project, row.seconds);
        add(byClient, client, row.seconds);
        byTask.set(task.id, (byTask.get(task.id) ?? 0) + row.seconds);
        const iso = todayIst(row.startedAt);
        const wall = new Date(wallMs(iso));
        const label = `${WEEKDAYS[wall.getUTCDay()]}, ${wall.getUTCDate()} ${FULL_MONTHS[wall.getUTCMonth()]}`;
        if (!days.length || days[days.length - 1]!.day !== iso)
          days.push({ day: iso, label, seconds: 0, entries: [] });
        const d = days[days.length - 1]!;
        d.seconds += row.seconds;
        d.entries.push({
          id: row.id,
          userId: row.userId,
          who,
          taskId: task.id,
          title: task.title,
          project,
          seconds: row.seconds,
        });
      }
      const ranked = (m: Map<string, number>) => {
        const topValue = Math.max(0, ...m.values());
        return [...m.entries()]
          .sort((x, y) => y[1] - x[1])
          .map(([name, seconds]) => ({
            name,
            seconds,
            share: topValue ? Math.round((100 * seconds) / topValue) : 0,
          }));
      };
      const taskRows = [...byTask.entries()]
        .sort((x, y) => y[1] - x[1])
        .map(([id, seconds]) => {
          const t = tasks.get(id)!;
          const estimate = (t.estimateMinutes ?? 0) * 60;
          const all = ever.get(id) ?? 0;
          return {
            id,
            title: t.title,
            project: t.projectId && t.projectName !== null ? { id: t.projectId, name: t.projectName } : null,
            seconds,
            everSeconds: all,
            estimateMinutes: t.estimateMinutes,
            over: !!estimate && all > estimate,
          };
        });
      return c.json({
        period,
        first,
        last,
        totalSeconds: total,
        ownOnly: user.role !== "manager",
        person,
        people: ranked(people),
        projects: ranked(byProject),
        clients: ranked(byClient),
        tasks: taskRows,
        days,
      });
    },
  )

  // ---- create ----
  .post("/", v("json", createSchema), async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");
    const title = (body.title ?? "").trim();
    const id = await transaction(async (tx) => {
      const config = await taskConfig(tx);
      const status = body.status || firstStage(config);
      const ends = closedAs(config, status);
      let projectId = body.projectId;
      const parentId = body.parentId;
      let caseId = body.caseId ?? null;
      if (parentId) {
        const parent = await getVisibleTask(tx, user, parentId);
        if (parent.parentId) throw badRequest("A subtask cannot have subtasks of its own.");
        needPart(await taskRules(tx, user, parent));
        projectId = parent.projectId; // a subtask always belongs to its parent's project
        caseId = parent.caseId; // and is about the same case
      } else if (projectId && !(await isVisibleProject(user, projectId))) {
        throw badRequest("Choose a project you can see.");
      }
      if (caseId && !parentId) {
        if (projectId) throw badRequest("Link a task to a project or to a case, not both.");
        await linkable(tx, user, caseId);
      }
      const priority = cleanPriority(config, body.priority, null);
      if (!title || title.length > 200 || !findStage(config, status))
        throw badRequest("Enter a task name of up to 200 characters.");
      // Giving up or cancelling needs a reason, so nothing starts there.
      if (ends && ends !== "won") throw badRequest("Choose another status to start with.");
      const dueDate = day(body.dueDate, "Enter a valid due date.");
      const description = body.description?.trim().slice(0, 20000) || null;
      const custom = await cleanCustom(tx, config, body.custom, {}, { me: user, type: "task" });
      if (!parentId) {
        const known: Record<string, unknown> = { priority, dueDate, description };
        const missing = missingFields("task", config, (k) => known[k] ?? custom[k], true);
        const first = Object.values(missing)[0];
        if (first) throw badRequest(first, missing);
      }
      const [row] = await tx
        .insert(workTasks)
        .values({
          parentId: parentId ?? null,
          projectId: projectId ?? null,
          title,
          status,
          dueDate,
          caseId,
          priority,
          description,
          custom,
          closedAs: ends,
          createdBy: user.id,
          completedAt: ends ? new Date() : null,
        })
        .returning();
      const newId = row!.id;
      await noteOnProject(tx, user, projectId ?? null, "Task added", title);
      await tieFiles(tx, "task", newId, config, custom);
      await logTaskEvent(tx, user, newId, "created this task");
      if (parentId) await logTaskEvent(tx, user, parentId, `added subtask ${title}`);
      await logActivity(
        tx,
        user,
        "Created task",
        "task",
        newId,
        caseId ? `Task on ${caseNumber(caseId)}` : title,
      );
      if (caseId) await noteTask(tx, user, row!, "Task Added", dueDate ? `due ${longDate(dueDate)}` : "");
      if (body.assigneeIds.length)
        await setAssignees(tx, user, row!, body.assigneeIds, await taskRules(tx, user, row!), "");
      publishTaskChange(newId, parentId);
      return newId;
    });
    const [task] = await taskItems(eq(workTasks.id, id));
    return c.json({ task: task! });
  })

  // ---- timer (static paths before /:id) ----
  .post("/timer/stop", async (c) => {
    const user = c.get("user");
    const timer = await transaction(async (tx) => {
      const stopped = await stopRunningTimer(tx, user);
      if (stopped) {
        publishTimer(user.id, null);
        publishTaskChange(stopped.taskId);
      }
      return stopped;
    });
    return c.json({ stopped: timer, running: null });
  })

  // ---- files ----
  .get("/files/:id", v("param", idParam), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const [row] = await db.select().from(workTaskFiles).where(eq(workTaskFiles.id, id));
    if (!row) throw notFound("That file is not available.");
    await getVisibleTask(db, user, row.taskId);
    let exists = false;
    try {
      exists = storage.exists(fileKey(row.storedName));
    } catch {
      exists = false;
    }
    if (!exists) throw notFound("That file is not available.");
    const [mime, kind] = TASK_FILE_KINDS[extensionOf(row.storedName)] ?? ["application/octet-stream", "File"];
    // Only images and PDFs open in the browser; everything else downloads.
    const inline = (kind === "Image" || kind === "PDF") && c.req.query("download") === undefined;
    return new Response(storage.file(fileKey(row.storedName)), {
      headers: {
        "Content-Type": mime,
        "Content-Disposition": contentDisposition(inline ? "inline" : "attachment", row.originalName),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, max-age=3600",
      },
    });
  })

  .delete("/files/:id", v("param", idParam), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const stored = await transaction(async (tx) => {
      const [row] = await tx.select().from(workTaskFiles).where(eq(workTaskFiles.id, id));
      if (!row) throw notFound("That file is not available.");
      const task = await getVisibleTask(tx, user, row.taskId);
      if (user.role !== "manager" && user.id !== row.userId && user.id !== task.createdBy)
        throw forbidden(
          "Only a manager, the task's creator or the person who attached a file can remove it.",
        );
      await tx.delete(workTaskFiles).where(eq(workTaskFiles.id, id));
      await logTaskEvent(tx, user, task.id, `removed attachment ${row.originalName}`);
      publishTaskChange(task.id);
      return row.storedName;
    });
    await removeTaskFiles([stored]);
    return c.json({ ok: true });
  })

  // ---- links ----
  .delete("/links/:id", v("param", idParam), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    await transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(workTaskLinks)
        .where(and(eq(workTaskLinks.id, id), isNull(workTaskLinks.removedAt)));
      if (!row) throw notFound("That link is not on the task.");
      await getVisibleTask(tx, user, row.taskId);
      await tx.update(workTaskLinks).set({ removedAt: new Date() }).where(eq(workTaskLinks.id, id));
      await logTaskEvent(tx, user, row.taskId, `removed link ${row.label.slice(0, 120)}`);
      publishTaskChange(row.taskId);
    });
    return c.json({ ok: true });
  })

  // ---- time entries ----
  .delete("/time/:id", v("param", idParam), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    await transaction(async (tx) => {
      const [entry] = await tx.select().from(workTaskTime).where(eq(workTaskTime.id, id));
      if (!entry) throw notFound("That time entry is not available.");
      await getVisibleTask(tx, user, entry.taskId);
      if (entry.endedAt === null || (user.role !== "manager" && entry.userId !== user.id))
        throw forbidden("Only a manager or the person who tracked it can remove a finished time entry.");
      await tx.delete(workTaskTime).where(eq(workTaskTime.id, id));
      await logTaskEvent(tx, user, entry.taskId, `removed a time entry of ${durationLabel(entry.seconds)}`);
      publishTaskChange(entry.taskId);
    });
    return c.json({ ok: true });
  })

  // ---- one task ----
  // Opening a task clears its notifications for this user. A separate call from GET /:id, so that
  // hover-preloading a task does not mark anything read.
  .post("/:id/seen", v("param", idParam), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    await getVisibleTask(db, user, id);
    await transaction(async (tx) => markRead(tx, user.id, { taskId: id }));
    return c.json({ ok: true });
  })
  .get("/:id", v("param", idParam), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const row = await getVisibleTask(db, user, id);
    const rules = await taskRules(db, user, row);
    // The borrower's name is only for people the case itself is open to.
    const about = row.caseId ? await caseName(user, row.caseId) : null;
    const [items, subtasks, parentRow, events, files, links, time, mine] = await Promise.all([
      taskItems(eq(workTasks.id, id)),
      taskItems(eq(workTasks.parentId, id)),
      row.parentId
        ? db
            .select({ id: workTasks.id, title: workTasks.title })
            .from(workTasks)
            .where(eq(workTasks.id, row.parentId))
        : Promise.resolve([]),
      db
        .select({
          id: workTaskEvents.id,
          kind: workTaskEvents.kind,
          body: workTaskEvents.body,
          userId: workTaskEvents.userId,
          userName: users.name,
          createdAt: workTaskEvents.createdAt,
        })
        .from(workTaskEvents)
        .leftJoin(users, eq(users.id, workTaskEvents.userId))
        .where(eq(workTaskEvents.taskId, id))
        .orderBy(asc(workTaskEvents.id)),
      db
        .select({
          id: workTaskFiles.id,
          name: workTaskFiles.originalName,
          storedName: workTaskFiles.storedName,
          size: workTaskFiles.size,
          userId: workTaskFiles.userId,
          by: users.name,
          createdAt: workTaskFiles.createdAt,
        })
        .from(workTaskFiles)
        .leftJoin(users, eq(users.id, workTaskFiles.userId))
        .where(eq(workTaskFiles.taskId, id))
        .orderBy(asc(workTaskFiles.id)),
      db
        .select({ id: workTaskLinks.id, url: workTaskLinks.url, label: workTaskLinks.label })
        .from(workTaskLinks)
        .where(and(eq(workTaskLinks.taskId, id), isNull(workTaskLinks.removedAt)))
        .orderBy(asc(workTaskLinks.id)),
      db
        .select({
          id: workTaskTime.id,
          userId: workTaskTime.userId,
          user: users.name,
          startedAt: workTaskTime.startedAt,
          endedAt: workTaskTime.endedAt,
          seconds: workTaskTime.seconds,
        })
        .from(workTaskTime)
        .leftJoin(users, eq(users.id, workTaskTime.userId))
        .where(eq(workTaskTime.taskId, id))
        .orderBy(desc(workTaskTime.id)),
      runningTimer(db, user.id),
    ]);
    let totalSeconds = 0;
    let running: { startedAt: string } | null = null;
    const entries: Array<{
      id: number;
      userId: number | null;
      user: string;
      day: string;
      startedAt: string;
      seconds: number;
      live: boolean;
      canRemove: boolean;
    }> = [];
    for (const e of time) {
      const live = e.endedAt === null;
      if (live && e.userId === null) continue; // a timer left running by a removed account
      if (live && e.userId === user.id) running = { startedAt: e.startedAt.toISOString() };
      if (!live) totalSeconds += e.seconds;
      entries.push({
        id: e.id,
        userId: e.userId,
        user: e.user ?? "Former user",
        day: todayIst(e.startedAt),
        startedAt: e.startedAt.toISOString(),
        seconds: live ? Math.max(0, Math.floor((Date.now() - e.startedAt.getTime()) / 1000)) : e.seconds,
        live,
        canRemove: !live && (user.role === "manager" || e.userId === user.id),
      });
    }
    return c.json({
      task: { ...items[0]!, description: row.description ?? "", nextTaskId: row.nextTaskId },
      parent: parentRow[0] ?? null,
      subtasks,
      events,
      files: files.map(({ storedName, userId, by, ...f }) => {
        const ext = extensionOf(storedName);
        const kind = TASK_FILE_KINDS[ext]?.[1] ?? "File";
        return {
          ...f,
          by: by ?? "Former user",
          kind,
          extension: ext.replace(/^\./, "").toUpperCase(),
          isImage: kind === "Image",
          canRemove: user.role === "manager" || user.id === userId || user.id === row.createdBy,
        };
      }),
      links,
      time: {
        entries: entries.slice(0, 30),
        totalSeconds,
        running,
        elsewhere: mine && mine.taskId !== id ? mine : null,
      },
      canDelete: canDeleteTask(user, row),
      about,
      rules,
      today: todayIst(),
    });
  })

  .patch("/:id", v("param", idParam), v("json", patchSchema), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const refile = await transaction(async (tx) => {
      const task = await getVisibleTask(tx, user, id);
      const rules = await taskRules(tx, user, task);
      needPart(rules);
      const { reason } = body;
      // C12: only the fields sent change; the rest keep their saved values.
      const title = body.title !== undefined ? body.title.trim() : task.title;
      if (!title || title.length > 200) throw badRequest("Enter a task name of up to 200 characters.");
      const config = await taskConfig(tx);
      const status = body.status ?? task.status;
      if (status !== task.status && !findStage(config, status))
        throw badRequest("Choose a valid status and priority.");
      const priority =
        body.priority !== undefined ? cleanPriority(config, body.priority, task.priority) : task.priority;
      const dateError = "Enter a valid start date and due date.";
      const start = body.startDate !== undefined ? day(body.startDate, dateError) : task.startDate;
      const due = body.dueDate !== undefined ? day(body.dueDate, dateError) : task.dueDate;
      let startTime = body.startTime !== undefined ? clock(body.startTime) : task.startTime;
      let dueTime = body.dueTime !== undefined ? clock(body.dueTime) : task.dueTime;
      if (start && due && due < start) throw badRequest("Choose a due date on or after the start date.");
      startTime = start ? startTime : null;
      dueTime = due ? dueTime : null;
      if (start && start === due && startTime && dueTime && dueTime <= startTime)
        throw badRequest("Choose a due time after the start time.");
      let estimate = task.estimateMinutes;
      if (body.estimate !== undefined) {
        const text = (body.estimate ?? "").trim();
        estimate = text ? parseDuration(text) : null;
        if (text && estimate === null)
          throw badRequest("Enter the estimate as hours and minutes, like 2h 30m.");
      }
      const repeat = body.repeat !== undefined ? (body.repeat ?? "").trim() : (task.repeat ?? "");
      if (!(repeat in REPEAT_LABELS)) throw badRequest("Choose how often the task repeats.");
      const description =
        body.description !== undefined
          ? (body.description ?? "").trim().slice(0, 20000)
          : (task.description ?? "");

      const log = (text: string) => logTaskEvent(tx, user, id, text);
      const custom = await cleanCustom(tx, config, body.custom, task.custom, { me: user, type: "task" });
      // Only what this save empties: an old task without a field that became required can still be edited.
      const now: Record<string, unknown> = { priority, dueDate: due, description };
      const was: Record<string, unknown> = { ...task.custom, ...task };
      const missing = missingFields(
        "task",
        config,
        (k) => {
          const value = k in now ? now[k] : custom[k];
          return isBlank(value) && isBlank(was[k]) ? "-" : value;
        },
        false,
      );
      if (!task.parentId && Object.keys(missing).length)
        throw badRequest(Object.values(missing)[0]!, missing);
      await logCustom(tx, config, task.custom, custom, log);
      if (priority !== task.priority) needManage(rules, "change its priority");
      const moved = await moveDates(
        tx,
        user,
        task,
        { startDate: start, startTime, dueDate: due, dueTime },
        rules,
        reason,
      );
      if (title !== task.title) await log(`renamed this task to ${title}`);
      if (description !== (task.description ?? "")) await log("updated the description");
      if (priority !== task.priority)
        await log(
          priority
            ? `set priority to ${optionLabel(findField(config, "priority")?.options ?? [], priority)}`
            : "cleared the priority",
        );
      if (start !== task.startDate)
        await log(start ? `set start date to ${start}` : "cleared the start date");
      if (due !== task.dueDate) await log(due ? `set due date to ${due}` : "cleared the due date");
      if (repeat !== (task.repeat ?? ""))
        await log(
          repeat
            ? `set this task to repeat ${REPEAT_LABELS[repeat]!.toLowerCase()}`
            : "stopped this task repeating",
        );
      if (estimate !== task.estimateMinutes)
        await log(estimate ? `set the estimate to ${durationLabel(estimate * 60)}` : "cleared the estimate");
      if (
        (startTime !== task.startTime || dueTime !== task.dueTime) &&
        start === task.startDate &&
        due === task.dueDate
      )
        await log(`set the time to ${scheduleLabel(start, startTime, due, dueTime)}`);

      if (body.assigneeIds !== undefined)
        await setAssignees(tx, user, { ...task, title, dueDate: due }, body.assigneeIds, rules, reason);

      let caseId = task.caseId;
      if (body.caseId !== undefined && !task.parentId && body.caseId !== task.caseId) {
        caseId = body.caseId;
        if (task.caseId) needManage(rules, "unlink it from its case");
        if (caseId) {
          await linkable(tx, user, caseId);
          // Linking opens the case to whoever has the task, so it is checked as if it were given to them now.
          for (const p of await assigneesOf(tx, id))
            if (p.id !== user.id) {
              await caseFor(tx, user, caseId, "cases.manage");
              await assertAssignable(tx, user, p.id);
            }
          if (task.projectId && body.projectId === undefined)
            throw badRequest("Take this task out of its project first.");
        }
        await tx
          .update(workTasks)
          .set({ caseId })
          .where(or(eq(workTasks.id, id), eq(workTasks.parentId, id)));
        await log(caseId ? `linked this task to ${caseNumber(caseId)}` : "unlinked this task from its case");
        if (task.caseId) await noteTask(tx, user, task, "Task Unlinked", "");
        if (caseId)
          await noteTask(tx, user, { id, title, caseId }, "Task Added", due ? `due ${longDate(due)}` : "");
      }

      if (body.tags !== undefined) {
        const newTags = normalizeTags(body.tags);
        const oldTags = (
          await tx.select({ tag: workTaskTags.tag }).from(workTaskTags).where(eq(workTaskTags.taskId, id))
        ).map((r) => r.tag);
        for (const tag of newTags) {
          if (oldTags.includes(tag)) continue;
          await tx.insert(workTaskTags).values({ taskId: id, tag });
          await log(`added tag ${tag}`);
        }
        for (const tag of oldTags) {
          if (newTags.includes(tag)) continue;
          await tx.delete(workTaskTags).where(and(eq(workTaskTags.taskId, id), eq(workTaskTags.tag, tag)));
          await log(`removed tag ${tag}`);
        }
      }

      let projectChanged = false;
      if (body.projectId !== undefined && !task.parentId) {
        const raw = body.projectId === null || body.projectId === "" ? null : Number(body.projectId);
        let wanted = raw && Number.isInteger(raw) && raw > 0 ? raw : null;
        // A project you cannot see is ignored.
        if (wanted && wanted !== task.projectId && !(await isVisibleProject(user, wanted)))
          wanted = task.projectId;
        const [projectRow] = wanted
          ? await tx
              .select({ id: projects.id, name: projects.name })
              .from(projects)
              .where(eq(projects.id, wanted))
          : [];
        const next = projectRow?.id ?? null;
        if (next && caseId) throw badRequest("Link a task to a project or to a case, not both.");
        if (next !== task.projectId) {
          projectChanged = true;
          await tx
            .update(workTasks)
            .set({ projectId: next })
            .where(or(eq(workTasks.id, id), eq(workTasks.parentId, id)));
          await log(
            projectRow
              ? `moved this task to project ${projectRow.name}`
              : "removed this task from its project",
          );
          await noteOnProject(tx, user, task.projectId, "Task removed", title);
          await noteOnProject(tx, user, next, "Task added", title);
        }
      }

      await tx
        .update(workTasks)
        .set({
          title,
          description,
          priority,
          startDate: start,
          startTime,
          dueDate: due,
          dueTime,
          estimateMinutes: estimate,
          repeat: repeat || null,
          custom,
          ...moved,
          updatedAt: new Date(),
        })
        .where(eq(workTasks.id, id));
      if (body.custom) await tieFiles(tx, "task", id, config, custom);
      if (body.status !== undefined) {
        // C12: the status side effects see the values just saved.
        const [saved] = await tx.select().from(workTasks).where(eq(workTasks.id, id));
        await setTaskStatus(tx, user, saved!, status, reason);
      }
      publishTaskChange(id, task.parentId, task.nextTaskId);
      return title !== task.title || projectChanged;
    });
    // A new title or project means a new folder for this task's files and its subtasks' files.
    if (refile) {
      const ids = await db
        .select({ id: workTasks.id })
        .from(workTasks)
        .where(or(eq(workTasks.id, id), eq(workTasks.parentId, id)));
      await fileTaskFiles(ids.map((r) => r.id));
    }
    const [task] = await taskItems(eq(workTasks.id, id));
    return c.json({ task: task! });
  })

  .post(
    "/:id/status",
    v("param", idParam),
    v("json", z.object({ status: z.string().nullish(), reason: reasonField })),
    async (c) => {
      const user = c.get("user");
      const { id } = c.req.valid("param");
      const { status, reason } = c.req.valid("json");
      await transaction(async (tx) => {
        const task = await getVisibleTask(tx, user, id);
        if (!status) throw badRequest("Choose a valid status.");
        await setTaskStatus(tx, user, task, status, reason);
        publishTaskChange(id, task.parentId);
      });
      const [task] = await taskItems(eq(workTasks.id, id));
      return c.json({ task: task! });
    },
  )

  .post("/:id/dates", v("param", idParam), v("json", datesSchema), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const saved = await transaction(async (tx) => {
      const task = await getVisibleTask(tx, user, id);
      let start: string | null;
      let due: string | null;
      let startTime = task.startTime;
      let dueTime = task.dueTime;
      if (body.startAt || body.endAt) {
        const parse = (v: string | null | undefined) => {
          const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec((v ?? "").trim());
          if (!m || !isIsoDate(m[1]) || !isTime(m[2])) throw badRequest("Enter valid dates.");
          return wallMs(m[1]!, m[2]!);
        };
        const begin = parse(body.startAt);
        const finish = parse(body.endAt);
        if (finish <= begin) throw badRequest("The end must be after the start.");
        // Midnight is stored as "no time": a day that starts at 0:00 or ends at 24:00 is just that day.
        const b = wallStamp(begin);
        const f = wallStamp(finish);
        start = b.slice(0, 10);
        startTime = b.slice(11) === "00:00" ? null : b.slice(11);
        if (f.slice(11) !== "00:00") {
          due = f.slice(0, 10);
          dueTime = f.slice(11);
        } else {
          due = wallStamp(finish - 86_400_000).slice(0, 10);
          dueTime = null;
        }
      } else {
        start = day(body.startDate, "Enter valid dates.");
        due = day(body.dueDate, "Enter valid dates.");
        if (start && due && due < start) throw badRequest("Choose a due date on or after the start date.");
        startTime = start ? startTime : null;
        dueTime = due ? dueTime : null;
        if (start && start === due && startTime && dueTime && dueTime <= startTime)
          startTime = dueTime = null; // squeezed onto one day
      }
      if (
        start !== task.startDate ||
        startTime !== task.startTime ||
        due !== task.dueDate ||
        dueTime !== task.dueTime
      ) {
        const next = { startDate: start, startTime, dueDate: due, dueTime };
        const moved = await moveDates(tx, user, task, next, await taskRules(tx, user, task), body.reason);
        await logTaskEvent(
          tx,
          user,
          id,
          start || due
            ? `scheduled this task for ${scheduleLabel(start, startTime, due, dueTime)}`
            : "took this task off the schedule",
        );
        await tx
          .update(workTasks)
          .set({ ...next, ...moved, updatedAt: new Date() })
          .where(eq(workTasks.id, id));
        publishTaskChange(id, task.parentId);
      }
      return { startDate: start, startTime, dueDate: due, dueTime };
    });
    return c.json(saved);
  })

  .post(
    "/:id/comments",
    v("param", idParam),
    v("json", z.object({ body: z.string().nullish() })),
    async (c) => {
      const user = c.get("user");
      const { id } = c.req.valid("param");
      const text = (c.req.valid("json").body ?? "").trim().slice(0, 5000);
      await transaction(async (tx) => {
        const task = await getVisibleTask(tx, user, id);
        if (!text) throw badRequest("Write a comment first.");
        await logTaskEvent(tx, user, id, text, "comment");
        await notifyTaskComment(tx, user, task, text);
        publishTaskChange(id);
      });
      return c.json({ ok: true });
    },
  )

  .delete("/:id", v("param", idParam), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const { stored, parentId } = await transaction(async (tx) => {
      const task = await getVisibleTask(tx, user, id);
      if (!canDeleteTask(user, task))
        throw forbidden("Only a manager or the person who created a task can delete it.");
      const subIds = (
        await tx.select({ id: workTasks.id }).from(workTasks).where(eq(workTasks.parentId, id))
      ).map((r) => r.id);
      const files = await tx
        .select({ storedName: workTaskFiles.storedName })
        .from(workTaskFiles)
        .where(inArray(workTaskFiles.taskId, [id, ...subIds]));
      // Its subtasks go with it, so their files do too.
      await dropFilesOf(tx, "task", [id, ...subIds]);
      await tx.delete(workTasks).where(eq(workTasks.id, id));
      await logActivity(tx, user, "Deleted task", "task", id, task.title);
      publishTaskChange(id, task.parentId, ...subIds);
      return { stored: files.map((f) => f.storedName), parentId: task.parentId };
    });
    await removeTaskFiles(stored);
    return c.json({ ok: true, parentId, message: `${(await taskConfig()).names.one} deleted.` });
  })

  .post(
    "/:id/files",
    bodyLimit({
      maxSize: MAX_UPLOAD,
      onError: () => {
        throw new AppError(413, "That upload is too large. Add fewer or smaller files.");
      },
    }),
    v("param", idParam),
    async (c) => {
      const user = c.get("user");
      const { id } = c.req.valid("param");
      const task = await getVisibleTask(db, user, id);
      const folder = (await folderForTask(task.id))!;
      const [{ have }] = (await db
        .select({ have: sql<number>`count(*)::int` })
        .from(workTaskFiles)
        .where(eq(workTaskFiles.taskId, id))) as [{ have: number }];
      const form = await c.req.formData();
      const problems: string[] = [];
      const written: Array<{ name: string; stored: string; size: number }> = [];
      const reserved = new Set<string>();
      const maxMb = TASK_FILE_MAX_BYTES / (1024 * 1024);
      for (const upload of form.getAll("files")) {
        if (!(upload instanceof File)) continue;
        const raw = (upload.name || "").replace(/\\/g, "/");
        const name = Array.from(raw.slice(raw.lastIndexOf("/") + 1).trim())
          .slice(0, 150)
          .join("");
        if (!name) continue;
        const ext = extensionOf(name);
        if (!TASK_FILE_KINDS[ext]) {
          problems.push(`${name}: this file type is not supported.`);
          continue;
        }
        if (have + written.length >= TASK_FILE_MAX_PER_TASK) {
          problems.push(`${name}: a task can hold up to ${TASK_FILE_MAX_PER_TASK} attachments.`);
          continue;
        }
        if (!upload.size) {
          problems.push(`${name}: the file is empty.`);
          continue;
        }
        if (upload.size > TASK_FILE_MAX_BYTES) {
          problems.push(`${name}: files can be up to ${maxMb} MB.`);
          continue;
        }
        const stored = await freeStoredName(folder, name, ext, null, reserved);
        try {
          await storage.put(fileKey(stored), await upload.arrayBuffer());
        } catch {
          problems.push(`${name}: the file could not be saved.`);
          continue;
        }
        reserved.add(stored.toLowerCase());
        written.push({ name, stored, size: upload.size });
      }
      if (written.length) {
        try {
          await transaction(async (tx) => {
            for (const f of written) {
              await tx.insert(workTaskFiles).values({
                taskId: id,
                userId: user.id,
                originalName: f.name,
                storedName: f.stored,
                size: f.size,
              });
              await logTaskEvent(tx, user, id, `attached ${f.name}`);
            }
            await tx.update(workTasks).set({ updatedAt: new Date() }).where(eq(workTasks.id, id));
            publishTaskChange(id);
          });
        } catch (err) {
          await removeTaskFiles(written.map((f) => f.stored)); // nothing on disk without its row
          throw err;
        }
      }
      return c.json({ saved: written.length, problems });
    },
  )

  .post("/:id/links", v("param", idParam), v("json", z.object({ url: z.string().nullish() })), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const typed = c.req.valid("json").url ?? "";
    const added = await transaction(async (tx) => {
      await getVisibleTask(tx, user, id);
      let count = 0;
      for (const { href, shown } of parseLinkInput(typed)) {
        const [row] = await tx
          .select({ id: workTaskLinks.id, removedAt: workTaskLinks.removedAt })
          .from(workTaskLinks)
          .where(and(eq(workTaskLinks.taskId, id), eq(workTaskLinks.url, href)));
        if (!row) {
          await tx.insert(workTaskLinks).values({ taskId: id, url: href, label: shown, userId: user.id });
        } else if (row.removedAt) {
          await tx.update(workTaskLinks).set({ removedAt: null }).where(eq(workTaskLinks.id, row.id));
        } else {
          count += 1; // already on the task: nothing to do, and not an error
          continue;
        }
        await logTaskEvent(tx, user, id, `added link ${shown.slice(0, 120)}`);
        count += 1;
      }
      if (!count) throw badRequest("Enter a web address, such as https://example.com.");
      publishTaskChange(id);
      return count;
    });
    return c.json({ added });
  })

  // ---- time tracking ----
  .post(
    "/:id/time",
    v("param", idParam),
    v("json", z.object({ duration: z.string().nullish(), day: z.string().nullish() })),
    async (c) => {
      const user = c.get("user");
      const { id } = c.req.valid("param");
      const body = c.req.valid("json");
      const today = todayIst();
      const minutes = parseDuration(body.duration);
      const worked = (body.day ?? "").trim() || today;
      if (!minutes || !isIsoDate(worked) || worked > today)
        throw badRequest("Enter how long you worked, like 1h 30m, on a day that is not in the future.");
      await transaction(async (tx) => {
        await getVisibleTask(tx, user, id);
        const startedAt = istToDate(worked, "09:00");
        await tx.insert(workTaskTime).values({
          taskId: id,
          userId: user.id,
          startedAt,
          endedAt: new Date(startedAt.getTime() + minutes * 60_000),
          seconds: minutes * 60,
        });
        await logTaskEvent(tx, user, id, `logged ${durationLabel(minutes * 60)} for ${dayMon(worked)}`);
        publishTaskChange(id);
      });
      return c.json({ ok: true });
    },
  )

  .post("/:id/timer/start", v("param", idParam), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const running = await transaction(async (tx) => {
      const task = await getVisibleTask(tx, user, id);
      const stopped = await stopRunningTimer(tx, user);
      const [row] = await tx
        .insert(workTaskTime)
        .values({ taskId: id, userId: user.id, startedAt: new Date() })
        .returning();
      const timer = { id: row!.id, taskId: id, title: task.title, startedAt: row!.startedAt.toISOString() };
      publishTimer(user.id, timer);
      publishTaskChange(id, stopped?.taskId);
      return timer;
    });
    return c.json({ running });
  });
