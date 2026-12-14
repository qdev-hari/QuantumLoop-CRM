import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { migrationsDir } from "./migrate";

test("deliverables upgrades the existing renewals schema and preserves project data", async () => {
  const url = new URL(process.env.TEST_DATABASE_URL ?? "postgres://crm:crm@localhost:5433/crm_test");
  const name = `crm_test_upgrade_${randomUUID().replaceAll("-", "")}`;
  url.pathname = "/postgres";
  const admin = postgres(url.toString(), { max: 1, onnotice: () => {} });
  const previous = mkdtempSync(join(tmpdir(), "crm-migration-upgrade-"));
  let created = false;
  try {
    await admin.unsafe(`CREATE DATABASE "${name}"`);
    created = true;
    url.pathname = `/${name}`;
    const sql = postgres(url.toString(), { max: 1, onnotice: () => {} });
    try {
      const current = migrationsDir();
      mkdirSync(join(previous, "meta"));
      const journalPath = join(previous, "meta", "_journal.json");
      const journal = JSON.parse(readFileSync(join(current, "meta", "_journal.json"), "utf8"));
      const allMigrations = journal.entries.length;
      journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx <= 5);
      for (const entry of journal.entries) {
        copyFileSync(join(current, `${entry.tag}.sql`), join(previous, `${entry.tag}.sql`));
      }
      writeFileSync(journalPath, JSON.stringify(journal));

      // Reproduce a database already deployed from main, through the invoice-link migration.
      await migrate(drizzle(sql), { migrationsFolder: previous });
      const [owner] = await sql`
        INSERT INTO users (username, name, role) VALUES ('upgrade-owner', 'Owner', 'manager') RETURNING id
      `;
      await sql`
        INSERT INTO projects (name, project_manager_id, project_type)
        VALUES ('Existing client project', ${owner!.id}, 'SEO')
      `;
      const before = await sql`SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id`;

      await migrate(drizzle(sql), { migrationsFolder: current });
      const [project] = await sql`SELECT name, project_type, deliverables FROM projects`;
      expect(project).toEqual({ name: "Existing client project", project_type: "SEO", deliverables: [] });
      const after = await sql`SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id`;
      expect(after.slice(0, before.length)).toEqual(before);
      expect(after.length).toBe(allMigrations);
      expect(Number(after.at(-1)!.created_at)).toBeGreaterThan(Number(before.at(-1)!.created_at));
      expect(await sql`SELECT invoice_id FROM renewal_cycles LIMIT 1`).toHaveLength(0);

      await sql`UPDATE projects SET deliverables = ARRAY['Hosting', 'Deployment']`;
      await migrate(drizzle(sql), { migrationsFolder: current });
      expect((await sql`SELECT deliverables FROM projects`)[0]!.deliverables).toEqual([
        "Hosting",
        "Deployment",
      ]);
    } finally {
      await sql.end();
    }
  } finally {
    try {
      if (created) await admin.unsafe(`DROP DATABASE "${name}"`);
    } finally {
      await admin.end();
      rmSync(previous, { recursive: true, force: true });
    }
  }
  // Creates a database and runs every migration twice: past the 5 s default on a cold database.
}, 30_000);
