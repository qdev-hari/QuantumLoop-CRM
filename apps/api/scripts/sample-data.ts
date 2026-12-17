// Made-up data for trying the app: every module a company has, for every person in it.
//
//   bun scripts/sample-data.ts                  every company
//   bun scripts/sample-data.ts bright-loans     one
//
// For a local preview only: it refuses to run unless DEV_LOGIN is on and the database is on this
// computer, and it fills a company once. Most of it goes through the API as the person doing it, so the
// rules are the real ones; only what happened on earlier days is written straight in. Names, numbers and
// addresses are invented: the phone numbers start with 00000.
import { MODULE_KEYS, type ModuleKey, ROLE_TEMPLATES } from "@crm/shared/access";
import { closedStages, hasOptions, offered, stagesOf } from "@crm/shared/records";
import { addDays, istToDate, todayIst } from "@crm/shared/time";
import { and, eq, isNull } from "drizzle-orm";
import { createSession, SESSION_COOKIE } from "../src/auth/sessions";
import { databaseUrl, db } from "../src/db/client";
import {
  activityLogs,
  attendanceDays,
  attendanceHolidays,
  attendancePunches,
  attendanceRequests,
  callLogs,
  companies,
  contacts,
  fieldVisits,
  fieldWorkSessions,
  invoices,
  leadActivities,
  leads,
  personalReminders,
  projectActivities,
  projectMembers,
  projects,
  roles,
  users,
  workReports,
  workStatus,
  workTaskAssignees,
  workTaskEvents,
  workTasks,
  workTaskTags,
  workTaskTime,
} from "../src/db/schema";
import { env } from "../src/env";
import { clock } from "../src/modules/cases/visits";
import { leadConfig } from "../src/modules/customize/service";
import { buildServer } from "../src/server";
import { runInTenant, type Tenant } from "../src/tenancy/context";
import { allTenants, control, refreshTenants, tenantOrigin } from "../src/tenancy/registry";
import { tenants } from "../src/tenancy/schema";

const host = new URL(databaseUrl("postgres")).hostname;
if (!env.DEV_LOGIN || env.NODE_ENV === "production" || !["localhost", "127.0.0.1"].includes(host)) {
  console.error("Sample data is for a local preview only (DEV_LOGIN on, database on this computer).");
  process.exit(1);
}

const DONE = "Sample Data Added";
const server = buildServer();
const today = todayIst();
const ago = (n: number) => addDays(today, -n);
const on = (day: string, time: string) => istToDate(day, `${time}:00`);

// The same "random" choices every time.
let seed = 20261216;
const rand = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const int = (min: number, max: number) => min + Math.floor(rand() * (max - min + 1));
const one = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)]!;
const chance = (p: number) => rand() < p;
let dialled = 0;
const phone = () => `00000${String(10000 + ++dialled)}`;

const FIRST = [
  "Anil",
  "Bhavani",
  "Charan",
  "Divya",
  "Eswar",
  "Fatima",
  "Gopal",
  "Harika",
  "Imran",
  "Jyothi",
  "Kavya",
  "Lokesh",
  "Mounika",
  "Naveen",
  "Padma",
  "Rahul",
  "Swathi",
  "Teja",
  "Uma",
  "Yusuf",
];
const LAST = ["Sample", "Demo", "Example", "Trial"];
const person = () => `${one(FIRST)} ${one(LAST)}`;
const FIRMS = [
  "Sunrise Bakery",
  "Green Leaf Organics",
  "Metro Mobiles",
  "Lotus Dental Clinic",
  "Royal Furniture",
  "Blue Star Travels",
  "Silver Line Textiles",
  "City Fitness Gym",
  "Happy Kids School",
  "Golden Spice Foods",
  "Star Electricals",
  "Vision Opticals",
  "Coastal Seafoods",
  "Prime Realty",
  "Smart Tuition Centre",
  "Classic Motors",
];
const CITIES = ["Vijayawada", "Guntur", "Secunderabad", "Warangal", "Nellore"];
const AREAS = ["Benz Circle", "Gandhi Nagar", "Station Road", "Market Street", "Lake View Colony"];
const address = () => `${int(1, 99)}-${int(1, 20)}, ${one(AREAS)} (sample), ${one(CITIES)}`;

type Person = typeof users.$inferSelect & { cookie: string; modules: ModuleKey[] };

async function fill(tenant: Tenant) {
  const origin = tenantOrigin(tenant);
  const has = (m: ModuleKey) => tenant.modules.includes(m);
  const [before] = await db.select().from(activityLogs).where(eq(activityLogs.action, DONE)).limit(1);
  if (before) return console.log(`${tenant.slug}: already has sample data`);

  const problems: string[] = [];
  async function call(who: Person, method: string, path: string, body?: unknown): Promise<any> {
    const res = await server.request(`${origin}${path}`, {
      method,
      headers: {
        host: new URL(origin).host,
        origin,
        cookie: who.cookie,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) problems.push(`${who.name} ${method} ${path}: ${out?.error?.message ?? res.status}`);
    return res.ok ? out : null;
  }
  const everyone = async (): Promise<Person[]> => {
    const rows = await db.select().from(users).where(isNull(users.deactivatedAt)).orderBy(users.id);
    const out: Person[] = [];
    for (const u of rows) {
      const { token } = await createSession(db, u.id);
      const p = { ...u, cookie: `${SESSION_COOKIE}=${token}`, modules: [] as ModuleKey[] };
      p.modules = (await call(p, "GET", "/api/auth/me")).user.modules;
      out.push(p);
    }
    return out;
  };

  let people = await everyone();
  const boss = people.find((p) => p.role === "manager")!;

  // Cases need someone to work them: without any, two sample people with a role for it.
  if (has("cases") && !people.some((p) => p.role !== "manager" && p.modules.includes("cases"))) {
    const t = ROLE_TEMPLATES.find((r) => r.name === "Field Executive")!;
    const made = await call(boss, "POST", "/api/roles", {
      ...t,
      name: "Recovery Executive",
      level: "telecaller",
      modules: t.modules.filter(has),
    });
    const roleId =
      made?.role.id ?? (await db.select().from(roles).where(eq(roles.name, "Recovery Executive")))[0]?.id;
    for (const name of ["Meena Sample", "Arjun Sample"])
      await call(boss, "POST", "/api/users", {
        name,
        email: `${name.split(" ")[0]!.toLowerCase()}.sample@example.com`,
        roleIds: [roleId],
      });
    people = await everyone();
  }
  // Their attendance starts before the sample month, or its days would not count.
  for (const p of people)
    if (!p.joinedOn)
      await db
        .update(users)
        .set({ joinedOn: ago(60) })
        .where(eq(users.id, p.id));
  const using = (m: ModuleKey) => people.filter((p) => p.modules.includes(m));
  const others = people.filter((p) => p.id !== boss.id);

  // ---------- companies, contacts, leads, calls ----------
  const clients: Array<typeof companies.$inferSelect> = [];
  const leadIds: number[] = [];
  if (has("leads") || has("companies")) {
    const config = await leadConfig();
    const open = config.stages.filter((s) => s.kind === "open").map((s) => s.key);
    const [won, lost] = [stagesOf(config, "won"), stagesOf(config, "lost")];
    const closed = closedStages(config);
    const options = (key: string) =>
      offered(config.fields.find((f) => f.key === key)?.options ?? [], null).map((o) => o.value);
    const owners = using("leads").length ? using("leads") : [boss];
    for (const [i, name] of FIRMS.entries()) {
      const created = on(ago(int(0, 28)), `1${int(0, 6)}:${int(10, 55)}`);
      const stage = i < 3 && won.length ? won[0]! : i === 3 && lost.length ? lost[0]! : one(open);
      const owner = owners[i % owners.length]!;
      const [firm] = await db
        .insert(companies)
        .values({
          name,
          industry: "Sample industry",
          phone: phone(),
          email: `hello@${name.toLowerCase().replace(/\W+/g, "")}.example.com`,
          address: address(),
          city: one(CITIES),
          state: "Andhra Pradesh",
          status: won.includes(stage) ? "Customer" : "Prospect",
          accountOwnerId: owner.id,
          createdAt: created,
        })
        .returning();
      clients.push(firm!);
      const contactName = person();
      const [contact] = await db
        .insert(contacts)
        .values({
          companyId: firm!.id,
          name: contactName,
          designation: one(["Owner", "Manager", "Accountant"]),
          phone: phone(),
          email: `contact${i}@example.com`,
          isPrimary: true,
          createdAt: created,
        })
        .returning();
      const custom: Record<string, unknown> = {};
      for (const f of config.fields) {
        if (f.builtIn || f.hidden) continue;
        const keys = offered(f.options, null).map((o) => o.value);
        if (f.type === "choice") custom[f.key] = one(keys);
        else if (hasOptions(f.type)) custom[f.key] = keys.slice(0, 2);
        else if (f.type === "money") custom[f.key] = int(1, 40) * 50_000;
        else if (f.type === "number") custom[f.key] = int(1, 60);
        else if (f.type === "yes_no") custom[f.key] = chance(0.6);
        else if (f.type === "date") custom[f.key] = ago(int(0, 30));
        else if (f.type === "person") custom[f.key] = owner.id;
        else if (f.type === "text" || f.type === "long_text") custom[f.key] = "Sample text";
      }
      const [lead] = await db
        .insert(leads)
        .values({
          name: contactName,
          phone: contact!.phone!,
          email: contact!.email,
          source: one(["Referral", "Website", "Walk-in", "Facebook"]),
          stage,
          tags: one(["sample", "sample, hot", "sample, budget"]),
          followUpDate: closed.includes(stage) ? null : addDays(today, int(-3, 6)),
          ownerId: owner.id,
          companyId: firm!.id,
          contactId: contact!.id,
          designation: contact!.designation,
          interestLevel: options("interestLevel").length ? one(options("interestLevel")) : null,
          priority: options("priority").length ? one(options("priority")) : null,
          lostReason: lost.includes(stage)
            ? (offered(config.lists.lostReasons, null)[0]?.value ?? null)
            : null,
          requirementNotes: "Made-up lead for trying the app.",
          custom: custom as never,
          createdAt: created,
          updatedAt: created,
        })
        .returning();
      leadIds.push(lead!.id);
      await db.insert(leadActivities).values({
        leadId: lead!.id,
        event: "Lead Created",
        userId: owner.id,
        userName: owner.name,
        createdAt: created,
      });
      const outcomes = offered(config.lists.callOutcomes, null).map((o) => o.value);
      for (let k = int(0, 3); k > 0 && outcomes.length; k -= 1) {
        const at = k === 1 ? on(today, `09:${int(10, 59)}`) : on(ago(int(1, 10)), `1${int(0, 6)}:15`);
        const outcome = one(outcomes);
        await db
          .insert(callLogs)
          .values({ leadId: lead!.id, userId: owner.id, outcome, note: "Sample call", createdAt: at });
        await db.insert(leadActivities).values({
          leadId: lead!.id,
          event: "Call Logged",
          detail: `${outcome}: Sample call`,
          userId: owner.id,
          userName: owner.name,
          createdAt: at,
        });
      }
    }
  }

  // ---------- field sales ----------
  const reps = people.filter((p) => p.role === "field_sales" && p.modules.includes("field_visits"));
  for (const rep of reps) {
    const visit = async (
      day: string,
      time: string,
      i: number,
      more: Partial<typeof fieldVisits.$inferInsert> = {},
    ) => {
      const firm = clients[i % clients.length];
      await db.insert(fieldVisits).values({
        companyId: firm?.id,
        leadId: leadIds[i % Math.max(1, leadIds.length)],
        assignedTo: rep.id,
        createdBy: boss.id,
        origin: "manager_assigned",
        scheduledDate: day,
        scheduledTime: time,
        locationAddress: firm?.address ?? address(),
        purpose: one(["Product demo", "Collect documents", "Discuss the proposal"]),
        contactPerson: person(),
        contactPhone: phone(),
        ...more,
      });
    };
    for (const [i, back] of [6, 4, 2, 1].entries()) {
      const day = ago(back);
      const [s] = await db
        .insert(fieldWorkSessions)
        .values({
          userId: rep.id,
          workDate: day,
          startedAt: on(day, "09:30"),
          endedAt: on(day, "17:30"),
          endSource: "executive",
          status: "closed",
        })
        .onConflictDoNothing()
        .returning();
      const done = {
        sessionId: s?.id,
        checkinAt: on(day, "11:05"),
        checkinLat: 16.5062,
        checkinLng: 80.648,
        checkinAccuracy: 18,
        locationStatus: "captured",
        completedAt: on(day, "11:50"),
        submittedAt: on(day, "11:50"),
        peopleMet: person(),
        discussion: "Sample notes from the visit.",
        outcome: one(["Interested", "Follow-up Required", "Proposal Requested"]),
        nextAction: "Call back with a price",
        followUpDate: addDays(today, int(0, 4)),
        noCardReason: "No card available",
      };
      if (back === 1)
        await visit(day, "11:00", i, { ...done, status: "review_pending", reviewStatus: "pending" });
      else if (back === 2)
        await visit(day, "11:00", i, {
          ...done,
          status: "needs_correction",
          reviewStatus: "returned",
          reviewedBy: boss.id,
          reviewedAt: on(day, "18:00"),
          reviewComment: "Please add whom you met.",
        });
      else
        await visit(day, "11:00", i, {
          ...done,
          status: "completed",
          reviewStatus: "accepted",
          reviewedBy: boss.id,
          reviewedAt: on(day, "18:00"),
        });
    }
    await visit(today, "16:00", 4);
    await visit(addDays(today, 1), "11:00", 5);
    await visit(addDays(today, 3), "15:00", 6);
  }

  // ---------- projects and tasks ----------
  const taskPeople = using("tasks");
  const projectIds: number[] = [];
  if (has("projects"))
    for (const [i, name] of [
      "Sample: Website redesign",
      "Sample: Office move",
      "Sample: Staff training",
      "Sample: Mobile app",
    ].entries()) {
      const [p] = await db
        .insert(projects)
        .values({
          name,
          companyId: clients[i]?.id ?? null,
          projectManagerId: boss.id,
          projectType: "Internal",
          status: ["In Progress", "Planning", "Client Review", "Completed"][i]!,
          closedAs: i === 3 ? "won" : null,
          priority: ["High", "Medium", "Low", "Medium"][i]!,
          startDate: ago(25),
          targetDate: addDays(today, [10, 30, -2, -5][i]!),
          budget: 100_000 * (i + 1),
          description: "Made-up project for trying the app.",
          createdBy: boss.id,
          createdAt: on(ago(25), "10:00"),
        })
        .returning();
      projectIds.push(p!.id);
      await db
        .insert(projectMembers)
        .values(using("projects").map((u) => ({ projectId: p!.id, userId: u.id })));
      await db.insert(projectActivities).values({
        projectId: p!.id,
        userId: boss.id,
        event: "Project Created",
        createdAt: on(ago(25), "10:00"),
      });
    }
  if (has("tasks")) {
    const TITLES = [
      "Prepare the weekly report",
      "Call the supplier",
      "Update the price list",
      "Check the stock room",
      "Send reminders",
      "Review the draft",
      "File last month's bills",
      "Plan Friday's meeting",
    ];
    for (const [pi, p] of taskPeople.entries())
      for (let i = 0; i < 6; i += 1) {
        const status = ["To Do", "In Progress", "Complete", "To Do", "At Risk", "Complete"][i]!;
        const due = addDays(today, [0, 1, -2, -3, 4, -1][i]!);
        const finished = status === "Complete" ? on(due, "16:00") : null;
        const [t] = await db
          .insert(workTasks)
          .values({
            title: `Sample: ${TITLES[(i + pi * 3) % TITLES.length]}`,
            description: "Made-up task for trying the app.",
            status,
            priority: one(["Urgent", "High", "Normal", "Low"]),
            projectId: i % 2 && projectIds.length ? projectIds[i % 3] : null,
            startDate: addDays(due, -2),
            dueDate: due,
            dueTime: i === 0 ? "17:00" : null,
            estimateMinutes: 60 * int(1, 5),
            createdBy: boss.id,
            createdAt: on(ago(7), "10:30"),
            completedAt: finished,
            closedAs: finished ? "won" : null,
          })
          .returning();
        await db.insert(workTaskAssignees).values({ taskId: t!.id, userId: p.id });
        await db.insert(workTaskTags).values({ taskId: t!.id, tag: one(["office", "client", "finance"]) });
        await db.insert(workTaskEvents).values([
          { taskId: t!.id, userId: boss.id, body: "Created this task", createdAt: on(ago(7), "10:30") },
          {
            taskId: t!.id,
            userId: p.id,
            kind: "comment",
            body: "Sample comment: working on it.",
            createdAt: on(ago(1), "12:00"),
          },
        ]);
        if (i === 1)
          await db.insert(workTasks).values(
            ["First half", "Second half"].map((title, k) => ({
              parentId: t!.id,
              title,
              status: k ? "To Do" : "Complete",
              completedAt: k ? null : on(ago(1), "15:00"),
              closedAs: k ? null : ("won" as const),
              createdBy: p.id,
            })),
          );
        if (i < 3) {
          const day = ago(i);
          const seconds = int(30, 150) * 60;
          const start = on(day, i ? "14:00" : "09:30");
          await db.insert(workTaskTime).values({
            taskId: t!.id,
            userId: p.id,
            startedAt: start,
            endedAt: new Date(start.getTime() + seconds * 1000),
            seconds,
          });
        }
      }
  }

  // ---------- attendance ----------
  if (has("attendance")) {
    await db
      .insert(attendanceHolidays)
      .values([
        { day: ago(9), name: "Sample holiday", createdBy: boss.id },
        { day: addDays(today, 9), name: "Sample: Christmas holiday", createdBy: boss.id },
      ])
      .onConflictDoNothing();
    const staff = using("attendance");
    for (const [pi, p] of staff.entries()) {
      for (let back = 25; back >= 1; back -= 1) {
        const day = ago(back);
        const sunday = new Date(`${day}T00:00:00Z`).getUTCDay() === 0;
        if (sunday || back === 9 || chance(0.07)) continue;
        const wfh = chance(0.12);
        await db
          .insert(attendanceDays)
          .values({
            userId: p.id,
            day,
            mode: wfh ? "wfh" : "office",
            punchInAt: on(day, `09:${int(10, 45)}`),
            // Now and then someone forgets to punch out.
            punchOutAt: chance(0.05) ? null : on(day, `18:${int(10, 40)}`),
            ...(wfh && back > 2
              ? { decision: "approved", decidedBy: boss.id, decidedAt: on(day, "19:00") }
              : {}),
          })
          .onConflictDoNothing();
      }
      if (p.id === boss.id) continue;
      // Today: some are in, so the others can try it.
      if (pi % 2 === 0) {
        const at = on(today, "09:20");
        const [row] = await db
          .insert(attendanceDays)
          .values({ userId: p.id, day: today, mode: pi % 4 === 0 ? "wfh" : "office", punchInAt: at })
          .onConflictDoNothing()
          .returning();
        if (row)
          await db.insert(attendancePunches).values({
            userId: p.id,
            day: today,
            kind: "in",
            at,
            note: "Sample: my camera was not working",
            needsReview: true,
          });
      }
      await db.insert(attendanceRequests).values([
        {
          userId: p.id,
          kind: "leave",
          day: addDays(today, 12 + pi),
          endDay: addDays(today, 13 + pi),
          leaveType: one(["casual", "sick", "other"]),
          reason: "Sample: family function",
        },
        ...(pi % 3 === 1
          ? [
              {
                userId: p.id,
                kind: "leave",
                status: "approved",
                day: addDays(today, 20 + pi),
                endDay: addDays(today, 20 + pi),
                leaveType: "casual",
                reason: "Sample: personal work",
                decidedBy: boss.id,
                decidedAt: new Date(),
              },
            ]
          : []),
      ]);
    }
  }

  // ---------- reminders, team work, chat ----------
  for (const p of using("reminders"))
    await db.insert(personalReminders).values([
      { userId: p.id, title: "Sample: call the bank", remindAt: on(today, "10:00") },
      { userId: p.id, title: "Sample: tea with the team", remindAt: on(today, "20:30") },
      {
        userId: p.id,
        title: "Sample: weekly review",
        remindAt: on(addDays(today, 2), "10:00"),
        repeatUnit: "week",
      },
      { userId: p.id, title: "Sample: renew the insurance", remindAt: on(addDays(today, 6), "11:00") },
      { userId: p.id, title: "Sample: submit the forms", remindAt: on(ago(2), "11:00"), completed: true },
    ]);
  for (const [i, p] of using("team_work").entries()) {
    if (i % 2 === 0)
      await db
        .insert(workStatus)
        .values({ userId: p.id, projectId: projectIds[i % 3] ?? null, note: "Sample: working on this" })
        .onConflictDoNothing();
    for (const back of [1, 2, 3])
      await db
        .insert(workReports)
        .values({
          userId: p.id,
          day: ago(back),
          done: "Sample: finished the calls and the report.",
          blockers: back === 2 ? "Waiting for the price list." : "",
          plan: "Start the next batch.",
          submittedAt: on(ago(back), "18:15"),
        })
        .onConflictDoNothing();
  }
  if (has("chat")) {
    const talkers = using("chat");
    const say = (from: Person, to: string, body: string) =>
      call(from, "POST", `/api/chat/${to}/messages`, { body, clientId: crypto.randomUUID() });
    for (const p of talkers.filter((x) => x.id !== boss.id)) {
      await say(boss, String(p.id), `Hi ${p.name.split(" ")[0]}, this is a sample message.`);
      await say(p, String(boss.id), "Thank you, I can see it.");
      await say(boss, String(p.id), "Great. Please check your tasks for today.");
    }
    if (talkers.length > 2) {
      const made = await call(boss, "POST", "/api/chat/groups", {
        name: "Sample team group",
        memberIds: talkers.filter((x) => x.id !== boss.id).map((x) => x.id),
      });
      if (made)
        for (const p of talkers.slice(0, 4))
          await say(p, `groups/${made.group.id}`, `Good morning from ${p.name.split(" ")[0]} (sample).`);
    }
  }

  // ---------- invoices and renewals ----------
  if (has("invoices"))
    for (let i = 0; i < 8; i += 1) {
      const back = [0, 2, 5, 8, 14, 30, 45, 60][i]!;
      const day = ago(back);
      const firm = clients[i]!;
      const rate = int(5, 60) * 1000;
      const made = await call(boss, "POST", "/api/invoices", {
        invoiceNo: "",
        invoiceDate: `${day.split("-").reverse().join("/")} 11:00 AM`,
        companyId: firm.id,
        billName: firm.name,
        billAddress: firm.address ?? "",
        shipState: "Andhra Pradesh",
        notes: "Made-up invoice for trying the app.",
        cgstPct: 9,
        sgstPct: 9,
        igstPct: 0,
        receivedAmount: i % 3 === 0 ? Math.round(rate * 1.18) : i % 3 === 1 ? Math.round(rate / 2) : 0,
        items: [{ name: "Sample service", code: "998314", qty: 1, rate, taxPct: 18 }],
      });
      if (made)
        await db
          .update(invoices)
          .set({ createdAt: on(day, "11:00") })
          .where(eq(invoices.id, made.id));
    }
  if (has("renewals"))
    for (const [i, [type, name, due]] of (
      [
        ["domain", "sample-bakery.example", -4],
        ["hosting", "Sample hosting plan", 3],
        ["email", "Sample mailboxes", 9],
        ["amc", "Sample yearly support", 25],
        ["ssl", "sample-clinic.example", 50],
        ["domain", "sample-travels.example", 120],
      ] as const
    ).entries())
      await call(boss, "POST", "/api/renewals", {
        companyId: clients[i]!.id,
        type,
        name,
        vendor: "Sample vendor",
        cycleMonths: 12,
        nextDue: addDays(today, due),
        clientPrice: 1500 * (i + 1),
        vendorCost: 900 * (i + 1),
        ownerId: one(using("renewals")).id,
      });

  // ---------- recovery cases ----------
  if (has("cases")) {
    const realNow = clock.now;
    const at = (day: string, time: string) => {
      clock.now = () => on(day, time);
    };
    const lenders: number[] = [];
    for (const name of ["Sample Bank", "Example Finance"]) {
      const r = await call(boss, "POST", "/api/cases/lenders", { name });
      if (r) lenders.push(r.id);
    }
    const options = await call(boss, "GET", "/api/cases/options");
    const ids: number[] = options.lenders
      .filter((l: { closed: boolean }) => !l.closed)
      .map((l: { id: number }) => l.id);
    const lender = () => (lenders.length ? one(lenders) : one(ids));
    const workers = people.filter((p) => p.modules.includes("cases") && p.role !== "manager");
    const keepers = workers.filter((p) => options.people.find((o: any) => o.id === p.id)?.manages);
    const visitors = workers.filter((p) => !keepers.includes(p));
    const DOOR = { lat: 16.5062, lng: 80.648, accuracy: 14 };

    for (const [vi, v] of visitors.entries()) {
      const keeper = keepers.find((k) => k.branchId === v.branchId) ?? boss;
      for (let i = 0; i < 6; i += 1) {
        const made = await call(keeper, "POST", "/api/cases", {
          lenderId: lender(),
          borrowerName: person(),
          reference: `SAMPLE-${vi + 1}${i + 1}`,
          loanAccount: `0000${int(10000000, 99999999)}`,
          loanCategory: one(["Home loan", "Vehicle loan", "Personal loan", "Business loan"]),
          priority: ["High", "Medium", "Low"][i % 3],
          amountDue: int(2, 60) * 5000,
          phone: phone(),
          address: address(),
          area: one(AREAS),
          mandateRef: `SAMPLE/AUTH/${vi + 1}${i + 1}`,
          instructions: "Made-up case for trying the app.",
          noticeOn: ago(15),
          branchId: v.branchId,
          // One of them waits for someone to assign it.
          assigneeId: i === 5 ? null : v.id,
        });
        if (!made || i === 5) continue;
        const id = made.id as number;
        const plan = async (day: string, timeFrom: string | null = null) =>
          (await call(keeper, "POST", `/api/cases/${id}/visits`, { assigneeId: v.id, day, timeFrom }))?.id;
        const go = async (day: string, result: Record<string, unknown>) => {
          at(day, "11:00");
          const visit = await plan(day, "11:00");
          if (!visit) return;
          await call(v, "POST", `/api/cases/visits/${visit}/start`, { fix: DOOR, reason: "Sample reason" });
          at(day, "11:35");
          await call(v, "POST", `/api/cases/visits/${visit}/submit`, {
            clientId: crypto.randomUUID(),
            at: DOOR,
            ...result,
          });
        };
        const spoke = { status: "completed", outcome: "Borrower Contacted", remark: "Sample: met at home." };
        if (i === 0) {
          await go(ago(8), {
            ...spoke,
            pinHere: true,
            followUp: { day: ago(2), reason: "Sample: call about papers" },
          });
          at(today, "09:30");
          await plan(today, "16:00");
        } else if (i === 1) {
          await go(ago(5), {
            status: "unsuccessful",
            failReason: "Borrower unavailable",
            remark: "Sample: door locked.",
          });
          await go(ago(2), {
            ...spoke,
            outcome: "Payment Commitment Recorded",
            promise: { amount: 10_000, day: today, note: "Sample promise" },
          });
        } else if (i === 2) {
          await go(ago(3), {
            ...spoke,
            outcome: "Payment Reported",
            paid: {
              amount: 7500,
              day: ago(4),
              channel: "Bank branch",
              reference: "SAMPLE RECEIPT",
              note: "",
            },
          });
          at(today, "09:30");
          await plan(addDays(today, 2), "10:30");
        } else if (i === 3) {
          // Planned for yesterday and nobody went.
          at(ago(1), "09:00");
          await plan(ago(1));
          at(today, "09:30");
          await call(v, "POST", `/api/cases/${id}/followups`, {
            day: today,
            reason: "Sample: ask for a new date",
          });
        } else {
          await go(ago(6), spoke);
          at(today, "09:30");
          await call(keeper, "POST", `/api/cases/${id}/stage`, {
            stage: "Closed",
            reason: "Settled with the bank",
            note: "Sample: settled, closed by the bank's letter.",
          });
        }
      }
    }
    clock.now = realNow;
  }

  await db.insert(activityLogs).values({
    userId: boss.id,
    userName: boss.name,
    action: DONE,
    entityType: "company_settings",
    entityLabel: tenant.name,
    details: "Made-up data for trying the app",
  });
  console.log(
    `${tenant.slug}: filled for ${people.map((p) => p.name).join(", ")} (${others.length + 1} people)`,
  );
  for (const p of [...new Set(problems)].slice(0, 15)) console.log(`   ! ${p}`);
}

const wanted = process.argv.slice(2).filter((a) => !a.startsWith("--"));
// --all-modules: put every module in the plan of the companies named, so everything can be tried there.
if (process.argv.includes("--all-modules")) {
  if (!wanted.length) throw new Error("Name the companies to switch every module on for.");
  for (const slug of wanted)
    await control
      .update(tenants)
      .set({ modules: [...MODULE_KEYS], modulesOff: [] })
      .where(and(eq(tenants.slug, slug), eq(tenants.isPrimary, false)));
  await refreshTenants();
}
for (const t of await allTenants())
  if (t.status === "active" && (!wanted.length || wanted.includes(t.slug)))
    await runInTenant(t, () => fill(t));
process.exit(0);
