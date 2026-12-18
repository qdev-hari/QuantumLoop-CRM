import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

/** A migrations folder: next to the executable in a release, or in src/db during development. */
function findDir(name: string, override?: string) {
  const candidates = [
    override,
    join(dirname(process.execPath), name),
    resolve(import.meta.dir, name),
    resolve(process.cwd(), "src/db", name),
  ].filter(Boolean) as string[];
  const dir = candidates.find((d) => existsSync(join(d, "meta", "_journal.json")));
  if (!dir) throw new Error(`No ${name} folder found. Looked in:\n  ${candidates.join("\n  ")}`);
  return dir;
}

/** Migrations for a company's database. */
export const migrationsDir = () => findDir("migrations", process.env.MIGRATIONS_DIR);
/** Migrations for the control database (tenancy/schema.ts). */
export const controlMigrationsDir = () => findDir("control-migrations", process.env.CONTROL_MIGRATIONS_DIR);

export async function runMigrations(url: string, folder = migrationsDir()) {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await migrate(drizzle(sql), { migrationsFolder: folder });
  } finally {
    await sql.end();
  }
}
