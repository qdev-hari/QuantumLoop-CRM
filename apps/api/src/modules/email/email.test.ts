import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createServer, type Server, type Socket } from "node:net";
import { emailEvent, standardDesign } from "@crm/shared/email";
import { addDays, istToDate } from "@crm/shared/time";
import { eq } from "drizzle-orm";
import { db } from "../../db/client";
import {
  activityLogs,
  attendanceHolidays,
  attendanceSettings,
  emailOutbox,
  emailSettings,
  notifications,
  users,
  workTaskAssignees,
  workTasks,
} from "../../db/schema";
import { client, makeUser, resetDb, type TestUser } from "../../test/helpers";
import { notify } from "../notifications/service";
import { queueDailyTasks } from "./daily";
import { deliver } from "./deliver";
import { isPrivate, mailHost } from "./host";
import { emailLogo } from "./logo";

// ---------- a mail server of our own ----------

type Got = { from: string; to: string; data: string };
const inbox: Got[] = [];
let refuse: "" | "login" | "person" | "later" = "";
let logins: string[] = [];
const open = new Set<Socket>();

const server: Server = createServer((socket) => {
  open.add(socket);
  socket.on("close", () => open.delete(socket));
  socket.on("error", () => {});
  let mail: Got = { from: "", to: "", data: "" };
  let reading = false;
  let rest = "";
  const say = (s: string) => socket.write(`${s}\r\n`);
  say("220 test");
  socket.on("data", (chunk) => {
    rest += chunk.toString("utf8");
    for (;;) {
      if (reading) {
        const end = rest.indexOf("\r\n.\r\n");
        if (end < 0) return;
        mail.data = rest.slice(0, end);
        rest = rest.slice(end + 5);
        reading = false;
        inbox.push(mail);
        mail = { from: "", to: "", data: "" };
        say("250 ok");
        continue;
      }
      const nl = rest.indexOf("\r\n");
      if (nl < 0) return;
      const line = rest.slice(0, nl);
      rest = rest.slice(nl + 2);
      if (/^EHLO/i.test(line)) socket.write("250-test\r\n250 AUTH PLAIN\r\n");
      else if (/^AUTH PLAIN/i.test(line)) {
        logins.push(Buffer.from(line.slice(11), "base64").toString("utf8").replaceAll("\0", "|"));
        say(refuse === "login" ? "535 wrong password" : "235 ok");
      } else if (/^MAIL FROM/i.test(line)) {
        mail.from = line;
        say("250 ok");
      } else if (/^RCPT TO/i.test(line)) {
        mail.to = /<(.+)>/.exec(line)![1]!;
        say(refuse === "person" ? "550 no such person" : refuse === "later" ? "451 try later" : "250 ok");
      } else if (/^DATA/i.test(line)) {
        reading = true;
        say("354 go");
      } else if (/^QUIT/i.test(line)) {
        say("221 bye");
        socket.end();
      } else say("250 ok");
    }
  });
});
await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
const port = (server.address() as { port: number }).port;
afterAll(() => {
  for (const s of open) s.destroy();
  server.close();
});

const smtp = (over: Record<string, unknown> = {}) => ({
  host: "127.0.0.1",
  port,
  security: "none",
  username: "crm",
  password: "s3cret-pass",
  fromName: "Acme CRM",
  fromEmail: "crm@acme.test",
  replyTo: "",
  dailyAt: "09:00",
  ...over,
});

let boss: TestUser;
let staff: TestUser;
beforeEach(async () => {
  await resetDb();
  inbox.length = 0;
  logins = [];
  refuse = "";
  boss = await makeUser("manager", "Ravi Kumar");
  staff = await makeUser("telecaller", "Asha Rao");
});
afterEach(() => {
  refuse = "";
});
async function switchOn() {
  const saved = await client(boss).json("PUT", "/api/email/smtp", smtp());
  expect(saved.works).toBe(true);
  await client(boss).json("PUT", "/api/email/enabled", { enabled: true });
}
const assign = (over: Record<string, unknown> = {}) =>
  client(boss).json("POST", "/api/tasks", {
    title: "Prepare the report",
    assigneeIds: [staff.id],
    ...over,
  });
const outbox = () => db.select().from(emailOutbox).orderBy(emailOutbox.id);
/** The readable part of what arrived. */
const words = (m: Got) =>
  m.data
    .replace(/=\r\n/g, "")
    .replace(/(=[0-9A-F]{2})+/g, (x) => Buffer.from(x.replaceAll("=", ""), "hex").toString("utf8"));

describe("setting up", () => {
  test("only managers see or change it", async () => {
    for (const [method, path, body] of [
      ["GET", "/api/email", undefined],
      ["GET", "/api/email/sent", undefined],
      ["PUT", "/api/email/smtp", smtp()],
      ["PUT", "/api/email/enabled", { enabled: true }],
      ["PUT", "/api/email/design", standardDesign()],
      [
        "PUT",
        "/api/email/events/task_assigned",
        { enabled: false, template: emailEvent("task_assigned")!.template },
      ],
      ["POST", "/api/email/test", { to: "x@y.test" }],
    ] as const) {
      const c = client(staff);
      const res =
        method === "GET"
          ? await c.get(path)
          : method === "PUT"
            ? await c.put(path, body as never)
            : await c.post(path, body as never);
      expect([path, res.status]).toEqual([path, 403]);
    }
  });

  test("it can't be switched on before the connection has worked", async () => {
    expect((await client(boss).put("/api/email/enabled", { enabled: true })).status).toBe(409);
    refuse = "login";
    const bad = await client(boss).json("PUT", "/api/email/smtp", smtp());
    expect(bad.works).toBe(false);
    expect(bad.problem).toContain("user name or password");
    expect((await client(boss).put("/api/email/enabled", { enabled: true })).status).toBe(409);
    refuse = "";
    await switchOn();
    expect(logins.at(-1)).toBe("|crm|s3cret-pass");
  });

  test("the password is sealed, never shown or logged, and not sent to another server", async () => {
    await switchOn();
    const [row] = await db.select().from(emailSettings);
    expect(row!.passwordSealed).toStartWith("v1.");
    const seen = await (await client(boss).get("/api/email")).text();
    expect(seen).not.toContain("s3cret-pass");
    expect(seen).not.toContain(row!.passwordSealed!);
    expect(JSON.parse(seen).smtp.hasPassword).toBe(true);
    const log = JSON.stringify(await db.select().from(activityLogs));
    expect(log).toContain("Email Settings Changed");
    expect(log).not.toContain("s3cret-pass");
    expect(log).not.toContain(row!.passwordSealed!);
    // Left blank it is kept, but only for the same server and user.
    expect((await client(boss).put("/api/email/smtp", smtp({ password: "", fromName: "New" }))).status).toBe(
      200,
    );
    for (const over of [{ host: "localhost" }, { username: "other" }]) {
      const res = await client(boss).put("/api/email/smtp", smtp({ password: "", ...over }));
      expect(res.status).toBe(400);
      expect((await res.json()).error.fields.password).toContain("again");
    }
  });

  test("wrong values are refused by name", async () => {
    const res = await client(boss).put(
      "/api/email/smtp",
      smtp({ host: "http://x", fromEmail: "nobody", replyTo: "a b@c.test", dailyAt: "25:00" }),
    );
    expect(res.status).toBe(400);
    expect(Object.keys((await res.json()).error.fields).sort()).toEqual([
      "dailyAt",
      "fromEmail",
      "host",
      "replyTo",
    ]);
  });

  test("a company can't reach this server's own network through it", async () => {
    for (const ip of [
      "127.0.0.1",
      "10.1.2.3",
      "172.20.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "fe80::1",
      "fd00::1",
      "2002:7f00:1::",
      "not an address",
    ])
      expect([ip, isPrivate(ip)]).toEqual([ip, true]);
    for (const ip of ["8.8.8.8", "172.15.0.1", "172.32.0.1", "2606:4700::1111", "2a00:1450:4001::6c"])
      expect([ip, isPrivate(ip)]).toEqual([ip, false]);
    await expect(mailHost("localhost", true)).rejects.toThrow("public internet");
    await expect(mailHost("127.0.0.1", true)).rejects.toThrow("public internet");
    expect(await mailHost("8.8.8.8", true)).toBe("8.8.8.8");
  });
});

describe("sending", () => {
  test("a task given to someone is emailed to them", async () => {
    await assign(); // before it is on: nothing is kept for later
    expect(await outbox()).toHaveLength(0);
    await switchOn();
    await assign({ title: "Report for <Q4> ₹", dueDate: "2027-01-05", priority: "High" });
    expect((await outbox()).map((r) => [r.kind, r.userId, r.status])).toEqual([
      ["task_assigned", staff.id, "waiting"],
    ]);
    expect(await deliver()).toBe(1);
    expect(inbox).toHaveLength(1);
    const mail = inbox[0]!;
    expect(mail.to).toBe(staff.email);
    expect(mail.data).toContain("From: Acme CRM <crm@acme.test>");
    const text = words(mail);
    expect(text).toContain("Hello Asha!");
    expect(text).toContain("Ravi Kumar assigned you a task");
    expect(text).toContain("Report for &lt;Q4&gt; ₹");
    expect(text).toContain("5 Jan 2027");
    expect(text).toMatch(/\/tasks\/2"/);
    expect(mail.data).toContain("Content-ID: <logo>");
    const [row] = await outbox();
    expect(row).toMatchObject({
      status: "sent",
      toEmail: staff.email,
      subject: "New task: Report for <Q4> ₹",
    });
    expect(await deliver()).toBe(0);
  });

  test("a change that is undone sends nothing", async () => {
    await switchOn();
    await db
      .transaction(async (tx) => {
        await notify(tx, { userId: staff.id, kind: "task_assigned", title: "x" });
        throw new Error("undo");
      })
      .catch(() => {});
    expect(await outbox()).toHaveLength(0);
  });

  test("not to someone who switched it off, left, or has no address, nor what the company switched off", async () => {
    await switchOn();
    await client(staff).json("PUT", "/api/email/mine", { off: ["task_assigned", "nonsense"] });
    expect((await client(staff).json("GET", "/api/email/mine")).off).toEqual(["task_assigned"]);
    await assign();
    await client(staff).json("PUT", "/api/email/mine", { off: [] });
    await db.update(users).set({ email: null }).where(eq(users.id, staff.id));
    await assign();
    await db.update(users).set({ email: "asha@acme.test" }).where(eq(users.id, staff.id));
    const { template } = emailEvent("task_assigned")!;
    await client(boss).json("PUT", "/api/email/events/task_assigned", { enabled: false, template });
    await assign();
    expect(await outbox()).toHaveLength(0);
    // The app's own notification still comes every time.
    expect(await db.select().from(notifications)).toHaveLength(3);
    await client(boss).json("PUT", "/api/email/events/task_assigned", { enabled: true, template });
    await assign();
    await db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, staff.id));
    await deliver();
    expect(inbox).toHaveLength(0);
    expect((await outbox())[0]!.status).toBe("failed");
  });

  test("the company's own words and HTML are used", async () => {
    await switchOn();
    const { template } = emailEvent("task_assigned")!;
    const put = (t: object) =>
      client(boss).put("/api/email/events/task_assigned", { enabled: true, template: { ...template, ...t } });
    expect((await put({ subject: "{{wrong}}" })).status).toBe(400);
    expect((await put({ html: "{{intro}}<script>x</script>" })).status).toBe(400);
    expect(
      (await put({ subject: "Do this: {{item}}", html: "<b>{{item}}</b> for {{person_name}}" })).status,
    ).toBe(200);
    await assign({ title: "A & B" });
    await deliver();
    expect(words(inbox[0]!)).toContain("<b>A &amp; B</b> for Asha Rao");
    expect(inbox[0]!.data).toContain("Subject: Do this: A & B");
    // Back to the standard words: nothing of its own is kept.
    expect((await put({})).status).toBe(200);
    const all = await client(boss).json("GET", "/api/email");
    expect(all.events.find((e: { kind: string }) => e.kind === "task_assigned").changed).toBe(false);

    const design = {
      ...all.design,
      mode: "html",
      html: "<section>{{intro}}{{footer}}</section>",
      footer: "Bye",
    };
    expect(
      (await client(boss).put("/api/email/design", { ...design, html: "<p>no message</p>" })).status,
    ).toBe(400);
    expect((await client(boss).put("/api/email/design", design)).status).toBe(200);
    await assign();
    await deliver();
    expect(words(inbox[1]!)).toContain("<section><p");
    expect(words(inbox[1]!)).toMatch(/Bye<\/p>[\s\S]*Privacy Policy<\/a><\/p><\/section>/);
  });

  test("a test email goes to the address given", async () => {
    expect((await client(boss).post("/api/email/test", { to: "me@acme.test" })).status).toBe(400);
    await client(boss).json("PUT", "/api/email/smtp", smtp());
    await client(boss).json("POST", "/api/email/test", { to: "me@acme.test" });
    expect(inbox.map((m) => m.to)).toEqual(["me@acme.test"]);
    expect((await client(boss).json("GET", "/api/email/sent")).totals).toEqual({
      sent: 1,
      waiting: 0,
      failed: 0,
    });
  });
});

test("the logo is linked to, never attached, once the CRM is on the internet", async () => {
  const live = await emailLogo("https://crm.example.com");
  expect(live).toEqual({ src: "https://crm.example.com/api/auth/email-logo.png?v=app", content: null });
  for (const here of ["http://localhost:5173", "https://acme.localhost", "https://127.0.0.1:5173"])
    expect((await emailLogo(here))!.src).toBe("cid:logo");
  // Mail services fetch it without signing in.
  const res = await client().get("/api/auth/email-logo.png");
  expect([res.status, res.headers.get("content-type")]).toEqual([200, "image/png"]);
  expect([...new Uint8Array(await res.arrayBuffer()).slice(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
});

describe("when it goes wrong", () => {
  const due = () => db.update(emailOutbox).set({ nextAt: new Date(0) });

  test("a server that is down delays everything, and loses nothing", async () => {
    await switchOn();
    await assign();
    await assign();
    refuse = "login";
    expect(await deliver()).toBe(0);
    let rows = await outbox();
    expect(rows.map((r) => [r.status, r.attempts])).toEqual([
      ["waiting", 1],
      ["waiting", 0],
    ]);
    expect((await client(boss).json("GET", "/api/email")).smtp.lastError).toContain("user name or password");
    expect(await deliver()).toBe(0); // not due yet
    refuse = "";
    await due();
    expect(await deliver()).toBe(2);
    rows = await outbox();
    expect(rows.map((r) => r.status)).toEqual(["sent", "sent"]);
    expect((await client(boss).json("GET", "/api/email")).smtp.lastError).toBeNull();
  });

  test("a wrong address fails at once and doesn't hold up the others; a manager can try again", async () => {
    await switchOn();
    await assign();
    refuse = "person";
    await deliver();
    const [row] = await outbox();
    expect(row).toMatchObject({ status: "failed" });
    expect(row!.lastError).toContain("no such person");
    refuse = "";
    await client(boss).json("POST", `/api/email/sent/${row!.id}/retry`);
    expect(await deliver()).toBe(1);
    expect((await client(boss).post(`/api/email/sent/${row!.id}/retry`)).status).toBe(409);
  });

  test("'try later' is tried later, and given up in the end", async () => {
    await switchOn();
    await assign();
    refuse = "later";
    for (let i = 0; i < 5; i += 1) {
      await due();
      await deliver();
    }
    expect((await outbox())[0]).toMatchObject({ status: "failed", attempts: 5 });
  });

  test("two runs at once send each email once; one cut off part way is picked up", async () => {
    await switchOn();
    for (let i = 0; i < 6; i += 1) await assign({ title: `Task ${i}` });
    await Promise.all([deliver(), deliver(), deliver()]);
    expect(inbox).toHaveLength(6);
    await assign();
    await db
      .update(emailOutbox)
      .set({ status: "sending", nextAt: new Date(0) })
      .where(eq(emailOutbox.status, "waiting"));
    expect(await deliver()).toBe(1);
  });

  test("switched off, what was waiting never goes", async () => {
    await switchOn();
    await assign();
    await client(boss).json("PUT", "/api/email/enabled", { enabled: false });
    await client(boss).json("PUT", "/api/email/enabled", { enabled: true });
    expect(await deliver()).toBe(0);
    expect(inbox).toHaveLength(0);
  });
});

describe("the daily list", () => {
  // A Wednesday.
  const day = "2027-01-06";
  const at = (time: string, on = day) => istToDate(on, `${time}:00`);
  async function task(title: string, dueDate: string, over: Partial<typeof workTasks.$inferInsert> = {}) {
    const [row] = await db
      .insert(workTasks)
      .values({ title, dueDate, createdBy: boss.id, ...over })
      .returning();
    await db.insert(workTaskAssignees).values({ taskId: row!.id, userId: staff.id });
  }

  test("once, at its time, on a working day, with what is due and late", async () => {
    await switchOn();
    await task("Today's one", day);
    await task("Late one", addDays(day, -2));
    await task("Tomorrow's", addDays(day, 1));
    await task("Finished", day, { status: "Complete", closedAs: "won" });
    expect(await queueDailyTasks(at("08:55"))).toBe(0);
    expect(await queueDailyTasks(at("14:00"))).toBe(0); // too late to be of use
    expect(await queueDailyTasks(at("09:05"))).toBe(1);
    expect(await queueDailyTasks(at("09:10"))).toBe(0);
    await deliver();
    expect(inbox.map((m) => m.to)).toEqual([staff.email]);
    const text = words(inbox[0]!);
    expect(text).toContain("2 tasks");
    expect(text).toContain("Late one, 2 days late");
    expect(text).toContain("Today's one, due today");
    for (const not of ["Tomorrow's", "Finished"]) expect(text).not.toContain(not);
  });

  test("not on a holiday or a day off", async () => {
    await switchOn();
    await task("Today's one", addDays(day, -30));
    await db.insert(attendanceHolidays).values({ day, name: "Holiday" });
    expect(await queueDailyTasks(at("09:05"))).toBe(0);
    await db
      .insert(attendanceSettings)
      .values({ id: 1, workingDays: [0, 1, 2] })
      .onConflictDoUpdate({
        target: attendanceSettings.id,
        set: { workingDays: [0, 1, 2] },
      });
    expect(await queueDailyTasks(at("09:05", "2027-01-07"))).toBe(0);
    expect(await queueDailyTasks(at("09:05", "2027-01-05"))).toBe(1);
  });
});

test("giving a lead to someone tells them", async () => {
  await switchOn();
  const { id } = await client(boss).json("POST", "/api/leads", {
    contactName: "Meena",
    companyName: "Sunrise Bakery",
    phone: "9000000001",
  });
  await db.execute(`UPDATE leads SET owner_id = NULL WHERE id = ${Number(id)}`);
  await client(boss).json("POST", `/api/leads/${id}/assign`, { ownerId: staff.id });
  await deliver();
  expect(words(inbox[0]!)).toContain("Ravi Kumar gave you a lead");
});
