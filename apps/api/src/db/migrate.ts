import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

/** Find the migrations folder: next to the executable in a release, or in src/db during development. */
export function migrationsDir() {
  const candidates = [
    process.env.MIGRATIONS_DIR,
    join(dirname(process.execPath), "migrations"),
    resolve(import.meta.dir, "migrations"),
    resolve(process.cwd(), "src/db/migrations"),
  ].filter(Boolean) as string[];
  const dir = candidates.find((d) => existsSync(join(d, "meta", "_journal.json")));
  if (!dir) throw new Error(`No migrations folder found. Looked in:\n  ${candidates.join("\n  ")}`);
  return dir;
}

export async function runMigrations(url: string) {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await migrate(drizzle(sql), { migrationsFolder: migrationsDir() });
  } finally {
    await sql.end();
  }
}
