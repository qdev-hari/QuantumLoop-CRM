// Sending what is written down in email_outbox: a moment after it was written, and again from a job.
import {
  type EmailDesign,
  type EmailTemplate,
  type EmailValues,
  emailEvent,
  renderEmail,
  standardDesign,
} from "@crm/shared/email";
import { longDate, todayIst } from "@crm/shared/time";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import nodemailer from "nodemailer";
import { db } from "../../db/client";
import { emailOutbox, emailSettings, emailTemplates, users } from "../../db/schema";
import { env } from "../../env";
import { AppError } from "../../lib/errors";
import { publicFile } from "../../lib/public-dir";
import { storage } from "../../lib/storage";
import { currentTenant, perTenant, runInTenant } from "../../tenancy/context";
import { mailHost } from "./host";
import { unseal } from "./secrets";

export type Settings = typeof emailSettings.$inferSelect;
const BATCH = 25;
const BATCHES = 4;
/** Minutes to wait after each failure. After the last one it is given up. */
const RETRY = [1, 5, 30, 120];
const KEEP_DAYS = 30;
const minutesFromNow = (n: number) => new Date(Date.now() + n * 60_000);

export async function readSettings(): Promise<Settings> {
  const [row] = await db.select().from(emailSettings).where(eq(emailSettings.id, 1));
  if (row) return row;
  await db.insert(emailSettings).values({ id: 1 }).onConflictDoNothing();
  return (await db.select().from(emailSettings).where(eq(emailSettings.id, 1)))[0]!;
}

/** Saved designs may be from before an option existed. */
export const designOf = (s: Settings): EmailDesign => ({
  ...standardDesign(currentTenant().isPrimary),
  ...s.design,
});

// ---------- the connection ----------

const CONNECTION = new Set([
  "ECONNECTION",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EAUTH",
  "ENOAUTH",
  "EDNS",
  "ESOCKET",
  "ETLS",
  "EPROXY",
]);
type MailError = { code?: string; responseCode?: number; response?: string; message?: string };

/** What went wrong in words, with the mail server's own answer when it gave one. */
export function explain(err: unknown): string {
  if (err instanceof AppError) return err.message;
  const e = err as MailError;
  const said = e.response ? ` The server said: ${e.response.replace(/\s+/g, " ").slice(0, 200)}` : "";
  const text = e.message ?? "";
  if (e.code === "EAUTH" || e.code === "ENOAUTH")
    return `The mail server refused the user name or password.${said}`;
  if (/certificate|self.signed/i.test(text)) return "The mail server's security certificate is not valid.";
  if (e.code === "ETLS" || /\b(ssl|tls|starttls)\b|wrong version/i.test(text))
    return "A secure connection could not be made. Try the other security setting, or another port.";
  if (e.code === "ETIMEDOUT" || /timeout/i.test(text))
    return "The mail server did not answer. Check the server and port. Some hosting companies block them.";
  if (e.code && CONNECTION.has(e.code)) return `The mail server could not be reached.${said}`;
  return said.trim() || "The email could not be sent.";
}

export async function transportFor(s: Settings) {
  if (!s.host || !s.fromEmail) throw new AppError(400, "Set up sending first.");
  const pass = s.passwordSealed ? await unseal(s.passwordSealed) : "";
  if (pass === null) throw new AppError(400, "The saved password can't be read any more. Enter it again.");
  const address = await mailHost(s.host);
  return nodemailer.createTransport({
    host: address,
    port: s.port,
    secure: s.security === "tls",
    requireTLS: s.security === "starttls",
    ignoreTLS: s.security === "none",
    // The certificate is checked against the name that was typed.
    tls: { servername: s.host },
    auth: s.username ? { user: s.username, pass } : undefined,
    pool: true,
    maxConnections: 1,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    // Nothing in an email may make this server read a file or fetch an address.
    disableFileAccess: true,
    disableUrlAccess: true,
  });
}
type Transport = Awaited<ReturnType<typeof transportFor>>;

// ---------- one email ----------

/** The company's logo, or for the first company the one that comes with the app. */
export async function logoFile() {
  const t = currentTenant();
  const key = t.logo ? `branding/${t.logo}` : null;
  const file = key && storage.exists(key) ? storage.file(key) : t.isPrimary ? publicFile("logo.png") : null;
  return file ? Buffer.from(await file.arrayBuffer()) : null;
}

export const personValues = (name: string): EmailValues => ({
  person_name: name,
  first_name: name.trim().split(/\s+/)[0] ?? "",
  company_name: currentTenant().name,
  today: longDate(todayIst()),
  year: todayIst().slice(0, 4),
});

/** Returns the subject it went out with. */
export async function sendOne(
  transport: Transport,
  s: Settings,
  mail: { to: string; template: EmailTemplate; values: EmailValues },
  logo: Buffer | null,
) {
  const { subject, html, text } = renderEmail({
    template: mail.template,
    design: designOf(s),
    values: mail.values,
    logo: logo ? "cid:logo" : null,
  });
  await transport.sendMail({
    from: { name: s.fromName || currentTenant().name, address: s.fromEmail },
    to: mail.to,
    replyTo: s.replyTo || undefined,
    subject,
    html,
    text,
    // Out-of-office replies don't come back to a mailbox nobody reads.
    headers: { "Auto-Submitted": "auto-generated", "X-Auto-Response-Suppress": "All" },
    attachments:
      logo && html.includes("cid:logo")
        ? [{ filename: "logo.png", content: logo, cid: "logo", contentType: "image/png" }]
        : [],
  });
  return subject;
}

// ---------- the queue ----------

const busy = perTenant(() => ({ now: false, again: false, timer: false }));

/** Send what is due. One run at a time for a company; asked again meanwhile, it goes round once more. */
export async function deliver(): Promise<number> {
  const state = busy();
  if (state.now) {
    state.again = true;
    return 0;
  }
  state.now = true;
  let sent = 0;
  try {
    do {
      state.again = false;
      sent += await run();
    } while (state.again);
  } finally {
    state.now = false;
  }
  return sent;
}

const finish = (id: number, set: Partial<typeof emailOutbox.$inferInsert>) =>
  db.update(emailOutbox).set(set).where(eq(emailOutbox.id, id));

async function later(row: typeof emailOutbox.$inferSelect, problem: string, toEmail: string, never: boolean) {
  const wait = RETRY[row.attempts - 1];
  await finish(row.id, {
    toEmail,
    lastError: problem,
    ...(never || wait === undefined
      ? { status: "failed" }
      : { status: "waiting", nextAt: minutesFromNow(wait) }),
  });
}

async function run() {
  const settings = await readSettings();
  if (!settings.enabled) return 0;
  // Claimed just before the server stopped: whether they went is not known, so they are sent.
  await db
    .update(emailOutbox)
    .set({ status: "waiting" })
    .where(and(eq(emailOutbox.status, "sending"), lt(emailOutbox.nextAt, minutesFromNow(-15))));
  const own = new Map((await db.select().from(emailTemplates)).map((t) => [t.kind, t.template]));
  let transport: Transport | null = null;
  let logo: Buffer | null = null;
  let sent = 0;
  try {
    for (let i = 0; i < BATCHES; i += 1) {
      const rows = await db
        .update(emailOutbox)
        .set({ status: "sending", nextAt: new Date(), attempts: sql`${emailOutbox.attempts} + 1` })
        .where(
          sql`${emailOutbox.id} IN (SELECT id FROM email_outbox WHERE status = 'waiting' AND next_at <= now()
                ORDER BY id LIMIT ${BATCH} FOR UPDATE SKIP LOCKED)`,
        )
        .returning();
      if (!rows.length) break;
      rows.sort((a, b) => a.id - b.id);
      for (const [at, row] of rows.entries()) {
        const [person] = row.userId
          ? await db
              .select({ name: users.name, email: users.email, gone: users.deactivatedAt })
              .from(users)
              .where(eq(users.id, row.userId))
          : [];
        const template = own.get(row.kind) ?? emailEvent(row.kind)?.template;
        if (!person?.email || person.gone || !template) {
          await finish(row.id, { status: "failed", lastError: "This person no longer gets email." });
          continue;
        }
        try {
          if (!transport) {
            transport = await transportFor(settings);
            logo = await logoFile();
          }
          const values = { ...row.values, ...personValues(person.name) };
          const subject = await sendOne(transport, settings, { to: person.email, template, values }, logo);
          await finish(row.id, {
            status: "sent",
            subject,
            toEmail: person.email,
            sentAt: new Date(),
            lastError: null,
          });
          sent += 1;
          if (settings.lastError) {
            await db.update(emailSettings).set({ lastError: null });
            settings.lastError = null;
          }
        } catch (err) {
          const problem = explain(err);
          const { code, responseCode } = err as MailError;
          const connection = err instanceof AppError || (code !== undefined && CONNECTION.has(code));
          // "No such mailbox" and the like: trying again would not help.
          await later(row, problem, person.email, !connection && (responseCode ?? 0) >= 500);
          if (!connection) continue;
          // Nothing else will go either. The rest wait without using up one of their tries.
          await db.update(emailSettings).set({ lastError: problem });
          const rest = rows.slice(at + 1).map((r) => r.id);
          if (rest.length)
            await db
              .update(emailOutbox)
              .set({
                status: "waiting",
                nextAt: minutesFromNow(RETRY[0]!),
                attempts: sql`${emailOutbox.attempts} - 1`,
              })
              .where(inArray(emailOutbox.id, rest));
          return sent;
        }
      }
    }
  } finally {
    transport?.close();
  }
  return sent;
}

/** A moment from now, so several changes made together go over one connection. */
export function deliverSoon() {
  if (env.NODE_ENV === "test") return;
  const state = busy();
  if (state.timer) return;
  state.timer = true;
  const tenant = currentTenant();
  setTimeout(() => {
    state.timer = false;
    runInTenant(tenant, deliver).catch((err) => console.error("sending email failed", err));
  }, 800).unref?.();
}

/** What went out is kept for a month, so a manager can look back. */
export const prune = () =>
  db
    .delete(emailOutbox)
    .where(
      and(
        inArray(emailOutbox.status, ["sent", "failed"]),
        lt(emailOutbox.createdAt, minutesFromNow(-KEEP_DAYS * 1440)),
      ),
    );
