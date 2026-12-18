// What a super admin can see and do about one company without reading its records: how big it is, who
// manages it, its address, and, once it is paused, a copy of all its data.
import { createReadStream } from "node:fs";
import type { Readable } from "node:stream";
import { and, count, desc, sql as dsql, eq, isNull, max } from "drizzle-orm";
import { ZipFile } from "yazl";
import { db, tenantSql } from "../db/client";
import { activityLogs, roles, sessions, userRoles, users } from "../db/schema";
import { env } from "../env";
import { logActivity } from "../lib/audit";
import { badRequest, conflict, found } from "../lib/errors";
import { hashPassword } from "../lib/passwords";
import { closeAllSockets } from "../lib/realtime";
import { storage } from "../lib/storage";
import { isEmail } from "../lib/validate";
import { type Cell, finished, MAX_CELL_TEXT, type Sheet, workbookStream } from "../lib/xlsx-stream";
import { presetRole, setUserRoles } from "../modules/roles/service";
import { TEMPORARY_DAYS, temporaryPassword } from "../modules/users/manage";
import { assertSeat } from "../modules/users/seats";
import { currentTenant, runInTenant } from "../tenancy/context";
import { control, hostOnly, refreshTenants, slugProblem, toTenant } from "../tenancy/registry";
import { tenants } from "../tenancy/schema";

type Row = typeof tenants.$inferSelect;

/** Tables counted on the company page; a company without a module simply has none. */
const COUNTED: Array<[string, string]> = [
  ["leads", "Leads"],
  ["cases", "Cases"],
  ["case_visits", "Case visits"],
  ["work_tasks", "Tasks"],
  ["projects", "Projects"],
  ["companies", "Companies"],
  ["field_visits", "Field visits"],
  ["invoices", "Invoices"],
  ["renewal_services", "Renewals"],
];

const live = (row: Row) => row.status === "active" || row.status === "suspended";

/** Sizes and counts, never a record. */
export async function companyFacts(row: Row) {
  if (!live(row)) return null;
  return runInTenant(toTenant(row), async () => {
    const byRole = await db
      .select({ role: roles.name, n: count() })
      .from(userRoles)
      .innerJoin(roles, eq(roles.id, userRoles.roleId))
      .innerJoin(users, eq(users.id, userRoles.userId))
      .where(isNull(users.deactivatedAt))
      .groupBy(roles.name)
      .orderBy(desc(count()));
    const [people] = await db
      .select({
        active: dsql<number>`count(*) FILTER (WHERE ${users.deactivatedAt} IS NULL)::int`,
        deactivated: dsql<number>`count(*) FILTER (WHERE ${users.deactivatedAt} IS NOT NULL)::int`,
        signedInWeek: dsql<number>`count(*) FILTER (WHERE ${users.lastLoginAt} > now() - interval '7 days')::int`,
      })
      .from(users);
    const records: Array<{ label: string; n: number }> = [];
    for (const [table, label] of COUNTED) {
      const [r] = await db.execute<{ n: number }>(dsql.raw(`SELECT count(*)::int AS n FROM "${table}"`));
      if (r && r.n > 0) records.push({ label, n: r.n });
    }
    const [last] = await db.select({ at: max(activityLogs.createdAt) }).from(activityLogs);
    const files = await storage.list();
    return {
      people: people!,
      byRole,
      records,
      lastActivityAt: last?.at?.toISOString() ?? null,
      files: files.length,
      fileBytes: files.reduce((sum, f) => sum + f.bytes, 0),
    };
  });
}

/** The company's managers, who can be given a new password when locked out. */
export async function managersOf(row: Row) {
  if (!live(row)) return [];
  return runInTenant(toTenant(row), async () => {
    const rows = await db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        employeeCode: users.employeeCode,
        phone: users.phone,
        lastLoginAt: users.lastLoginAt,
        deactivatedAt: users.deactivatedAt,
        hasPassword: dsql<boolean>`${users.passwordHash} IS NOT NULL`,
        passwordWaiting: users.mustChangePassword,
      })
      .from(users)
      .where(eq(users.role, "manager"))
      .orderBy(users.name);
    return rows.map((u) => ({
      ...u,
      lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
      deactivatedAt: u.deactivatedAt?.toISOString() ?? null,
    }));
  });
}

const SUPPORT = { id: null, name: "Platform support" };

/** A temporary password for one of its managers, shown once. Everyone signed in as them is signed out. */
export async function resetManagerPassword(row: Row, userId: number, adminName: string) {
  if (row.status !== "active") throw conflict("Only an active company's managers can be given a password.");
  return runInTenant(toTenant(row), async () => {
    const [user] = await db
      .select()
      .from(users)
      .where(and(eq(users.id, userId), eq(users.role, "manager"), isNull(users.deactivatedAt)));
    const manager = found(user, "That manager was not found.");
    if (!manager.email && !manager.employeeCode && !manager.phone)
      throw badRequest("They have no email, employee ID or phone to sign in with.");
    const temporary = temporaryPassword();
    const passwordHash = await hashPassword(temporary);
    await db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ passwordHash, passwordSetAt: new Date(), mustChangePassword: true })
        .where(eq(users.id, manager.id));
      await tx.delete(sessions).where(eq(sessions.userId, manager.id));
      await logActivity(tx, SUPPORT, "Password Reset", "user", manager.id, manager.name, `By ${adminName}`);
    });
    return {
      name: manager.name,
      temporaryPassword: temporary,
      days: TEMPORARY_DAYS,
      signInWith: [manager.email, manager.employeeCode, manager.phone].filter(Boolean) as string[],
    };
  });
}

/** Another manager, for a company whose only one has left. With a temporary password, or Google only. */
export async function addManager(
  row: Row,
  input: { name: string; email: string; password: boolean },
  adminName: string,
) {
  if (row.status !== "active") throw conflict("Only an active company can be given a manager.");
  const email = input.email.trim().toLowerCase();
  if (!isEmail(email)) throw badRequest("Enter a valid email.", { email: "Enter a valid email." });
  const tenant = toTenant(row);
  if (tenant.emailDomain && !email.endsWith(`@${tenant.emailDomain}`) && !input.password) {
    const message = `Google sign-in only allows emails on ${tenant.emailDomain}. Give them a password instead.`;
    throw badRequest(message, { email: message });
  }
  return runInTenant(tenant, async () => {
    const temporary = input.password ? temporaryPassword() : null;
    const passwordHash = temporary ? await hashPassword(temporary) : null;
    await db.transaction(async (tx) => {
      const [taken] = await tx
        .select({ id: users.id })
        .from(users)
        .where(dsql`lower(${users.email}) = ${email}`);
      if (taken) throw conflict("Someone there already has that email. Reset their password instead.");
      await assertSeat(tx);
      const [made] = await tx
        .insert(users)
        .values({
          username: email,
          name: input.name.trim(),
          role: "manager",
          email,
          ...(passwordHash ? { passwordHash, passwordSetAt: new Date(), mustChangePassword: true } : {}),
        })
        .returning({ id: users.id });
      await setUserRoles(tx, made!.id, [await presetRole("manager")]);
      await logActivity(
        tx,
        SUPPORT,
        "User Added",
        "user",
        made!.id,
        input.name.trim(),
        `Manager, by ${adminName}`,
      );
    });
    return { temporaryPassword: temporary, days: TEMPORARY_DAYS, signInWith: [email] };
  });
}

/** A first manager who signs in with a password rather than Google. */
export async function giveFirstManagerPassword(row: Row) {
  return runInTenant(toTenant(row), async () => {
    const temporary = temporaryPassword();
    const passwordHash = await hashPassword(temporary);
    await db
      .update(users)
      .set({ passwordHash, passwordSetAt: new Date(), mustChangePassword: true })
      .where(dsql`lower(${users.email}) = ${row.adminEmail}`);
    return temporary;
  });
}

const DOMAIN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** A new short address or a full domain of its own. Everyone there signs in again at the new address. */
export async function moveCompany(row: Row, input: { slug: string; domain: string }) {
  if (row.isPrimary)
    throw badRequest("The address of the company that runs this server is a server setting.");
  const slug = input.slug.trim().toLowerCase();
  const domain = hostOnly(input.domain) || null;
  const problem = slugProblem(slug);
  if (problem) throw badRequest(problem, { slug: problem });
  if (domain && !DOMAIN.test(domain))
    throw badRequest("Enter a domain such as crm.example.com.", {
      domain: "Enter a domain such as crm.example.com.",
    });
  // An address under the platform's own domain is never a company's own: it would be answered in place of
  // whichever company (or the super admin site) lives at that name.
  if (domain && (domain === env.PLATFORM_DOMAIN || domain.endsWith(`.${env.PLATFORM_DOMAIN}`))) {
    const message = `Addresses ending in ${env.PLATFORM_DOMAIN} are set with the short address. Enter the company's own domain here.`;
    throw badRequest(message, { domain: message });
  }
  if (slug === row.slug && domain === row.domain) return { row, changed: false };
  const clash = await control
    .select({ id: tenants.id })
    .from(tenants)
    .where(
      dsql`${tenants.id} <> ${row.id} AND (${tenants.slug} = ${slug} OR (${domain}::text IS NOT NULL AND ${tenants.domain} = ${domain}))`,
    );
  if (clash.length) throw conflict("Another company already uses that address.");
  const [saved] = await control
    .update(tenants)
    .set({ slug, domain, updatedAt: new Date() })
    .where(eq(tenants.id, row.id))
    .returning();
  await refreshTenants();
  runInTenant(toTenant(saved!), closeAllSockets);
  return { row: saved!, changed: true };
}

// Never in a copy: what would let someone sign in as them, or reach their Google accounts.
const SECRET = /password|token|secret|hash/i;
const SKIPPED = new Set(["__drizzle_migrations", "sessions", "admin_login_attempts"]);
/** Already packed tight: squeezing them again costs time and saves nothing. */
const PACKED = /\.(jpe?g|png|webp|gif|pdf|zip|docx|xlsx|pptx)$/i;
const ROWS_AT_A_TIME = 500;
const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

/**
 * Every table as a sheet of one workbook, and every file, in one zip.
 *
 * Nothing is built up in memory or on disk: the zip is written as it is downloaded, each table read
 * through a cursor and each file straight from its folder, so a company of any size costs the same
 * few megabytes. Reading only starts when the download does. What happens after this returns runs
 * outside the request, so everything it needs from the company in force is taken here.
 */
export async function exportCompany() {
  const { name: company } = currentTenant();
  const sql = tenantSql();
  const tables = await sql<{ name: string }[]>`
    SELECT table_name AS name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`;
  const columns = await sql<{ table: string; name: string }[]>`
    SELECT table_name AS table, column_name AS name FROM information_schema.columns
    WHERE table_schema = 'public' ORDER BY table_name, ordinal_position`;
  const sheets: Sheet[] = [];
  for (const { name } of tables) {
    if (SKIPPED.has(name)) continue;
    const keep = columns.filter((c) => c.table === name && !SECRET.test(c.name)).map((c) => c.name);
    if (!keep.length) continue;
    const query = `SELECT ${keep.map(quoted).join(", ")} FROM ${quoted(name)} ORDER BY 1`;
    sheets.push({
      name,
      header: keep,
      async *rows() {
        for await (const batch of sql.unsafe<Record<string, unknown>[]>(query).cursor(ROWS_AT_A_TIME))
          yield batch.map((r) =>
            keep.map((c): Cell => {
              const v = r[c];
              if (v === null || v === undefined) return null;
              if (v instanceof Date || typeof v === "number" || typeof v === "boolean") return v;
              const text = typeof v === "object" ? JSON.stringify(v) : String(v);
              // A spreadsheet runs text that starts like a formula.
              return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
            }),
          );
      },
    });
  }
  const files = (await storage.list()).map((f) => ({ name: `files/${f.key}`, path: storage.pathFor(f.key) }));
  const readme = [
    `${company}: all data, ${new Date().toISOString()}`,
    "",
    "data.xlsx  one sheet for each table. Passwords and sign-in keys are left out. A table with more",
    "           than a million rows goes on in a second sheet, and text longer than a cell can hold",
    `           (${MAX_CELL_TEXT.toLocaleString("en-IN")} characters) is cut there.`,
    "files/     every uploaded file: photos, documents, logos.",
  ].join("\r\n");

  const zip = new ZipFile();
  const out = zip.outputStream as unknown as Readable;
  let current: Readable | null = null;
  let begun = false;
  const pack = async () => {
    zip.addBuffer(Buffer.from(readme), "README.txt");
    current = workbookStream(sheets);
    // A workbook is a zip already; squeezed all the same, since every unzipping tool reads that.
    zip.addReadStream(current, "data.xlsx");
    await finished(current);
    for (const f of files) {
      if (out.destroyed) return;
      // Deleted while the copy was being made: it is left out, and the rest goes on.
      const file = createReadStream(f.path);
      const there = await new Promise<boolean>((ok) => {
        file.once("open", () => ok(true));
        file.once("error", () => ok(false));
      });
      if (!there) continue;
      current = file;
      zip.addReadStream(file, f.name, { compress: !PACKED.test(f.name) });
      await finished(file);
    }
    zip.end();
  };
  let givenUp = false;
  const stop = (err: unknown) => {
    if (givenUp) return; // whoever asked went away: nothing went wrong
    console.error(`a copy of ${company}'s data stopped part way`, err);
    out.destroy(err instanceof Error ? err : new Error(String(err)));
  };
  zip.on("error", stop);
  out.once("close", () => current?.destroy());
  const pulled = out[Symbol.asyncIterator]();
  const stream = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (!begun) {
          begun = true;
          pack().catch(stop);
        }
        try {
          const next = await pulled.next();
          if (next.done) controller.close();
          else controller.enqueue(next.value);
        } catch (err) {
          controller.error(err);
        }
      },
      // The download was given up: stop reading tables and files for it.
      cancel() {
        givenUp = true;
        out.destroy();
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, tables: sheets.length, files: files.length };
}

/**
 * A super admin may take a copy only when the company is paused (it is leaving, or has left). Letting
 * support look in does not allow it: managers are told that a support visit can download nothing.
 */
export const mayExport = (row: Row) => row.status === "suspended";

export async function recordExport(row: Row, by: { id: null; name: string }) {
  await runInTenant(toTenant(row), () =>
    logActivity(db, by, "Data Exported", "company_settings", null, "All data", "A copy of everything"),
  );
}
