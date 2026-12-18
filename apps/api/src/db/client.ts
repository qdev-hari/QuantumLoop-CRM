import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { env } from "../env";
import { currentTenant, type Tenant } from "../tenancy/context";
import * as schema from "./schema";

/** The same server and login as DATABASE_URL, another database. */
export function databaseUrl(name: string) {
  const url = new URL(env.DATABASE_URL);
  url.pathname = `/${name}`;
  return url.toString();
}

export function createClient(url: string, max = 5) {
  const sql = postgres(url, {
    max,
    // Connections are only held while a company is busy, so many quiet companies cost nothing.
    idle_timeout: 20,
    connect_timeout: 10,
    onnotice: () => {},
    // Dates come back as JS Date for timestamptz; date columns stay strings via the schema mode.
  });
  return { sql, db: drizzle(sql, { schema, casing: undefined }) };
}

const clients = new Map<number, ReturnType<typeof createClient>>();

function clientFor(tenant: Tenant) {
  let client = clients.get(tenant.id);
  if (!client) {
    client = createClient(databaseUrl(tenant.dbName), env.TENANT_DB_POOL);
    clients.set(tenant.id, client);
  }
  return client;
}

/** Close a company's connections, before its database is deleted. */
export async function dropClient(tenantId: number) {
  const client = clients.get(tenantId);
  clients.delete(tenantId);
  await client?.sql.end({ timeout: 2 });
}

export type Db = ReturnType<typeof createClient>["db"];

/**
 * The current company's own connection pool, for work that goes on after the request's code has
 * returned (a download that is read from the database as it is sent). Take it while the company is
 * still in force and keep hold of it: `db` cannot be used there.
 */
export const tenantSql = () => clientFor(currentTenant()).sql;

/** The current company's database (tenancy/context.ts). Throws when no company is set. */
export const db: Db = new Proxy({} as Db, {
  get(_target, prop) {
    const real = clientFor(currentTenant()).db;
    const value = Reflect.get(real, prop, real);
    return typeof value === "function" ? value.bind(real) : value;
  },
});

/** A transaction handle or the root db: services accept either. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0] | Db;
export { schema };
