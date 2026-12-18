// Creates company databases and keeps every database on the current release.
import { MODULE_KEYS, type ModuleKey, withRequiredModules } from "@crm/shared/access";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { databaseUrl, db } from "../db/client";
import { controlMigrationsDir, runMigrations } from "../db/migrate";
import { users } from "../db/schema";
import { env } from "../env";
import { ensurePresetRoles, presetRole, setUserRoles } from "../modules/roles/service";
import { runInTenant } from "./context";
import { control, hostOnly, refreshTenants, toTenant } from "./registry";
import { tenants } from "./schema";
import { applyTemplate } from "./templates";

const DB_NAME = /^[a-z][a-z0-9_]{0,62}$/;
const primaryDbName = () => decodeURIComponent(new URL(env.DATABASE_URL).pathname.slice(1));
export const dbNameFor = (slug: string) => `${primaryDbName()}_t_${slug.replaceAll("-", "_")}`;

/** Create the database if it is missing. Only roles that own it can connect to it. */
export async function ensureDatabase(name: string) {
  if (!DB_NAME.test(name)) throw new Error(`"${name}" is not a valid database name.`);
  const admin = postgres(databaseUrl("postgres"), { max: 1, onnotice: () => {} });
  try {
    if ((await admin`SELECT 1 FROM pg_database WHERE datname = ${name}`).length) return;
    try {
      await admin.unsafe(`CREATE DATABASE "${name}"`);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === "42P04" || code === "23505") return; // another process just created it
      if (code === "42501")
        throw new Error(
          `The database login may not create databases. As a Postgres superuser run: ALTER ROLE "${new URL(env.DATABASE_URL).username}" CREATEDB;`,
        );
      throw err;
    }
    await admin.unsafe(`REVOKE CONNECT ON DATABASE "${name}" FROM PUBLIC`);
  } finally {
    await admin.end();
  }
}

/** Create or update the control database, and list the company the app already runs for as the first. */
export async function prepareControl() {
  await ensureDatabase(env.CONTROL_DB_NAME);
  await runMigrations(databaseUrl(env.CONTROL_DB_NAME), controlMigrationsDir());
  const domain = hostOnly(new URL(env.APP_URL).host);
  const [primary] = await control.select().from(tenants).where(eq(tenants.isPrimary, true));
  if (!primary)
    await control.insert(tenants).values({
      slug: env.PRIMARY_COMPANY_SLUG,
      name: env.PRIMARY_COMPANY_NAME,
      status: "active",
      isPrimary: true,
      dbName: primaryDbName(),
      domain,
      modules: [...MODULE_KEYS],
      // Not something it does; a manager can switch it on under Customise.
      modulesOff: ["cases"],
    });
  else if (primary.domain !== domain)
    await control.update(tenants).set({ domain, updatedAt: new Date() }).where(eq(tenants.id, primary.id));
  return refreshTenants();
}

/** Drizzle wraps the database's own message ("relation … already exists") in one holding the whole query. */
function messageOf(err: unknown) {
  const cause = err instanceof Error && err.cause instanceof Error ? err.cause : err;
  return (cause instanceof Error ? cause.message : String(cause)).slice(0, 500);
}

/** `crm migrate`: every database, one after another. Returns the companies that could not be updated. */
export async function migrateAll(log: (line: string) => void = console.log) {
  await prepareControl();
  const failed: string[] = [];
  const rows = await control.select().from(tenants).orderBy(tenants.id);
  for (const t of rows) {
    // Never finished being created: the super admin site finishes it.
    if (t.status === "creating" || t.status === "failed") continue;
    try {
      await runMigrations(databaseUrl(t.dbName));
      if (t.lastError) await control.update(tenants).set({ lastError: null }).where(eq(tenants.id, t.id));
      log(`${t.slug}: up to date`);
    } catch (err) {
      failed.push(t.slug);
      await control
        .update(tenants)
        .set({ lastError: messageOf(err) })
        .where(eq(tenants.id, t.id));
      log(`${t.slug}: FAILED — ${messageOf(err)}`);
    }
  }
  await refreshTenants();
  return failed;
}

/** New companies start with these unless the super admin chooses others. */
export function cleanModules(modules: ModuleKey[]) {
  return withRequiredModules(modules);
}

/**
 * Build a company that is already listed: database, tables, preset roles, first manager. Every step
 * can be repeated, so a company that failed halfway is finished by running this again.
 */
export async function buildTenant(id: number) {
  const [row] = await control.select().from(tenants).where(eq(tenants.id, id));
  if (!row) throw new Error("Company not found.");
  if (row.status !== "creating" && row.status !== "failed") throw new Error("This company already exists.");
  try {
    await ensureDatabase(row.dbName);
    await runMigrations(databaseUrl(row.dbName));
    await runInTenant(toTenant(row), async () => {
      await ensurePresetRoles();
      const email = row.adminEmail!;
      await db.transaction(async (tx) => {
        const [there] = await tx.select({ id: users.id }).from(users).limit(1);
        if (there) return;
        const [created] = await tx
          .insert(users)
          .values({ username: email, name: row.adminName!, role: "manager", email })
          .returning({ id: users.id });
        await setUserRoles(tx, created!.id, [await presetRole("manager")]);
      });
      await applyTemplate(row.template);
    });
    await control
      .update(tenants)
      // An active company never carries a day to be deleted on (tenancy/deletion.ts).
      .set({
        status: "active",
        lastError: null,
        deleteAfter: null,
        deleteReason: null,
        updatedAt: new Date(),
      })
      .where(eq(tenants.id, id));
  } catch (err) {
    console.error(`creating company ${row.slug} failed`, err);
    await control
      .update(tenants)
      .set({ status: "failed", lastError: messageOf(err), updatedAt: new Date() })
      .where(eq(tenants.id, id));
  }
  await refreshTenants();
  const [done] = await control.select().from(tenants).where(eq(tenants.id, id));
  return done!;
}
