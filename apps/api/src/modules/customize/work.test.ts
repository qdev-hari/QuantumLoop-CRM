// Tasks, projects and companies set up a company's own way: its names, statuses, fields and options. What a
// status means, not what it is called, decides everything the app does with it.
import { beforeEach, describe, expect, test } from "bun:test";
import type { FieldDef, RecordConfig, StageDef } from "@crm/shared/records";
import { addDays, todayIst } from "@crm/shared/time";
import { eq } from "drizzle-orm";
import { db } from "../../db/client";
import { companies, notifications, projects, recordFiles, users, workTasks } from "../../db/schema";
import { storage } from "../../lib/storage";
import { client, makeUser, resetDb, type TestUser } from "../../test/helpers";
import { clearOrphanedFiles, recordFileKey } from "../files/service";
import { checkDueTasks, resetDueCheck } from "../notifications/service";

let boss: TestUser;
let staff: TestUser;
const today = todayIst();
type Kind = "task" | "project" | "company";

beforeEach(async () => {
  await resetDb();
  resetDueCheck();
  boss = await makeUser("manager", "Boss");
  staff = await makeUser("telecaller", "Sam");
});

const status = async (r: Promise<Response>) => (await r).status;
const message = async (r: Promise<Response>) => (await (await r).json()).error.message as string;

/** Change the setup the way the Customise page does. */
async function setup(
  type: Kind,
  change: (c: RecordConfig) => void,
  extra: { moves?: Record<string, string>; erase?: string[] } = {},
) {
  const all = await client(boss).json("GET", "/api/customize");
  const { version, config } = structuredClone(all[type]) as { version: number; config: RecordConfig };
  change(config);
  return client(boss).put(`/api/customize/records/${type}`, {
    version,
    config,
    moves: {},
    erase: [],
    ...extra,
  });
}
async function must(...a: Parameters<typeof setup>): Promise<RecordConfig> {
  const res = await setup(...a);
  if (!res.ok) throw new Error(await res.text());
  return (await res.json()).config;
}
const field = (label: string, more: Partial<FieldDef> = {}): FieldDef => ({
  key: `new:${label}`,
  label,
  type: "text",
  section: "",
  hint: "",
  required: false,
  hidden: false,
  inList: false,
  options: [],
  builtIn: false,
  ...more,
});
const addField = (f: FieldDef) => (c: RecordConfig) => {
  c.fields.push({ ...f, section: c.sections[0]!.key });
};
const keyOf = (c: RecordConfig, label: string) => c.fields.find((f) => f.label === label)!.key;
const stage = (label: string, kind: StageDef["kind"]): StageDef => ({
  key: `new:${label}`,
  label,
  kind,
  tone: "blue",
  next: null,
  restricted: false,
  highlight: false,
});
const shop: StageDef[] = [
  stage("Received", "open"),
  stage("On the bench", "open"),
  stage("Handed over", "won"),
  stage("Beyond repair", "lost"),
  stage("Customer withdrew", "stopped"),
];
const newTask = async (body: Record<string, unknown> = {}, who = boss) =>
  (await client(who).json("POST", "/api/tasks", { title: "Fix phone", ...body })).task;
const setStatus = (id: number, to: string, reason?: string, who = boss) =>
  client(who).post(`/api/tasks/${id}/status`, { status: to, reason });

describe("a company's own task statuses", () => {
  test("mean what they say: reports, reminders, repeats and finishing follow the meaning", async () => {
    await must("task", (c) => {
      c.stages = shop;
    });
    const t = await newTask({ dueDate: today, assigneeIds: [staff.id] });
    expect(t).toMatchObject({ status: "Received", closedAs: null });
    expect(await status(client(boss).post("/api/tasks", { title: "x", status: "Beyond repair" }))).toBe(400);
    expect(await status(client(boss).post("/api/tasks", { title: "x", status: "To Do" }))).toBe(400);
    await client(boss).json("PATCH", `/api/tasks/${t.id}`, { repeat: "daily" });
    expect(await checkDueTasks(staff.id, true)).toBe(1);

    expect(await status(setStatus(t.id, "Beyond repair"))).toBe(400); // needs a reason
    expect(await status(setStatus(t.id, "Customer withdrew"))).toBe(400);
    expect(await status(setStatus(t.id, "Handed over"))).toBe(200);
    const items = (await client(boss).json("GET", "/api/tasks")).items;
    expect(items.map((x: any) => [x.status, x.closedAs, x.completedAt !== null])).toEqual([
      ["Handed over", "won", true],
      ["Received", null, false], // the next one
    ]);
    const report = async (q: string) =>
      (
        await client(boss).json(
          "GET",
          `/api/reports/tasks?from=${addDays(today, -9)}&to=${addDays(today, 9)}&status=${q}`,
        )
      ).rows;
    expect((await report("done")).map((r: any) => r.status)).toEqual(["Handed over"]);
    expect(await report("open")).toHaveLength(1);
    const { figures } = await client(boss).json("GET", "/api/dashboard/numbers?keys=tasks_open,tasks_done");
    expect([figures.tasks_open.value, figures.tasks_done.value]).toEqual([1, 1]);

    await setStatus(items[1].id, "Customer withdrew", "Changed their mind");
    expect((await client(boss).json("GET", "/api/tasks")).items).toHaveLength(2); // cancelling ends the repeat
    const told = await db.select().from(notifications).where(eq(notifications.userId, staff.id));
    expect(told.map((n) => n.title)).toContain("A task was cancelled");
  });

  test("the ones the app needs can't all go, and records in a removed one are sent somewhere fitting", async () => {
    expect(
      await message(
        setup("task", (c) => {
          c.stages = shop.filter((s) => s.kind !== "stopped");
        }),
      ),
    ).toContain("cancelled");
    const t = await newTask();
    const done = await newTask({ status: "Complete" });
    const change = (c: RecordConfig) => {
      c.stages = shop;
    };
    const asked = await setup("task", change);
    expect(asked.status).toBe(409);
    expect((await asked.json()).error.stages.map((s: { key: string }) => s.key).sort()).toEqual([
      "Complete",
      "To Do",
    ]);
    const to = (todo: string, complete: string) => ({ moves: { "To Do": todo, Complete: complete } });
    expect(await message(setup("task", change, to("new:Handed over", "new:Handed over")))).toContain(
      "not finished",
    );
    await must("task", change, to("new:On the bench", "new:Handed over"));
    const rows = await db.select().from(workTasks).orderBy(workTasks.id);
    expect(rows.map((r) => [r.id, r.status, r.closedAs])).toEqual([
      [t.id, "On the bench", null],
      [done.id, "Handed over", "won"],
    ]);
  });

  test("changing what a status means changes the tasks in it", async () => {
    const t = await newTask({ status: "On Hold" });
    const turn = (kind: StageDef["kind"]) =>
      must("task", (c) => {
        c.stages.find((s) => s.key === "On Hold")!.kind = kind;
      });
    await turn("won");
    const row = async () => (await db.select().from(workTasks).where(eq(workTasks.id, t.id)))[0]!;
    expect(await row()).toMatchObject({ closedAs: "won" });
    expect((await row()).completedAt).not.toBeNull();
    await turn("open");
    expect(await row()).toMatchObject({ closedAs: null, completedAt: null });
  });

  test("where a status may go next, and who may use it, is kept to", async () => {
    await must("task", (c) => {
      const s = (key: string) => c.stages.find((x) => x.key === key)!;
      s("To Do").next = ["In Progress"];
      s("Complete").restricted = true;
    });
    const t = await newTask({}, staff);
    expect(await message(setStatus(t.id, "Planning", undefined, staff))).toContain("can go to In Progress");
    expect(await status(setStatus(t.id, "In Progress", undefined, staff))).toBe(200);
    expect(await message(setStatus(t.id, "Complete", undefined, staff))).toContain("Only a manager");
    expect(await status(setStatus(t.id, "Complete"))).toBe(200);
  });
});

describe("a company's own fields", () => {
  test("on tasks: kept, required, logged, copied when it repeats, and in the report", async () => {
    const config = await must("task", (c) => {
      addField(
        field("Machine", {
          type: "choice",
          required: true,
          inList: true,
          options: [
            { key: "new:1", label: "Lathe" },
            { key: "new:2", label: "Drill" },
          ],
        }),
      )(c);
      const p = c.fields.find((f) => f.key === "priority")!;
      p.label = "Urgency";
      p.options = [
        { key: "Urgent", label: "Today" },
        { key: "new:x", label: "This week" },
      ];
    });
    const key = keyOf(config, "Machine");
    const bad = await client(boss).post("/api/tasks", { title: "Oil it" });
    expect([bad.status, (await bad.json()).error.fields]).toEqual([400, { [key]: "Machine is required." }]);
    expect(await status(client(boss).post("/api/tasks", { title: "x", custom: { [key]: "Saw" } }))).toBe(400);
    const t = await newTask({ custom: { [key]: "Lathe" }, priority: "Urgent", dueDate: today });
    expect(t.custom).toEqual({ [key]: "Lathe" });
    expect(await status(client(boss).post("/api/tasks", { title: "Part", parentId: t.id }))).toBe(200);
    const save = (body: Record<string, unknown>) => client(boss).patch(`/api/tasks/${t.id}`, body);
    expect(await status(save({ custom: { [key]: "" } }))).toBe(400);
    expect(await status(save({ priority: "High" }))).toBe(400); // no longer offered
    expect(await status(save({ custom: { [key]: "Drill" }, repeat: "weekly" }))).toBe(200);
    const { events } = await client(boss).json("GET", `/api/tasks/${t.id}`);
    expect(events.map((e: { body: string }) => e.body)).toContain("set Machine to Drill");
    await setStatus(t.id, "Complete");
    const next = (await client(boss).json("GET", "/api/tasks")).items.at(-1);
    expect(next).toMatchObject({ status: "To Do", custom: { [key]: "Drill" } });
    const report = await client(boss).json("GET", `/api/reports/tasks?from=${today}&to=${today}`);
    expect(report.columns.map((c: { label: string }) => c.label)).toContain("Machine");
    expect(report.rows[0]).toMatchObject({ priority: "Today", [`c:${key}`]: "Drill" });
  });

  test("a task from before a field became required can still be edited", async () => {
    const t = await newTask();
    const config = await must("task", addField(field("Site", { required: true })));
    const save = (body: Record<string, unknown>) => status(client(boss).patch(`/api/tasks/${t.id}`, body));
    expect(await save({ title: "Renamed" })).toBe(200);
    const key = keyOf(config, "Site");
    expect(await save({ custom: { [key]: "Yard" } })).toBe(200);
    expect(await save({ custom: { [key]: "" } })).toBe(400);
  });

  test("on projects: own types, statuses and fields; a typed type still works", async () => {
    const config = await must("project", (c) => {
      c.names = { one: "Site", many: "Sites" };
      addField(field("Square feet", { type: "number" }))(c);
      const type = c.fields.find((f) => f.key === "projectType")!;
      type.options = [{ key: "new:a", label: "Villa" }];
      c.stages = [stage("Survey", "open"), stage("Keys given", "won")];
    });
    const key = keyOf(config, "Square feet");
    const make = (body: Record<string, unknown>) =>
      client(boss).post("/api/projects", { name: "Plot 9", projectManagerId: boss.id, ...body });
    expect(await status(make({}))).toBe(400); // the type is still required
    expect(await status(make({ projectType: "Villa", custom: { [key]: "wide" } }))).toBe(400);
    const { id } = await (await make({ projectType: "villa", custom: { [key]: "1,200" } })).json();
    const read = async () => (await db.select().from(projects).where(eq(projects.id, id)))[0]!;
    expect(await read()).toMatchObject({ projectType: "Villa", status: "Survey", custom: { [key]: 1200 } });
    expect(await status(make({ projectType: "Farm house" }))).toBe(200);
    expect(await status(client(boss).post(`/api/projects/${id}/status`, { status: "Completed" }))).toBe(400);
    await client(boss).json("POST", `/api/projects/${id}/status`, { status: "Keys given" });
    expect(await read()).toMatchObject({ closedAs: "won" });
    const list = await client(boss).json("GET", "/api/projects");
    expect(list.summary).toMatchObject({ active: 1, completed: 1 });
    const pdf = await client(boss).get(`/api/projects/${id}/report.pdf`);
    expect([pdf.status, pdf.headers.get("content-type")]).toEqual([200, "application/pdf"]);
  }, 30_000);

  test("on companies: own statuses everywhere one is made, fields, and filters", async () => {
    const config = await must("company", (c) => {
      c.names = { one: "Client", many: "Clients" };
      c.stages = [stage("Enquired", "open"), stage("Buying", "open")];
      addField(
        field("Region", {
          type: "choice",
          inList: true,
          options: [
            { key: "new:n", label: "North" },
            { key: "new:s", label: "South" },
          ],
        }),
      )(c);
      c.fields.find((f) => f.key === "phone")!.required = true;
    });
    const key = keyOf(config, "Region");
    const add = (body: Record<string, unknown>) =>
      client(staff).post("/api/companies", { name: "Acme", ...body });
    expect(await message(add({}))).toBe("Company phone is required.");
    const made = await (await add({ phone: "98", custom: { [key]: "North" } })).json();
    expect(made.message).toBe("Client 'Acme' added.");
    await client(staff).json("POST", "/api/companies", {
      name: "Zed",
      phone: "97",
      status: "Buying",
      custom: { [key]: "South" },
    });
    expect(await status(add({ phone: "9", status: "Prospect" }))).toBe(400);
    const list = await client(staff).json(
      "GET",
      `/api/companies?where=${encodeURIComponent(JSON.stringify({ [key]: "North" }))}`,
    );
    expect(list.items.map((x: any) => [x.name, x.status, x.extra])).toEqual([
      ["Acme", "Enquired", { [key]: "North" }],
    ]);
    expect(list.statusCounts).toEqual({ Enquired: 1, Buying: 0 });
    // A company made by adding a lead starts in the company's own first status too.
    await client(staff).json("POST", "/api/leads", {
      companyName: "From a lead",
      contactName: "Ravi",
      phone: "9000000000",
    });
    const rows = await db.select().from(companies).where(eq(companies.name, "From a lead"));
    expect(rows[0]!.status).toBe("Enquired");
  });

  test("hidden fields keep what is in them, and deleting one asks before erasing", async () => {
    const made = await client(boss).json("POST", "/api/companies", { name: "Acme", industry: "Steel" });
    const config = await must("company", (c) => {
      c.fields.find((f) => f.key === "industry")!.hidden = true;
      addField(field("Rating"))(c);
    });
    const key = keyOf(config, "Rating");
    const save = (body: Record<string, unknown>) =>
      client(boss).json("PATCH", `/api/companies/${made.id}`, { name: "Acme", ...body });
    await save({ industry: "Other", custom: { [key]: "A" } });
    const read = async () => (await db.select().from(companies).where(eq(companies.id, made.id)))[0]!;
    expect(await read()).toMatchObject({ industry: "Steel", custom: { [key]: "A" } });
    await save({ accountOwnerId: staff.id });
    expect((await read()).accountOwnerId).toBe(staff.id);
    await save({}); // left out: it stays
    expect((await read()).accountOwnerId).toBe(staff.id);
    const drop = (c: RecordConfig) => {
      c.fields = c.fields.filter((f) => f.key !== key);
    };
    expect((await setup("company", drop)).status).toBe(409);
    await must("company", drop, { erase: [key] });
    expect((await read()).custom).toEqual({});
  });

  test("files on these records open only for people who see the record", async () => {
    const config = await must("task", addField(field("Photo", { type: "file" })));
    const key = keyOf(config, "Photo");
    const form = new FormData();
    form.set("file", new File(["hello"], "note.txt"));
    const { file } = await (await client(staff).post("/api/files/task", form)).json();
    const t = await newTask({ custom: { [key]: file } }, staff);
    const other = await makeUser("telecaller", "Other");
    expect(await status(client(other).get(`/api/files/${file.id}`))).toBe(200); // a loose task is everyone's
    const { id } = await client(boss).json("POST", "/api/projects", {
      name: "Private",
      projectManagerId: boss.id,
      projectType: "Website",
    });
    await db.update(workTasks).set({ projectId: id, createdBy: boss.id }).where(eq(workTasks.id, t.id));
    expect(await status(client(other).get(`/api/files/${file.id}`))).toBe(404);
    expect(await status(client(boss).get(`/api/files/${file.id}`))).toBe(200);
  });

  test("a file goes when its record does, or the field it was uploaded into", async () => {
    const config = await must("task", addField(field("Photo", { type: "file" })));
    const key = keyOf(config, "Photo");
    const upload = async (name: string) => {
      const form = new FormData();
      form.set("file", new File([name], `${name}.txt`));
      const { file } = await (await client(staff).post("/api/files/task", form)).json();
      const [row] = await db.select().from(recordFiles).where(eq(recordFiles.id, file.id));
      return {
        value: file,
        id: file.id as number,
        onDisk: () => storage.exists(recordFileKey(row!.storedName)),
      };
    };
    const there = async (id: number) =>
      (await db.select().from(recordFiles).where(eq(recordFiles.id, id))).length === 1;

    // Deleting a task takes its own file and its subtask's.
    const [a, b, c, d] = [await upload("a"), await upload("b"), await upload("c"), await upload("d")];
    const task = await newTask({ custom: { [key]: a.value } }, staff);
    const sub = await newTask({ parentId: task.id }, staff);
    await client(staff).json("PATCH", `/api/tasks/${sub.id}`, { custom: { [key]: b.value } });
    const kept = await newTask({ custom: { [key]: c.value } }, staff);
    expect([a.onDisk(), b.onDisk()]).toEqual([true, true]);
    expect(await status(client(staff).delete(`/api/tasks/${task.id}`))).toBe(200);
    expect([await there(a.id), await there(b.id), a.onDisk(), b.onDisk()]).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect([await there(c.id), c.onDisk()]).toEqual([true, true]);

    // A record that went some other way is found by the hourly sweep; what is in use is left alone.
    const loose = await newTask({ custom: { [key]: d.value } }, staff);
    await db.delete(workTasks).where(eq(workTasks.id, loose.id));
    expect([await there(d.id), d.onDisk()]).toEqual([true, true]);
    expect(await clearOrphanedFiles()).toBe(1);
    expect([await there(d.id), d.onDisk()]).toEqual([false, false]);
    expect([await there(c.id), c.onDisk()]).toEqual([true, true]);

    // Deleting the field erases the files uploaded into it, on every record.
    await must(
      "task",
      (cfg) => {
        cfg.fields = cfg.fields.filter((f) => f.key !== key);
      },
      { erase: [key] },
    );
    expect([await there(c.id), c.onDisk()]).toEqual([false, false]);
    expect((await db.select().from(workTasks).where(eq(workTasks.id, kept.id)))[0]!.custom).toEqual({});
  });

  test("only managers change the setup", async () => {
    const all = await client(staff).json("GET", "/api/customize");
    for (const type of ["task", "project", "company"])
      expect(await status(client(staff).put(`/api/customize/records/${type}`, { ...all[type] }))).toBe(403);
    expect((await db.select().from(users)).length).toBe(2);
  });
});
