import { AsyncLocalStorage } from "node:async_hooks";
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

type Lent = { tenantId: number; client: ReturnType<typeof createClient>; over: boolean };
const lent = new AsyncLocalStorage<Lent>();

/** The pool the code in force should use: one lent to it for this piece of work, or the company's own. */
function inForce() {
  const tenant = currentTenant();
  const loan = lent.getStore();
  // Anything that outlives the work it was lent for goes back to the company's ordinary pool.
  return loan && !loan.over && loan.tenantId === tenant.id ? loan.client : clientFor(tenant);
}

/**
 * Run work for the company in force on connections of its own, closed the moment it is done.
 *
 * A company's ordinary pool keeps a connection open for 20 quiet seconds, which suits people at work
 * but not something that visits every company in turn: a job that runs each minute would hold a
 * connection open for every company at once, and Postgres allows only so many. Jobs and the super
 * admins' lists go through here, so they cost as many connections as run side by side.
 */
export async function withOwnConnections<T>(fn: () => Promise<T>): Promise<T> {
  const tenant = currentTenant();
  const loan: Lent = {
    tenantId: tenant.id,
    client: createClient(databaseUrl(tenant.dbName), env.TENANT_DB_POOL),
    over: false,
  };
  try {
    return await lent.run(loan, fn);
  } finally {
    loan.over = true;
    await loan.client.sql.end({ timeout: 5 }).catch(() => {});
  }
}

/**
 * The current company's own connection pool, for work that goes on after the request's code has
 * returned (a download that is read from the database as it is sent). Take it while the company is
 * still in force and keep hold of it: `db` cannot be used there.
 */
export const tenantSql = () => clientFor(currentTenant()).sql;

/** The current company's database (tenancy/context.ts). Throws when no company is set. */
export const db: Db = new Proxy({} as Db, {
  get(_target, prop) {
    const real = inForce().db;
    const value = Reflect.get(real, prop, real);
    return typeof value === "function" ? value.bind(real) : value;
  },
});

/** A transaction handle or the root db: services accept either. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0] | Db;
export { schema };
