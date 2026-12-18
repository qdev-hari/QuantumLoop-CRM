// Projects (SPEC 10, app.py L2296-2659). Visibility and management rules live in ./policy.
import {
  closedAs as endOf,
  findField,
  findStage,
  firstStage,
  optionLabel,
  stageLabel,
  stagesOf,
} from "@crm/shared/records";
import { todayIst } from "@crm/shared/time";
import { and, asc, desc, eq, inArray, isNotNull, isNull, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { managerOnly } from "../../auth/middleware";
import { db } from "../../db/client";
import {
  companies,
  invoices,
  leads,
  projectActivities,
  projectMembers,
  projectPersonalNotes,
  projects,
  users,
  workTaskAssignees,
  workTasks,
  workTaskTime,
} from "../../db/schema";
import { logActivity, logProjectEvent } from "../../lib/audit";
import { router } from "../../lib/context";
import { badRequest, conflict, forbidden } from "../../lib/errors";
import { attachment, renderPdf } from "../../lib/pdf";
import { outer } from "../../lib/sqlx";
import { transaction } from "../../lib/tx";
import { idParam, v } from "../../lib/validate";
import { leadConfig, projectConfig } from "../customize/service";
import { tieFiles } from "../files/service";
import { refileProjectTaskFiles } from "../tasks/files";
import { canManageProject, visibleProjects } from "./policy";
import {
  checkProjectStatus,
  loadVisibleProject,
  memberIdSet,
  parseId,
  parseType,
  projectManager,
  projectTasks,
  projectValues,
  reportPayload,
} from "./service";

const rawId = z.union([z.number(), z.string()]).nullish();
const rawText = z.string().nullish();
const rawNumber = z.union([z.number(), z.string()]).nullish();

const createSchema = z.object({
  name: rawText,
  leadId: rawId,
  projectManagerId: rawId,
  status: rawText,
  priority: rawText,
  projectType: rawText,
  deliverables: z.array(z.string()).max(100).nullish(),
  companyId: rawId,
  budget: rawNumber,
  startDate: rawText,
  targetDate: rawText,
  description: z.string().max(20_000).nullish(),
  custom: z.record(z.string(), z.unknown()).optional(),
  memberIds: z
    .array(z.union([z.number(), z.string()]))
    .max(1000)
    .optional(),
});

/** PATCH: a key left out keeps its current value; null or "" clears it. */
const editSchema = createSchema.omit({ leadId: true });

const taskCount = sql<number>`(SELECT count(*)::int FROM ${workTasks} WHERE ${workTasks.projectId} = ${outer(projects.id)} AND ${workTasks.closedAs} IS DISTINCT FROM 'stopped')`;
const completedCount = sql<number>`(SELECT count(*)::int FROM ${workTasks} WHERE ${workTasks.projectId} = ${outer(projects.id)} AND ${workTasks.closedAs} = 'won')`;
const memberCount = sql<number>`(SELECT count(*)::int FROM ${projectMembers} WHERE ${projectMembers.projectId} = ${outer(projects.id)})`;

async function allUserIds() {
  return new Set((await db.select({ id: users.id }).from(users)).map((u) => u.id));
}

async function companyExists(id: number) {
  return !!(await db.select({ id: companies.id }).from(companies).where(eq(companies.id, id)).limit(1))[0];
}

export const projectsRoutes = router()
  .get(
    "/",
    v("query", z.object({ type: z.string().optional(), client: z.string().optional() })),
    async (c) => {
      const user = c.get("user");
      const q = c.req.valid("query");
      const clients = await db
        .select({ id: companies.id, name: companies.name })
        .from(projects)
        .innerJoin(companies, eq(companies.id, projects.companyId))
        .where(visibleProjects(user))
        .groupBy(companies.id, companies.name)
        .orderBy(sql`lower(${companies.name})`, asc(companies.id));

      const config = await projectConfig();
      const offered = findField(config, "projectType")?.options ?? [];
      const types = (
        await db
          .selectDistinct({ type: projects.projectType })
          .from(projects)
          .where(and(visibleProjects(user), isNotNull(projects.projectType)))
      )
        .map((r) => r.type ?? "")
        .filter(Boolean);

      const scope: SQL[] = [visibleProjects(user)];
      const typeFilter =
        q.type && (offered.some((o) => o.key === q.type) || types.includes(q.type)) ? q.type : "";
      if (typeFilter) scope.push(eq(projects.projectType, typeFilter));
      let clientFilter = "";
      if (q.client === "internal") {
        clientFilter = "internal";
        scope.push(isNull(projects.companyId));
      } else if (q.client && /^\d+$/.test(q.client) && Number(q.client) <= 2_147_483_647) {
        clientFilter = q.client;
        scope.push(eq(projects.companyId, Number(q.client)));
      }

      const rows = await db
        .select({
          id: projects.id,
          name: projects.name,
          status: projects.status,
          closedAs: projects.closedAs,
          custom: projects.custom,
          priority: projects.priority,
          projectType: projects.projectType,
          deliverables: projects.deliverables,
          startDate: projects.startDate,
          targetDate: projects.targetDate,
          budget: projects.budget,
          updatedAt: projects.updatedAt,
          projectManagerId: projects.projectManagerId,
          managerName: projectManager.name,
          companyId: projects.companyId,
          companyName: companies.name,
          leadId: projects.leadId,
          leadName: leads.name,
          taskCount,
          completedTaskCount: completedCount,
          memberCount,
        })
        .from(projects)
        .leftJoin(projectManager, eq(projectManager.id, projects.projectManagerId))
        .leftJoin(companies, eq(companies.id, projects.companyId))
        .leftJoin(leads, eq(leads.id, projects.leadId))
        .where(and(...scope))
        .orderBy(
          sql`${projects.closedAs} IS NOT NULL`,
          sql`${projects.targetDate} IS NULL`,
          asc(projects.targetDate),
          desc(projects.updatedAt),
          desc(projects.id),
        );

      const today = todayIst();
      const items = rows.map((p) => {
        const atRisk = !!p.targetDate && p.targetDate < today && p.closedAs === null;
        return {
          ...p,
          atRisk,
          progress: p.taskCount ? Math.round((p.completedTaskCount / p.taskCount) * 100) : 0,
        };
      });
      const summary = {
        active: items.filter((p) => p.closedAs === null).length,
        atRisk: items.filter((p) => p.atRisk).length,
        completed: items.filter((p) => p.closedAs === "won").length,
        tasks: items.reduce((n, p) => n + p.taskCount, 0),
      };
      return c.json({ items, total: items.length, summary, clients, types, typeFilter, clientFilter });
    },
  )

  // Project picker for other modules (tasks): { items: [{ id, name }] } of visible projects.
  .get("/options", async (c) => {
    const items = await db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(visibleProjects(c.get("user")))
      .orderBy(sql`lower(${projects.name})`, asc(projects.id));
    return c.json({ items });
  })

  // Choices for the project form. Won leads only for managers (only they create projects);
  // a non-manager project manager still needs people and companies to edit their project.
  .get("/form-options", async (c) => {
    const user = c.get("user");
    const won = stagesOf(await leadConfig(), "won");
    const [people, companyList, wonLeads] = await Promise.all([
      db
        .select({ id: users.id, name: users.name, role: users.role })
        .from(users)
        .orderBy(asc(users.name), asc(users.id)),
      db
        .select({ id: companies.id, name: companies.name })
        .from(companies)
        .orderBy(sql`lower(${companies.name})`, asc(companies.id)),
      user.role === "manager"
        ? db
            .select({
              id: leads.id,
              name: leads.name,
              companyId: leads.companyId,
              companyName: companies.name,
            })
            .from(leads)
            .leftJoin(companies, eq(companies.id, leads.companyId))
            .where(inArray(leads.stage, won))
            .orderBy(sql`${companies.name} NULLS FIRST`, asc(leads.name), asc(leads.id))
        : Promise.resolve(
            [] as Array<{ id: number; name: string; companyId: number | null; companyName: string | null }>,
          ),
    ]);
    return c.json({ users: people, companies: companyList, wonLeads });
  })

  .post("/", managerOnly, v("json", createSchema), async (c) => {
    const user = c.get("user");
    const f = c.req.valid("json");
    const name = (f.name ?? "").trim();
    const managerId = parseId(f.projectManagerId);
    const config = await projectConfig();
    const status = (f.status ?? "").trim() || firstStage(config);
    if (!name || !managerId || Number.isNaN(managerId) || !findStage(config, status))
      throw badRequest("Enter a project name, owner and valid status.");
    const manager = (
      await db.select({ id: users.id, name: users.name }).from(users).where(eq(users.id, managerId)).limit(1)
    )[0];
    if (!manager) throw badRequest("Choose a valid project owner.");

    const leadId = parseId(f.leadId);
    let lead: { id: number; companyId: number | null; stage: string } | undefined;
    if (leadId !== null) {
      lead = Number.isNaN(leadId)
        ? undefined
        : (
            await db
              .select({ id: leads.id, companyId: leads.companyId, stage: leads.stage })
              .from(leads)
              .where(eq(leads.id, leadId))
              .limit(1)
          )[0];
      if (!lead || !stagesOf(await leadConfig(), "won").includes(lead.stage))
        throw badRequest("Projects can only be linked to a won lead.");
    }
    // A won lead decides the client; otherwise the manager picks one, or leaves it internal.
    let companyId = parseId(f.companyId);
    if (lead?.companyId) companyId = lead.companyId;
    else if (companyId !== null && (Number.isNaN(companyId) || !(await companyExists(companyId))))
      throw badRequest("Choose a valid client company.");
    // The middle of the usual three, where the company still offers it and nothing was chosen.
    const usual = findField(config, "priority")?.options.find((o) => o.key === "Medium" && !o.off)?.key;

    const valid = await allUserIds();
    const team = [...new Set([managerId, ...memberIdSet(f.memberIds)])].filter((id) => valid.has(id));
    const id = await transaction(async (tx) => {
      const values = await projectValues(
        tx,
        user,
        config,
        { ...f, priority: f.priority === undefined ? usual : f.priority },
        null,
      );
      const [row] = await tx
        .insert(projects)
        .values({
          name,
          leadId: lead?.id ?? null,
          companyId: companyId || null,
          ...values,
          projectManagerId: managerId,
          status,
          closedAs: endOf(config, status),
          createdBy: user.id,
        })
        .returning({ id: projects.id });
      const projectId = row!.id;
      await tieFiles(tx, "project", projectId, config, values.custom);
      if (team.length) await tx.insert(projectMembers).values(team.map((userId) => ({ projectId, userId })));
      await logProjectEvent(
        tx,
        user,
        projectId,
        "Project created",
        `Owner: ${manager.name}; team: ${team.length}`,
      );
      await logActivity(tx, user, "Created project", "project", projectId, name, "Project management");
      return projectId;
    });
    return c.json({ id, message: `${config.names.one} created and team assigned.` });
  })

  .get("/:id", v("param", idParam), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const row = await loadVisibleProject(user, id);
    const p = row.project;

    const [members, tasks, activities, spent] = await Promise.all([
      db
        .select({ id: users.id, name: users.name, role: users.role })
        .from(projectMembers)
        .innerJoin(users, eq(users.id, projectMembers.userId))
        .where(eq(projectMembers.projectId, id))
        .orderBy(asc(users.name), asc(users.id)),
      projectTasks(id),
      db
        .select({
          id: projectActivities.id,
          event: projectActivities.event,
          detail: projectActivities.detail,
          createdAt: projectActivities.createdAt,
          userId: projectActivities.userId,
          userName: users.name,
        })
        .from(projectActivities)
        .leftJoin(users, eq(users.id, projectActivities.userId))
        .where(eq(projectActivities.projectId, id))
        .orderBy(desc(projectActivities.createdAt), desc(projectActivities.id))
        .limit(30),
      db
        .select({
          userId: workTaskTime.userId,
          name: users.name,
          seconds: sql<number>`coalesce(sum(${workTaskTime.seconds}), 0)::int`,
        })
        .from(workTaskTime)
        .innerJoin(workTasks, eq(workTasks.id, workTaskTime.taskId))
        .leftJoin(users, eq(users.id, workTaskTime.userId))
        .where(and(eq(workTasks.projectId, id), isNotNull(workTaskTime.endedAt)))
        .groupBy(workTaskTime.userId, users.name)
        .orderBy(sql`3 DESC`, asc(users.name)),
    ]);

    const assigned =
      p.projectManagerId === user.id ||
      members.some((m) => m.id === user.id) ||
      tasks.some((t) => t.assignees.some((a) => a.id === user.id));
    let note: { body: string; revision: number; updatedAt: Date | null } | null = null;
    if (assigned) {
      const saved = (
        await db
          .select({
            body: projectPersonalNotes.body,
            revision: projectPersonalNotes.revision,
            updatedAt: projectPersonalNotes.updatedAt,
          })
          .from(projectPersonalNotes)
          .where(and(eq(projectPersonalNotes.projectId, id), eq(projectPersonalNotes.userId, user.id)))
          .limit(1)
      )[0];
      note = saved ?? { body: "", revision: 0, updatedAt: null };
    }

    const tracked = spent.reduce((n, r) => n + r.seconds, 0);
    const estimated = tasks.reduce((n, t) => n + (t.estimateMinutes ?? 0), 0) * 60;
    const statusCounts: Record<string, number> = {};
    for (const t of tasks) statusCounts[t.status] = (statusCounts[t.status] ?? 0) + 1;

    let billing: {
      invoices: Array<{
        id: number;
        invoiceNo: string;
        invoiceDate: string;
        totalAmount: number;
        receivedAmount: number;
      }>;
      invoiced: number;
      received: number;
    } | null = null;
    if (user.role === "manager" && p.companyId) {
      const list = await db
        .select({
          id: invoices.id,
          invoiceNo: invoices.invoiceNo,
          invoiceDate: invoices.invoiceDate,
          totalAmount: invoices.totalAmount,
          receivedAmount: invoices.receivedAmount,
        })
        .from(invoices)
        .where(eq(invoices.companyId, p.companyId))
        .orderBy(desc(invoices.id))
        .limit(20);
      billing = {
        invoices: list,
        invoiced: list.reduce((n, r) => n + (r.totalAmount ?? 0), 0),
        received: list.reduce((n, r) => n + (r.receivedAmount ?? 0), 0),
      };
    }

    return c.json({
      project: p,
      manager: { id: p.projectManagerId, name: row.managerName },
      company: p.companyId ? { id: p.companyId, name: row.companyName ?? "" } : null,
      lead: p.leadId ? { id: p.leadId, name: row.leadName ?? "", stage: row.leadStage } : null,
      members,
      activities,
      time: {
        people: spent.map((r) => ({ userId: r.userId, name: r.name ?? "Former user", seconds: r.seconds })),
        trackedSeconds: tracked,
        estimatedSeconds: estimated,
        over: estimated > 0 && tracked > estimated,
      },
      tasks: {
        // As in the list: a cancelled task is no longer work to be done.
        total: tasks.filter((t) => t.closedAs !== "stopped").length,
        completed: tasks.filter((t) => t.closedAs === "won").length,
        byStatus: statusCounts,
      },
      billing,
      canManage: canManageProject(user, p),
      assigned,
      note,
    });
  })

  .patch("/:id", v("param", idParam), v("json", editSchema), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const f = c.req.valid("json");
    const row = await loadVisibleProject(user, id);
    const p = row.project;
    if (!canManageProject(user, p))
      throw forbidden("Only the project owner or a manager can edit this project.");

    const name = f.name === undefined ? p.name : (f.name ?? "").trim();
    const managerId = f.projectManagerId === undefined ? p.projectManagerId : parseId(f.projectManagerId);
    const status = f.status === undefined ? p.status : (f.status ?? "").trim();
    const config = await projectConfig();
    const companyId = f.companyId === undefined ? p.companyId : parseId(f.companyId);
    const valid = await allUserIds();
    if (!name || managerId === null || !valid.has(managerId) || !status)
      throw badRequest("Enter a project name, owner and status.");
    checkProjectStatus(user, config, p.status, status);
    if (companyId !== null && (Number.isNaN(companyId) || !(await companyExists(companyId))))
      throw badRequest("Choose a valid client company.");
    // A key left out keeps its value.
    const { custom, deliverables, ...values } = await projectValues(
      db,
      user,
      config,
      {
        projectType: f.projectType === undefined ? p.projectType : f.projectType,
        deliverables: f.deliverables === undefined ? p.deliverables : f.deliverables,
        priority: f.priority === undefined ? p.priority : f.priority,
        budget: f.budget === undefined ? p.budget : f.budget,
        startDate: f.startDate === undefined ? p.startDate : f.startDate,
        targetDate: f.targetDate === undefined ? p.targetDate : f.targetDate,
        description: f.description === undefined ? p.description : f.description,
        custom: f.custom,
      },
      p,
    );

    const current = new Set(
      (
        await db
          .select({ userId: projectMembers.userId })
          .from(projectMembers)
          .where(eq(projectMembers.projectId, id))
      ).map((m) => m.userId),
    );
    const wanted =
      f.memberIds === undefined
        ? new Set([...current, managerId].filter((uid) => valid.has(uid)))
        : new Set([...memberIdSet(f.memberIds), managerId].filter((uid) => valid.has(uid)));

    const next = { ...values, name, companyId, projectManagerId: managerId, status };
    const labels: Array<[keyof typeof next, string, unknown]> = [
      ["name", "name", p.name],
      ["projectType", "type", p.projectType],
      ["companyId", "client", p.companyId],
      ["projectManagerId", "owner", p.projectManagerId],
      ["status", "status", p.status],
      ["priority", "priority", p.priority],
      ["budget", "budget", p.budget],
      ["startDate", "start date", p.startDate],
      ["targetDate", "target date", p.targetDate],
      ["description", "scope notes", p.description ?? ""],
    ];
    const changed = labels.filter(([key, , old]) => next[key] !== old).map(([, label]) => label);
    if (deliverables.join("\n") !== p.deliverables.join("\n")) changed.push("deliverables");
    for (const x of config.fields)
      if (!x.builtIn && JSON.stringify(custom[x.key] ?? null) !== JSON.stringify(p.custom[x.key] ?? null))
        changed.push(x.label);
    const sameTeam = wanted.size === current.size && [...wanted].every((uid) => current.has(uid));
    if (!sameTeam) changed.push("team");
    if (!changed.length) return c.json({ changed, message: "No changes to save." });

    await transaction(async (tx) => {
      await tx
        .update(projects)
        .set({ ...next, deliverables, custom, closedAs: endOf(config, status), updatedAt: new Date() })
        .where(eq(projects.id, id));
      await tieFiles(tx, "project", id, config, custom);
      const add = [...wanted].filter((uid) => !current.has(uid));
      const remove = [...current].filter((uid) => !wanted.has(uid));
      if (add.length)
        await tx.insert(projectMembers).values(add.map((userId) => ({ projectId: id, userId })));
      if (remove.length)
        await tx
          .delete(projectMembers)
          .where(and(eq(projectMembers.projectId, id), inArray(projectMembers.userId, remove)));
      await logProjectEvent(tx, user, id, "Project edited", `Changed: ${changed.join(", ")}`);
      await logActivity(tx, user, "Edited project", "project", id, name, changed.join(", "));
    });
    if (changed.includes("name")) {
      // Task attachments live in task_files/<Project>/<Task>/; move them under the new name.
      try {
        await refileProjectTaskFiles(id);
      } catch (err) {
        console.error(`re-filing task files for project ${id} failed`, err);
      }
    }
    return c.json({ changed, message: `${config.names.one} updated.` });
  })

  .post("/:id/status", v("param", idParam), v("json", z.object({ status: rawText })), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const status = (c.req.valid("json").status ?? "").trim();
    const { project: p } = await loadVisibleProject(user, id);
    if (!canManageProject(user, p))
      throw forbidden("Only the project owner or a manager can update this project.");
    const config = await projectConfig();
    const label = stageLabel(config, status);
    if (status === p.status) return c.json({ status, label, changed: false });
    checkProjectStatus(user, config, p.status, status);
    await transaction(async (tx) => {
      await tx
        .update(projects)
        .set({ status, closedAs: endOf(config, status), updatedAt: new Date() })
        .where(eq(projects.id, id));
      await logProjectEvent(
        tx,
        user,
        id,
        "Project status updated",
        `${stageLabel(config, p.status)} → ${label}`,
      );
      await logActivity(tx, user, "Updated project status", "project", id, p.name, label);
    });
    return c.json({ status, label, changed: true });
  })

  .post(
    "/:id/attribution",
    v("param", idParam),
    v("json", z.object({ companyId: rawId, projectType: rawText })),
    async (c) => {
      const user = c.get("user");
      const { id } = c.req.valid("param");
      const f = c.req.valid("json");
      const row = await loadVisibleProject(user, id);
      const p = row.project;
      if (!canManageProject(user, p))
        throw forbidden("Only the project owner or a manager can update this project.");
      const companyId = parseId(f.companyId);
      const typeField = findField(await projectConfig(), "projectType")!;
      const projectType = typeField.hidden
        ? (p.projectType ?? "")
        : parseType(f.projectType, typeField.options);
      const typeName = (key: string | null) => (key ? optionLabel(typeField.options, key) : "Not set");
      const company =
        companyId !== null && !Number.isNaN(companyId)
          ? (
              await db
                .select({ id: companies.id, name: companies.name })
                .from(companies)
                .where(eq(companies.id, companyId))
                .limit(1)
            )[0]
          : undefined;
      if ((companyId !== null && !company) || (typeField.required && !projectType))
        throw badRequest("Choose a valid client and project type.");
      const changes: string[] = [];
      if ((company?.id ?? null) !== p.companyId)
        changes.push(`Client: ${row.companyName || "Internal"} → ${company ? company.name : "Internal"}`);
      if (projectType !== (p.projectType ?? ""))
        changes.push(`Type: ${typeName(p.projectType)} → ${typeName(projectType)}`);
      if (!changes.length) return c.json({ changed: false, message: "" });
      await transaction(async (tx) => {
        await tx
          .update(projects)
          .set({ companyId: company?.id ?? null, projectType: projectType || null, updatedAt: new Date() })
          .where(eq(projects.id, id));
        await logProjectEvent(tx, user, id, "Project details updated", changes.join("; "));
        await logActivity(tx, user, "Updated project details", "project", id, p.name, changes.join("; "));
      });
      return c.json({ changed: true, message: "Details updated." });
    },
  )

  // Personal notes: private to each assigned person, explicit save, optimistic concurrency.
  .put(
    "/:id/my-notes",
    v("param", idParam),
    v("json", z.object({ body: z.string().max(100_000), revision: z.coerce.number().int().min(0) })),
    async (c) => {
      const user = c.get("user");
      const { id } = c.req.valid("param");
      const sent = c.req.valid("json");
      let body = sent.body.replace(/\r\n/g, "\n");
      if (!body.trim()) body = "";
      return transaction(async (tx) => {
        // Check assignment and revision in the same transaction as the write (Flask: BEGIN IMMEDIATE).
        await tx.execute(sql`SELECT pg_advisory_xact_lock(${id}::int, ${user.id}::int)`);
        const { project: p } = await loadVisibleProject(user, id, tx);
        const assigned =
          p.projectManagerId === user.id ||
          !!(
            await tx
              .select({ one: sql`1` })
              .from(projectMembers)
              .where(and(eq(projectMembers.projectId, id), eq(projectMembers.userId, user.id)))
              .limit(1)
          )[0] ||
          !!(
            await tx
              .select({ one: sql`1` })
              .from(workTasks)
              .innerJoin(workTaskAssignees, eq(workTaskAssignees.taskId, workTasks.id))
              .where(and(eq(workTasks.projectId, id), eq(workTaskAssignees.userId, user.id)))
              .limit(1)
          )[0];
        if (!assigned) throw forbidden("Only people working on this project have personal notes here.");
        const saved = (
          await tx
            .select({
              body: projectPersonalNotes.body,
              revision: projectPersonalNotes.revision,
              updatedAt: projectPersonalNotes.updatedAt,
            })
            .from(projectPersonalNotes)
            .where(and(eq(projectPersonalNotes.projectId, id), eq(projectPersonalNotes.userId, user.id)))
            .limit(1)
        )[0];
        const currentBody = saved?.body ?? "";
        const revision = saved?.revision ?? 0;
        if (body !== currentBody && sent.revision !== revision)
          throw conflict(
            "Your notes changed in another tab. Compare the saved version with your draft before saving again.",
            {
              current: { body: currentBody, revision, updatedAt: saved?.updatedAt ?? null },
            },
          );
        if (body === currentBody)
          return c.json({ body, revision, updatedAt: saved?.updatedAt ?? null, saved: false });
        const now = new Date();
        await tx
          .insert(projectPersonalNotes)
          .values({ projectId: id, userId: user.id, body, revision: revision + 1, updatedAt: now })
          .onConflictDoUpdate({
            target: [projectPersonalNotes.projectId, projectPersonalNotes.userId],
            set: { body, revision: revision + 1, updatedAt: now },
          });
        return c.json({ body, revision: revision + 1, updatedAt: now, saved: true });
      });
    },
  )

  .get("/:id/report.pdf", v("param", idParam), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const row = await loadVisibleProject(user, id);
    const { payload, filename } = await reportPayload(row);
    const pdf = await renderPdf("project-report", payload);
    await logActivity(db, user, "Exported project report", "project", id, row.project.name);
    return c.body(pdf as unknown as ArrayBuffer, 200, {
      "Content-Type": "application/pdf",
      "Content-Disposition": attachment(filename),
      "Cache-Control": "no-store",
    });
  });
