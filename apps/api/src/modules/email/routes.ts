// Administration → Email notifications. Managers only, except which emails a person wants for themselves.
import {
  designProblems,
  EMAIL_EVENTS,
  EMAIL_FONTS,
  type EmailFont,
  emailEvent,
  sampleValues,
  templateProblems,
  webAddress,
} from "@crm/shared/email";
import { isTime } from "@crm/shared/time";
import { count, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { managerOnly } from "../../auth/middleware";
import { db } from "../../db/client";
import { emailOutbox, emailSettings, emailTemplates, users } from "../../db/schema";
import { isProduction } from "../../env";
import { changesIn, logActivity } from "../../lib/audit";
import { type CurrentUser, router } from "../../lib/context";
import { badRequest, conflict, found } from "../../lib/errors";
import { idParam, str, v } from "../../lib/validate";
import { currentTenant } from "../../tenancy/context";
import "./jobs";
import {
  deliverSoon,
  designOf,
  explain,
  personValues,
  readSettings,
  type Settings,
  sendOne,
  transportFor,
} from "./deliver";
import { mailHost, PORTS } from "./host";
import { emailLogo } from "./logo";
import { linkTo } from "./queue";
import { seal } from "./secrets";

const ADDRESS = /^[^\s@<>"',;:()[\]\\]+@[^\s@<>"',;:()[\]\\]+\.[a-z0-9-]{2,}$/i;
const HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i;
/** One line: these end up in an email's headers. */
const line = (max: number) => str(max).transform((s) => s.replace(/[\r\n\t]+/g, " "));

const events = () => EMAIL_EVENTS.filter((e) => !e.module || currentTenant().modules.includes(e.module));
const eventParam = z.object({ kind: z.string().max(60) });
const eventFor = (kind: string) => found(emailEvent(kind), "There is no such email.");

const log = (me: CurrentUser, label: string, details: string, changes: ReturnType<typeof changesIn> = null) =>
  logActivity(db, me, "Email Settings Changed", "company_settings", null, label, details, changes ?? {});

/** Never the password, only whether there is one. */
const smtpView = (s: Settings) => ({
  host: s.host,
  port: s.port,
  security: s.security,
  username: s.username,
  hasPassword: !!s.passwordSealed,
  fromName: s.fromName,
  fromEmail: s.fromEmail,
  replyTo: s.replyTo,
  dailyAt: s.dailyAt,
  checkedAt: s.checkedAt,
  lastError: s.lastError,
});

async function overview() {
  const s = await readSettings();
  const own = new Map((await db.select().from(emailTemplates)).map((t) => [t.kind, t]));
  const t = currentTenant();
  return {
    enabled: s.enabled,
    company: t.name,
    /** For previews. Emails carry the picture themselves. */
    logoUrl: t.logo ? `/api/auth/logo/${t.logo}` : t.isPrimary ? "/logo.png" : null,
    /** A fake inbox on this computer can be used while developing. */
    plainAllowed: !isProduction,
    smtp: smtpView(s),
    design: designOf(s),
    events: events().map((e) => ({
      kind: e.kind,
      enabled: own.get(e.kind)?.enabled ?? e.on,
      template: own.get(e.kind)?.template ?? e.template,
      changed: !!own.get(e.kind)?.template,
    })),
  };
}

async function tryConnection(s: Settings) {
  let problem: string | null = null;
  try {
    const transport = await transportFor(s);
    try {
      await transport.verify();
    } finally {
      transport.close();
    }
  } catch (err) {
    problem = explain(err);
  }
  await db.update(emailSettings).set({ checkedAt: problem ? null : new Date(), lastError: problem });
  return problem;
}

const templateInput = z.object({
  subject: line(1000),
  intro: str(10_000),
  highlight: line(1000),
  outro: str(10_000),
  button: line(200),
  html: z.string().max(400_000).nullable(),
});

const colour = z.string().max(20);
const designInput = z.object({
  mode: z.enum(["default", "html"]),
  html: z.string().max(400_000),
  logo: z.boolean(),
  logoWidth: z.number().int(),
  align: z.enum(["left", "center"]),
  page: colour,
  card: colour,
  text: colour,
  accent: colour,
  buttonColour: colour,
  band: colour,
  font: z.enum(Object.keys(EMAIL_FONTS) as [EmailFont, ...EmailFont[]]),
  signoff: str(5000),
  footer: str(5000),
  copyright: line(1000),
  address: line(1000),
  privacyUrl: line(500).transform(webAddress),
  rounded: z.boolean(),
});

function refuse(problems: Record<string, string>) {
  const first = Object.values(problems)[0];
  if (first) throw badRequest(first, problems);
}

export const emailRoutes = router()
  // ---- my own choice ----
  .get("/mine", async (c) => {
    const me = c.get("user");
    const [row] = await db
      .select({ email: users.email, off: users.emailOff })
      .from(users)
      .where(eq(users.id, me.id));
    const { enabled } = await readSettings();
    const own = new Map((await db.select().from(emailTemplates)).map((t) => [t.kind, t.enabled]));
    return c.json({
      /** Whether the company sends email at all. */
      on: enabled,
      email: row?.email ?? null,
      off: row?.off ?? [],
      kinds: events()
        .filter((e) => own.get(e.kind) ?? e.on)
        .filter((e) => (e.module ? me.modules.includes(e.module) : me.role === "manager"))
        .map((e) => e.kind),
    });
  })
  .put("/mine", v("json", z.object({ off: z.array(z.string().max(60)).max(100) })), async (c) => {
    const off = [...new Set(c.req.valid("json").off)].filter((k) => emailEvent(k));
    await db
      .update(users)
      .set({ emailOff: off })
      .where(eq(users.id, c.get("user").id));
    return c.json({ off, message: "Saved." });
  })

  // ---- the company's ----
  .get("/", managerOnly, async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(await overview());
  })

  .put("/enabled", managerOnly, v("json", z.object({ enabled: z.boolean() })), async (c) => {
    const { enabled } = c.req.valid("json");
    const s = await readSettings();
    if (enabled && !s.checkedAt)
      throw conflict("Set up sending first: emails can be switched on once the connection works.");
    await db.update(emailSettings).set({ enabled, updatedAt: new Date() });
    // Off means off: what was waiting doesn't go out weeks later when it is switched on again.
    if (!enabled) await db.delete(emailOutbox).where(eq(emailOutbox.status, "waiting"));
    if (enabled !== s.enabled) await log(c.get("user"), "Emails", enabled ? "Switched on" : "Switched off");
    return c.json({
      ok: true,
      message: enabled ? "Emails are on." : "Emails are off. Nothing will be sent.",
    });
  })

  .put(
    "/smtp",
    managerOnly,
    v(
      "json",
      z.object({
        host: str(253),
        port: z.number().int(),
        security: z.enum(["tls", "starttls", "none"]),
        username: line(320),
        /** Blank keeps the one saved. */
        password: z.string().max(1000).default(""),
        fromName: line(100),
        fromEmail: line(254),
        replyTo: line(254),
        dailyAt: str(5),
      }),
    ),
    async (c) => {
      const { password, ...set } = c.req.valid("json");
      const s = await readSettings();
      const problems: Record<string, string> = {};
      if (!HOST.test(set.host)) problems.host = "Enter the mail server's name, such as smtp.example.com.";
      if (isProduction ? !PORTS.includes(set.port) : set.port < 1 || set.port > 65535)
        problems.port = `Use one of ${PORTS.join(", ")}.`;
      if (isProduction && set.security === "none") problems.security = "Choose a secure connection.";
      if (!ADDRESS.test(set.fromEmail)) problems.fromEmail = "Enter the address emails come from.";
      if (set.replyTo && !ADDRESS.test(set.replyTo))
        problems.replyTo = "Enter an email address, or leave it blank.";
      if (!isTime(set.dailyAt)) problems.dailyAt = "Choose a time.";
      // Otherwise the saved password could be sent to a server of someone's choosing.
      const moved = (["host", "port", "security", "username"] as const).some((k) => set[k] !== s[k]);
      if (set.username && !password && (moved || !s.passwordSealed))
        problems.password = s.passwordSealed
          ? "Enter the password again, because the server or user name changed."
          : "Enter the password.";
      refuse(problems);
      await mailHost(set.host);
      const passwordSealed = !set.username ? null : password ? await seal(password) : s.passwordSealed;
      const [saved] = await db
        .update(emailSettings)
        .set({ ...set, passwordSealed, updatedAt: new Date() })
        .returning();
      const changes = changesIn(s, set);
      if (changes || password)
        await log(c.get("user"), "Sending", password ? "The password was entered again" : "", changes);
      const problem = await tryConnection(saved!);
      return c.json({
        works: !problem,
        problem,
        message: problem ? "Saved, but the connection didn't work." : "Saved. The connection works.",
      });
    },
  )

  .put(
    "/events/:kind",
    managerOnly,
    v("param", eventParam),
    v("json", z.object({ enabled: z.boolean(), template: templateInput })),
    async (c) => {
      const event = eventFor(c.req.valid("param").kind);
      const { enabled, template } = c.req.valid("json");
      refuse(templateProblems(template));
      // The same as the standard one: nothing of its own to keep.
      const own = changesIn({ ...event.template }, template) ? template : null;
      const [old] = await db.select().from(emailTemplates).where(eq(emailTemplates.kind, event.kind));
      const values = { enabled, template: own, updatedAt: new Date() };
      await db
        .insert(emailTemplates)
        .values({ kind: event.kind, ...values })
        .onConflictDoUpdate({ target: emailTemplates.kind, set: values });
      const before = { enabled: old?.enabled ?? event.on, ...(old?.template ?? event.template) };
      const changes = changesIn(before, { enabled, ...template });
      // Twice the whole HTML is of no use in the log.
      for (const side of [changes?.before, changes?.after]) if (side?.html) side.html = "Own HTML";
      if (changes) await log(c.get("user"), `Email: ${event.label}`, "", changes);
      return c.json({ ok: true, message: "Saved." });
    },
  )

  .put("/design", managerOnly, v("json", designInput), async (c) => {
    const design = c.req.valid("json");
    refuse(designProblems(design));
    const { html: was, ...before } = designOf(await readSettings());
    const { html, ...after } = design;
    await db.update(emailSettings).set({ design, updatedAt: new Date() });
    const changes = changesIn(before, after);
    if (changes || was !== html)
      await log(c.get("user"), "Email design", was !== html ? "The HTML was changed" : "", changes);
    return c.json({ ok: true, message: "Design saved. New emails use it." });
  })

  .post(
    "/test",
    managerOnly,
    v("json", z.object({ to: line(254), kind: z.string().max(60).default("task_assigned") })),
    async (c) => {
      const me = c.get("user");
      const { to, kind } = c.req.valid("json");
      if (!ADDRESS.test(to)) throw badRequest("Enter an email address.", { to: "Enter an email address." });
      const event = eventFor(kind);
      const s = await readSettings();
      const [own] = await db.select().from(emailTemplates).where(eq(emailTemplates.kind, kind));
      let transport: Awaited<ReturnType<typeof transportFor>> | null = null;
      try {
        transport = await transportFor(s);
        const values = {
          ...sampleValues(event, currentTenant().name),
          ...personValues(me.name),
          link: linkTo("/"),
        };
        const template = own?.template ?? event.template;
        const subject = await sendOne(transport, s, { to, template, values }, await emailLogo());
        await db.insert(emailOutbox).values({
          kind: "test",
          toEmail: to,
          values: {},
          subject,
          status: "sent",
          attempts: 1,
          sentAt: new Date(),
        });
        await db.update(emailSettings).set({ checkedAt: new Date(), lastError: null });
      } catch (err) {
        throw badRequest(explain(err));
      } finally {
        transport?.close();
      }
      return c.json({ ok: true, message: `Sent to ${to}. If it isn't there in a minute, look in spam.` });
    },
  )

  // ---- what went out ----
  .get(
    "/sent",
    managerOnly,
    v("query", z.object({ status: z.enum(["all", "sent", "waiting", "failed"]).default("all") })),
    async (c) => {
      const { status } = c.req.valid("query");
      const wanted = { all: null, sent: ["sent"], waiting: ["waiting", "sending"], failed: ["failed"] }[
        status
      ];
      const [rows, totals] = await Promise.all([
        db
          .select({
            id: emailOutbox.id,
            kind: emailOutbox.kind,
            name: users.name,
            to: emailOutbox.toEmail,
            subject: emailOutbox.subject,
            status: emailOutbox.status,
            nextAt: emailOutbox.nextAt,
            lastError: emailOutbox.lastError,
            createdAt: emailOutbox.createdAt,
            sentAt: emailOutbox.sentAt,
          })
          .from(emailOutbox)
          .leftJoin(users, eq(users.id, emailOutbox.userId))
          .where(wanted ? inArray(emailOutbox.status, wanted) : undefined)
          .orderBy(desc(emailOutbox.id))
          .limit(100),
        db.select({ status: emailOutbox.status, n: count() }).from(emailOutbox).groupBy(emailOutbox.status),
      ]);
      const n = (s: string) => totals.find((t) => t.status === s)?.n ?? 0;
      return c.json({
        rows,
        totals: { sent: n("sent"), waiting: n("waiting") + n("sending"), failed: n("failed") },
      });
    },
  )
  .post("/sent/:id/retry", managerOnly, v("param", idParam), async (c) => {
    const { id } = c.req.valid("param");
    const [row] = await db.select().from(emailOutbox).where(eq(emailOutbox.id, id));
    if (found(row, "Email not found.").status !== "failed")
      throw conflict("Only an email that failed can be sent again.");
    if (!(await readSettings()).enabled) throw conflict("Emails are off. Switch them on first.");
    await db
      .update(emailOutbox)
      .set({ status: "waiting", attempts: 0, nextAt: new Date(), lastError: null })
      .where(eq(emailOutbox.id, id));
    deliverSoon();
    return c.json({ ok: true, message: "It will be tried again now." });
  });
