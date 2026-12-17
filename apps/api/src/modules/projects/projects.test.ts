// Projects (SPEC 10, 16): ports of Flask tests 5-8, 13, 29, 30 plus visibility, notes and logging.
import { beforeEach, describe, expect, test } from "bun:test";
import { and, desc, eq } from "drizzle-orm";
import { db } from "../../db/client";
import {
  activityLogs,
  companies,
  leads,
  projectActivities,
  projectMembers,
  projects,
  workTaskAssignees,
  workTasks,
  workTaskTime,
} from "../../db/schema";
import { client, endedAs, makeUser, resetDb, type TestUser } from "../../test/helpers";

beforeEach(resetDb);

let counter = 0;

async function makeProject(
  ownerId: number,
  members: number[] = [],
  fields: Partial<typeof projects.$inferInsert> = {},
) {
  counter += 1;
  const [row] = await db
    .insert(projects)
    .values({
      name: `Project ${counter}`,
      projectManagerId: ownerId,
      status: "Planning",
      priority: "Medium",
      closedAs: endedAs(fields.status),
      ...fields,
    })
    .returning();
  for (const userId of new Set([ownerId, ...members]))
    await db.insert(projectMembers).values({ projectId: row!.id, userId });
  return row!;
}

async function makeTask(
  creatorId: number,
  fields: Partial<typeof workTasks.$inferInsert> = {},
  assignees: number[] = [],
) {
  counter += 1;
  const [row] = await db
    .insert(workTasks)
    .values({
      title: `Task ${counter}`,
      status: "To Do",
      closedAs: endedAs(fields.status),
      createdBy: creatorId,
      ...fields,
    })
    .returning();
  for (const userId of assignees) await db.insert(workTaskAssignees).values({ taskId: row!.id, userId });
  return row!;
}

async function makeCompany(name = "Acme Traders") {
  const [row] = await db.insert(companies).values({ name, status: "Customer" }).returning();
  return row!;
}

const projectRow = async (id: number) => (await db.select().from(projects).where(eq(projects.id, id)))[0]!;
const memberIds = async (id: number) =>
  new Set(
    (await db.select().from(projectMembers).where(eq(projectMembers.projectId, id))).map((m) => m.userId),
  );
const projectEvents = (id: number) =>
  db
    .select()
    .from(projectActivities)
    .where(eq(projectActivities.projectId, id))
    .orderBy(desc(projectActivities.id));

function form(manager: TestUser, extra: Record<string, unknown> = {}) {
  return {
    name: "Website build",
    projectType: "Website",
    projectManagerId: manager.id,
    status: "Planning",
    priority: "Medium",
    ...extra,
  };
}

describe("projects (Flask tests 5-8)", () => {
  test("5. create needs a type and saves the company; non-managers cannot create", async () => {
    const manager = await makeUser("manager");
    const staff = await makeUser("telecaller");
    const company = await makeCompany();
    const refused = await client(staff).post("/api/projects", form(manager, { name: "Not mine" }));
    expect(refused.status).toBe(403);

    const typeless = await client(manager).post(
      "/api/projects",
      form(manager, { name: "Typeless", projectType: "" }),
    );
    expect(typeless.status).toBe(400);
    expect((await typeless.json()).error.message).toBe("Project type is required.");

    const made = await client(manager).json(
      "POST",
      "/api/projects",
      form(manager, { name: "For Acme", companyId: company.id }),
    );
    const row = await projectRow(made.id);
    expect([row.projectType, row.companyId]).toEqual(["Website", company.id]);
    expect((await db.select().from(projects)).map((p) => p.name)).toEqual(["For Acme"]);
  });

  test("custom types and deliverables are saved, tidied and filterable", async () => {
    const manager = await makeUser("manager");
    const made = await client(manager).json(
      "POST",
      "/api/projects",
      form(manager, {
        projectType: "  software ",
        deliverables: ["hosting", "Hosting", " Brochure  print ", "", "Deployment"],
      }),
    );
    let row = await projectRow(made.id);
    expect(row.projectType).toBe("Software");
    expect(row.deliverables).toEqual(["Hosting", "Brochure print", "Deployment"]);

    const url = `/api/projects/${made.id}`;
    const edited = await client(manager).json("PATCH", url, {
      projectType: "Mobile App",
      deliverables: ["Logo Design"],
    });
    expect(edited.changed).toEqual(["type", "deliverables"]);
    row = await projectRow(made.id);
    expect([row.projectType, row.deliverables]).toEqual(["Mobile App", ["Logo Design"]]);
    // A key left out keeps the saved deliverables.
    await client(manager).json("PATCH", url, { name: "Renamed" });
    expect((await projectRow(made.id)).deliverables).toEqual(["Logo Design"]);

    const tooLong = await client(manager).post(
      "/api/projects",
      form(manager, { deliverables: ["x".repeat(61)] }),
    );
    expect(tooLong.status).toBe(400);

    const list = await client(manager).json("GET", "/api/projects?type=Mobile%20App");
    expect([list.types, list.total, list.items[0].deliverables]).toEqual([
      ["Mobile App"],
      1,
      ["Logo Design"],
    ]);

    // A listed type with no projects must show an empty list, rather than all other types.
    const empty = await client(manager).json("GET", "/api/projects?type=Branding");
    expect([empty.typeFilter, empty.total, empty.items]).toEqual(["Branding", 0, []]);
  });

  test("6. edit changes details and team", async () => {
    const manager = await makeUser("manager");
    const staff = await makeUser("telecaller");
    const company = await makeCompany();
    const project = await makeProject(manager.id, [], { name: "Before", projectType: "SEO" });
    await client(manager).json("PATCH", `/api/projects/${project.id}`, {
      name: "After",
      projectType: "Ads",
      companyId: company.id,
      projectManagerId: manager.id,
      status: "In Progress",
      priority: "High",
      budget: "45000",
      startDate: "2026-11-01",
      targetDate: "2026-12-15",
      description: "Scope",
      memberIds: [staff.id],
    });
    const row = await projectRow(project.id);
    expect([row.name, row.projectType, row.companyId, row.status, row.budget, row.targetDate]).toEqual([
      "After",
      "Ads",
      company.id,
      "In Progress",
      45000,
      "2026-12-15",
    ]);
    expect(await memberIds(project.id)).toEqual(new Set([manager.id, staff.id]));
    const [event] = await projectEvents(project.id);
    expect(event!.event).toBe("Project edited");
    expect(event!.detail).toBe(
      "Changed: name, type, client, status, priority, budget, start date, target date, scope notes, team",
    );
  });

  test("7. staff cannot edit someone else's project", async () => {
    const manager = await makeUser("manager");
    const staff = await makeUser("telecaller");
    const project = await makeProject(manager.id, [staff.id], { name: "Locked" });
    const res = await client(staff).patch(`/api/projects/${project.id}`, {
      name: "Hacked",
      projectType: "Ads",
      projectManagerId: staff.id,
      status: "Planning",
      priority: "Low",
    });
    expect(res.status).toBe(403);
    expect((await projectRow(project.id)).name).toBe("Locked");
    expect(
      (await client(staff).post(`/api/projects/${project.id}/status`, { status: "Completed" })).status,
    ).toBe(403);
  });

  test("8. status change is guarded by the origin check and logged only when it changes", async () => {
    const manager = await makeUser("manager");
    const project = await makeProject(manager.id);
    const server = (await import("../../server")).buildServer();
    const crossSite = await server.request(`http://localhost/api/projects/${project.id}/status`, {
      method: "POST",
      headers: {
        cookie: manager.cookie,
        origin: "https://evil.example",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "status=Completed",
    });
    expect(crossSite.status).toBe(403);
    expect((await projectRow(project.id)).status).toBe("Planning");

    await client(manager).json("POST", `/api/projects/${project.id}/status`, { status: "Completed" });
    expect((await projectRow(project.id)).status).toBe("Completed");
    const again = await client(manager).json("POST", `/api/projects/${project.id}/status`, {
      status: "Completed",
    });
    expect(again.changed).toBe(false);
    const events = await projectEvents(project.id);
    expect(events.map((e) => [e.event, e.detail])).toEqual([
      ["Project status updated", "Planning → Completed"],
    ]);
    const logs = await db
      .select()
      .from(activityLogs)
      .where(eq(activityLogs.action, "Updated project status"));
    expect(logs.map((l) => l.details)).toEqual(["Completed"]);
    expect(
      (await client(manager).post(`/api/projects/${project.id}/status`, { status: "Done" })).status,
    ).toBe(400);
  });
});

describe("time and billing, list filters (Flask test 13)", () => {
  test("project page figures and list filters", async () => {
    const manager = await makeUser("manager", "Report Manager");
    const staff = await makeUser("telecaller", "Report Staff");
    const company = await makeCompany("Zenith Clinics");
    const project = await makeProject(manager.id, [staff.id], {
      name: "Zenith SEO",
      companyId: company.id,
      projectType: "SEO",
    });
    const task = await makeTask(manager.id, { projectId: project.id, estimateMinutes: 60 }, [staff.id]);
    const sub = await makeTask(manager.id, {
      projectId: project.id,
      parentId: task.id,
      estimateMinutes: 30,
      status: "Complete",
    });
    const hiddenProject = await makeProject(manager.id, [], { name: "Private project" });
    const start = new Date("2026-11-20T04:00:00Z");
    await db.insert(workTaskTime).values([
      {
        taskId: task.id,
        userId: staff.id,
        startedAt: start,
        endedAt: new Date(start.getTime() + 4500_000),
        seconds: 4500,
      },
      {
        taskId: sub.id,
        userId: manager.id,
        startedAt: start,
        endedAt: new Date(start.getTime() + 2700_000),
        seconds: 2700,
      },
      { taskId: sub.id, userId: staff.id, startedAt: start, endedAt: null, seconds: 0 }, // running: not counted
    ]);

    const page = await client(manager).json("GET", `/api/projects/${project.id}`);
    expect(page.time.people).toEqual([
      { userId: staff.id, name: "Report Staff", seconds: 4500 },
      { userId: manager.id, name: "Report Manager", seconds: 2700 },
    ]);
    expect(page.time.trackedSeconds).toBe(7200);
    expect(page.time.estimatedSeconds).toBe(5400);
    expect(page.time.over).toBe(true);
    expect(page.tasks.total).toBe(2);
    expect(page.tasks.completed).toBe(1);
    expect(page.billing).toEqual({ invoices: [], invoiced: 0, received: 0 });
    // Staff see the time but never the client's invoices.
    const staffPage = await client(staff).json("GET", `/api/projects/${project.id}`);
    expect(staffPage.billing).toBeNull();
    expect(staffPage.canManage).toBe(false);

    const internal = await client(manager).json("GET", "/api/projects?client=internal");
    expect(internal.items.map((p: { name: string }) => p.name)).toEqual(["Private project"]);
    const seo = await client(manager).json("GET", "/api/projects?type=SEO");
    expect(seo.items.map((p: { id: number }) => p.id)).toEqual([project.id]);
    expect(seo.items[0].taskCount).toBe(2);
    expect(seo.items[0].completedTaskCount).toBe(1);
    const byClient = await client(manager).json("GET", `/api/projects?client=${company.id}`);
    expect(byClient.items.map((p: { id: number }) => p.id)).toEqual([project.id]);
    const all = await client(manager).json("GET", "/api/projects?type=Bogus");
    expect(all.typeFilter).toBe("");
    expect(all.items).toHaveLength(2);
    expect(all.clients).toEqual([{ id: company.id, name: "Zenith Clinics" }]);
    expect(all.summary).toEqual({ active: 2, atRisk: 0, completed: 0, tasks: 2 });
    expect(hiddenProject.id).toBeGreaterThan(0);
  });

  test("list order and tiles follow SPEC 10", async () => {
    const m = await makeUser("manager");
    const a = await makeProject(m.id, [], { name: "Done", status: "Completed", targetDate: "2020-01-01" });
    const b = await makeProject(m.id, [], {
      name: "Plan late",
      status: "Planning",
      targetDate: "2020-01-01",
    });
    const c = await makeProject(m.id, [], { name: "Plan open", status: "Planning" });
    const d = await makeProject(m.id, [], { name: "Doing", status: "In Progress", targetDate: "2999-01-01" });
    const e = await makeProject(m.id, [], { name: "Hold", status: "On Hold" });
    const list = await client(m).json("GET", "/api/projects");
    expect(list.items.map((p: { id: number }) => p.id)).toEqual([b.id, d.id, e.id, c.id, a.id]);
    expect(list.summary).toEqual({ active: 4, atRisk: 1, completed: 1, tasks: 0 });
  });
});

describe("visibility (SPEC 10, K6)", () => {
  test("manager, project manager, member and task assignee see it; an outsider gets 404 everywhere", async () => {
    const manager = await makeUser("manager");
    const owner = await makeUser("telecaller");
    const member = await makeUser("telecaller");
    const assignee = await makeUser("field_sales");
    const outsider = await makeUser("telecaller");
    const project = await makeProject(owner.id, [member.id], { projectType: "Website" });
    const parent = await makeTask(owner.id, { projectId: project.id });
    await makeTask(owner.id, { projectId: project.id, parentId: parent.id }, [assignee.id]); // a subtask counts

    for (const u of [manager, owner, member, assignee]) {
      expect((await client(u).get(`/api/projects/${project.id}`)).status).toBe(200);
      const list = await client(u).json("GET", "/api/projects");
      expect(list.items.map((p: { id: number }) => p.id)).toEqual([project.id]);
      const opts = await client(u).json("GET", "/api/projects/options");
      expect(opts.items).toEqual([{ id: project.id, name: project.name }]);
    }
    expect((await client(outsider).get(`/api/projects/${project.id}`)).status).toBe(404);
    expect((await client(outsider).json("GET", "/api/projects")).items).toEqual([]);
    expect((await client(outsider).json("GET", "/api/projects/options")).items).toEqual([]);
    expect((await client(outsider).patch(`/api/projects/${project.id}`, { name: "x" })).status).toBe(404);
    expect(
      (await client(outsider).post(`/api/projects/${project.id}/status`, { status: "Completed" })).status,
    ).toBe(404);
    expect(
      (await client(outsider).put(`/api/projects/${project.id}/my-notes`, { body: "x", revision: 0 })).status,
    ).toBe(404);

    // The project manager (not a CRM manager) can manage it; a member cannot.
    expect((await client(owner).json("GET", `/api/projects/${project.id}`)).canManage).toBe(true);
    expect((await client(member).json("GET", `/api/projects/${project.id}`)).canManage).toBe(false);
    expect(
      (await client(owner).json("POST", `/api/projects/${project.id}/status`, { status: "On Hold" })).changed,
    ).toBe(true);
    // Assignment: assignee yes, manager outside the team no (K4).
    expect((await client(assignee).json("GET", `/api/projects/${project.id}`)).assigned).toBe(true);
    const mPage = await client(manager).json("GET", `/api/projects/${project.id}`);
    expect(mPage.assigned).toBe(false);
    expect(mPage.note).toBeNull();
  });
});

describe("personal notes (SPEC 10)", () => {
  test("save, conflict 409 keeps both versions, retry with the new revision", async () => {
    const owner = await makeUser("telecaller");
    const manager = await makeUser("manager");
    const project = await makeProject(owner.id);
    const url = `/api/projects/${project.id}/my-notes`;

    const first = await client(owner).json("PUT", url, { body: "line one\r\nline two", revision: 0 });
    expect(first).toMatchObject({ body: "line one\nline two", revision: 1, saved: true });
    // Same text with a stale revision is not a conflict and changes nothing.
    expect(await client(owner).json("PUT", url, { body: "line one\nline two", revision: 0 })).toMatchObject({
      revision: 1,
      saved: false,
    });

    // Another tab saved meanwhile: this tab still holds revision 0.
    const stale = await client(owner).put(url, { body: "my draft", revision: 0 });
    expect(stale.status).toBe(409);
    const err = (await stale.json()).error;
    expect(err.code).toBe("conflict");
    expect(err.current).toMatchObject({ body: "line one\nline two", revision: 1 });

    const retry = await client(owner).json("PUT", url, { body: "my draft", revision: 1 });
    expect(retry).toMatchObject({ body: "my draft", revision: 2 });
    const cleared = await client(owner).json("PUT", url, { body: "   \n ", revision: 2 });
    expect(cleared).toMatchObject({ body: "", revision: 3 });

    const page = await client(owner).json("GET", `/api/projects/${project.id}`);
    expect(page.note).toMatchObject({ body: "", revision: 3 });
    // A manager outside the team has no notes here (K4).
    expect((await client(manager).put(url, { body: "x", revision: 0 })).status).toBe(403);
  });
});

describe("logging", () => {
  test("C7: create logs the owner's name and validates dates", async () => {
    const manager = await makeUser("manager", "Asha Rao");
    const staff = await makeUser("telecaller");
    const badDate = await client(manager).post("/api/projects", form(manager, { startDate: "2026-02-30" }));
    expect((await badDate.json()).error.message).toBe("Enter a valid budget and dates.");
    const backwards = await client(manager).post(
      "/api/projects",
      form(manager, { startDate: "2026-12-01", targetDate: "2026-11-01" }),
    );
    expect((await backwards.json()).error.message).toBe("Choose a target date on or after the start date.");

    const made = await client(manager).json(
      "POST",
      "/api/projects",
      form(manager, { memberIds: [staff.id, 99999, "x"] }),
    );
    expect(await memberIds(made.id)).toEqual(new Set([manager.id, staff.id]));
    const [event] = await projectEvents(made.id);
    expect([event!.event, event!.detail]).toEqual(["Project created", "Owner: Asha Rao; team: 2"]);
    const [log] = await db.select().from(activityLogs).where(eq(activityLogs.action, "Created project"));
    expect([log!.entityType, log!.entityId, log!.entityLabel, log!.details]).toEqual([
      "project",
      made.id,
      "Website build",
      "Project management",
    ]);
  });

  test("a won lead decides the client; other leads are refused", async () => {
    const manager = await makeUser("manager");
    const company = await makeCompany("Lead Co");
    const other = await makeCompany("Other Co");
    const [won] = await db
      .insert(leads)
      .values({ name: "W", phone: "1", stage: "Won", companyId: company.id })
      .returning();
    const [open] = await db.insert(leads).values({ name: "O", phone: "2", stage: "New" }).returning();
    const bad = await client(manager).post("/api/projects", form(manager, { leadId: open!.id }));
    expect((await bad.json()).error.message).toBe("Projects can only be linked to a won lead.");
    const made = await client(manager).json(
      "POST",
      "/api/projects",
      form(manager, { leadId: won!.id, companyId: other.id }),
    );
    const row = await projectRow(made.id);
    expect([row.leadId, row.companyId]).toEqual([won!.id, company.id]);
  });

  test("edit logs only when something changed", async () => {
    const manager = await makeUser("manager");
    const project = await makeProject(manager.id, [], { name: "Same", projectType: "SEO", budget: 100 });
    const same = {
      name: "Same",
      projectType: "SEO",
      companyId: null,
      projectManagerId: manager.id,
      status: "Planning",
      priority: "Medium",
      budget: "100",
      startDate: "",
      targetDate: "",
      description: "",
      memberIds: [],
    };
    const res = await client(manager).json("PATCH", `/api/projects/${project.id}`, same);
    expect(res.changed).toEqual([]);
    expect(await projectEvents(project.id)).toHaveLength(0);
    expect(await db.select().from(activityLogs)).toHaveLength(0);

    const changed = await client(manager).json("PATCH", `/api/projects/${project.id}`, {
      ...same,
      priority: "High",
    });
    expect(changed.changed).toEqual(["priority"]);
    const events = await projectEvents(project.id);
    expect(events.map((e) => e.detail)).toEqual(["Changed: priority"]);
    const logs = await db.select().from(activityLogs).where(eq(activityLogs.action, "Edited project"));
    expect(logs.map((l) => l.details)).toEqual(["priority"]);
  });

  test("attribution logs only the parts that changed", async () => {
    const manager = await makeUser("manager");
    const company = await makeCompany("Client One");
    const project = await makeProject(manager.id);
    const url = `/api/projects/${project.id}/attribution`;
    await client(manager).json("POST", url, { companyId: company.id, projectType: "Ads" });
    await client(manager).json("POST", url, { companyId: company.id, projectType: "SEO" });
    const none = await client(manager).json("POST", url, { companyId: company.id, projectType: "SEO" });
    expect(none.changed).toBe(false);
    await client(manager).json("POST", url, { companyId: "", projectType: "SEO" });
    const events = await projectEvents(project.id);
    expect(events.map((e) => [e.event, e.detail])).toEqual([
      ["Project details updated", "Client: Client One → Internal"],
      ["Project details updated", "Type: Ads → SEO"],
      ["Project details updated", "Client: Internal → Client One; Type: Not set → Ads"],
    ]);
    expect((await client(manager).post(url, { companyId: 99999, projectType: "SEO" })).status).toBe(400);
  });
});

describe("client report PDF (Flask tests 29-30)", () => {
  test("29. the report is a PDF for people who can see the project, 404 for outsiders", async () => {
    const owner = await makeUser("manager");
    const outsider = await makeUser("telecaller");
    const project = await makeProject(owner.id, [], {
      name: "Report: Site / Build",
      startDate: "2026-01-05",
      targetDate: "2026-03-01",
    });
    const parent = await makeTask(owner.id, {
      title: "Design",
      projectId: project.id,
      startDate: "2026-01-05",
      dueDate: "2026-01-20",
      status: "Complete",
    });
    await makeTask(owner.id, {
      title: "Mockups",
      projectId: project.id,
      parentId: parent.id,
      dueDate: "2026-01-12",
    });
    await makeTask(owner.id, { title: "Unscheduled हिंदी task", projectId: project.id });
    const res = await client(owner).get(`/api/projects/${project.id}/report.pdf`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    expect(res.headers.get("content-disposition")).toContain("Report-Site-Build-report-");
    expect((await client(outsider).get(`/api/projects/${project.id}/report.pdf`)).status).toBe(404);
    const logs = await db
      .select()
      .from(activityLogs)
      .where(and(eq(activityLogs.action, "Exported project report"), eq(activityLogs.entityId, project.id)));
    expect(logs).toHaveLength(1);
  });

  test("30. a project with no tasks still exports", async () => {
    const owner = await makeUser("manager");
    const project = await makeProject(owner.id);
    const res = await client(owner).get(`/api/projects/${project.id}/report.pdf`);
    expect(res.status).toBe(200);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
  });

  test("report rows: tasks by start, else due, else last; subtasks follow their parent", async () => {
    const { reportRows } = await import("./service");
    const t = (id: number, parentId: number | null, startDate: string | null, dueDate: string | null) => ({
      id,
      parentId,
      title: `T${id}`,
      status: "To Do",
      closedAs: null,
      startDate,
      dueDate,
      estimateMinutes: null,
      assignees: [{ id: 1, name: "A" }],
    });
    const rows = reportRows([
      t(1, null, null, null),
      t(2, null, null, "2026-01-10"),
      t(3, null, "2026-01-05", null),
      t(4, 2, null, null),
      t(5, 2, "2025-01-01", null),
      t(6, null, null, null),
    ]);
    expect(rows.map((r) => [r.title, r.level])).toEqual([
      ["T3", 0],
      ["T2", 0],
      ["T4", 1],
      ["T5", 1],
      ["T1", 0],
      ["T6", 0],
    ]);
    expect(rows[0]!.assignees).toEqual(["A"]);
  });
});
