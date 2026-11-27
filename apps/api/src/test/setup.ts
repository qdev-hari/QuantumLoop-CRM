// Preloaded by `bun test`. Points the app at a throwaway database (TEST_DATABASE_URL, or
// crm_test on the dev server), creates it if needed and applies migrations once.
// Set TEST_DB_NAME to give a parallel test run its own database.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";

const base = process.env.TEST_DATABASE_URL ?? "postgres://crm:crm@localhost:5433/crm_test";
const url = new URL(base);
if (process.env.TEST_DB_NAME) url.pathname = `/${process.env.TEST_DB_NAME}`;
const dbName = url.pathname.slice(1);

process.env.DATABASE_URL = url.toString();
process.env.NODE_ENV = "test";
process.env.SESSION_SECRET ??= "test-secret-test-secret-test-secret-123";
process.env.APP_URL = "http://localhost:5173";
process.env.SESSION_COOKIE_SECURE = "false";
process.env.DEV_LOGIN = "false";
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "crm-test-data-"));

const admin = new URL(url.toString());
admin.pathname = "/postgres";
const sql = postgres(admin.toString(), { max: 1, onnotice: () => {} });
const exists = await sql`SELECT 1 FROM pg_database WHERE datname = ${dbName}`;
if (!exists.length) await sql.unsafe(`CREATE DATABASE "${dbName}"`);
await sql.end();

const { runMigrations } = await import("../db/migrate");
await runMigrations(url.toString());
