// What a super admin can see and do about one company without reading its records: how big it is, who
// manages it, its address, and, when it is leaving or a manager lets support in, a copy of all its data.
import { and, count, desc, sql as dsql, eq, isNull, max } from "drizzle-orm";
import { db } from "../db/client";
import { activityLogs, roles, sessions, userRoles, users } from "../db/schema";
import { logActivity } from "../lib/audit";
import { badRequest, conflict, found } from "../lib/errors";
import { closeAllSockets } from "../lib/realtime";
import { storage } from "../lib/storage";
import { isEmail } from "../lib/validate";
import { presetRole, setUserRoles } from "../modules/roles/service";
import { TEMPORARY_DAYS, temporaryPassword } from "../modules/users/manage";
import { assertSeat } from "../modules/users/seats";
import { currentTenant, runInTenant } from "../tenancy/context";
import { control, hostOnly, refreshTenants, slugProblem, toTenant } from "../tenancy/registry";
import { tenants } from "../tenancy/schema";
import { openGrant } from "../tenancy/support";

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
    const passwordHash = await Bun.password.hash(temporary, { algorithm: "argon2id" });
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
    const passwordHash = temporary ? await Bun.password.hash(temporary, { algorithm: "argon2id" }) : null;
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
    const passwordHash = await Bun.password.hash(temporary, { algorithm: "argon2id" });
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

/** Every table as a sheet of one workbook, and every file, in one zip. */
export async function exportCompany() {
  const ExcelJS = (await import("exceljs")).default;
  const JSZip = (await import("jszip")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = currentTenant().name;
  const tables = await db.execute<{ name: string }>(
    dsql`SELECT table_name AS name FROM information_schema.tables
         WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`,
  );
  let rows = 0;
  for (const { name } of tables) {
    if (SKIPPED.has(name)) continue;
    const cols = await db.execute<{ name: string }>(
      dsql`SELECT column_name AS name FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = ${name} ORDER BY ordinal_position`,
    );
    const keep = cols.map((c) => c.name).filter((c) => !SECRET.test(c));
    if (!keep.length) continue;
    const data = await db.execute<Record<string, unknown>>(
      dsql.raw(`SELECT ${keep.map((c) => `"${c}"`).join(", ")} FROM "${name}" ORDER BY 1`),
    );
    const sheet = wb.addWorksheet(name.slice(0, 31));
    sheet.addRow(keep).font = { bold: true };
    for (const r of data) {
      sheet.addRow(
        keep.map((c) => {
          const v = r[c];
          if (v === null || v === undefined) return null;
          if (v instanceof Date || typeof v === "number" || typeof v === "boolean") return v;
          const text = typeof v === "object" ? JSON.stringify(v) : String(v);
          // A spreadsheet runs text that starts like a formula.
          return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
        }),
      );
      rows += 1;
    }
  }
  const zip = new JSZip();
  zip.file("data.xlsx", new Uint8Array(await wb.xlsx.writeBuffer()));
  const files = await storage.list();
  for (const f of files) zip.file(`files/${f.key}`, await storage.file(f.key).arrayBuffer());
  zip.file(
    "README.txt",
    [
      `${currentTenant().name}: all data, ${new Date().toISOString()}`,
      "",
      "data.xlsx  one sheet for each table. Passwords and sign-in keys are left out.",
      "files/     every uploaded file: photos, documents, logos.",
    ].join("\r\n"),
  );
  const bytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
  return { bytes, rows, files: files.length };
}

/** A super admin may take a copy when the company is leaving (paused) or a manager there lets support in. */
export async function mayExport(row: Row) {
  if (row.status === "suspended") return true;
  if (row.status !== "active") return false;
  return !!(await runInTenant(toTenant(row), () => openGrant()));
}

export async function recordExport(row: Row, by: { id: null; name: string }) {
  await runInTenant(toTenant(row), () =>
    logActivity(db, by, "Data Exported", "company_settings", null, "All data", "A copy of everything"),
  );
}
