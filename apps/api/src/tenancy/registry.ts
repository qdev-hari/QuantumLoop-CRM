// Finds the company for an address. The list is small, so it is kept in memory and re-read every
// few seconds (a change made from the command line is picked up without a restart).
import { isModuleKey, MODULE_KEYS } from "@crm/shared/access";
import { asc } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { databaseUrl, withOwnConnections } from "../db/client";
import { env } from "../env";
import { runInTenant, type Tenant, type TenantStatus } from "./context";
import * as schema from "./schema";

const controlSql = postgres(databaseUrl(env.CONTROL_DB_NAME), {
  max: 3,
  idle_timeout: 60,
  connect_timeout: 10,
  onnotice: () => {},
});
/** The control database (companies and super admins), never a company's own data. */
export const control = drizzle(controlSql, { schema });

const appUrl = new URL(env.APP_URL);
const suffix = `.${env.PLATFORM_DOMAIN}`;
export const ADMIN_HOST = `admin${suffix}`;

/** Names that can never be a company's address. */
const RESERVED = new Set([
  "admin",
  "api",
  "app",
  "www",
  "mail",
  "auth",
  "login",
  "static",
  "status",
  "support",
]);
export function slugProblem(slug: string): string | null {
  if (!/^[a-z][a-z0-9-]{1,29}$/.test(slug) || slug.endsWith("-") || slug.includes("--"))
    return "Use 2 to 30 lowercase letters, numbers and single hyphens, starting with a letter.";
  if (RESERVED.has(slug)) return "That address is reserved. Choose another.";
  return null;
}

export function toTenant(row: typeof schema.tenants.$inferSelect): Tenant {
  // The first company always has everything, including modules added in later releases.
  const planModules = row.isPrimary ? [...MODULE_KEYS] : row.modules.filter(isModuleKey);
  return {
    id: row.id,
    slug: row.slug,
    name: row.displayName || row.name,
    status: row.status as TenantStatus,
    isPrimary: row.isPrimary,
    dbName: row.dbName,
    domain: row.domain,
    modules: planModules.filter((m) => !row.modulesOff.includes(m)),
    planModules,
    logo: row.logo,
    icon: row.icon,
    theme: row.theme,
    maxUsers: row.maxUsers,
    emailDomain: row.isPrimary ? env.GOOGLE_ALLOWED_DOMAIN || null : row.emailDomain,
  };
}

const MAX_AGE_MS = 15_000;
let cache: { at: number; list: Tenant[] } | null = null;
let loading: Promise<Tenant[]> | null = null;

export async function allTenants(): Promise<Tenant[]> {
  if (cache && Date.now() - cache.at < MAX_AGE_MS) return cache.list;
  loading ??= (async () => {
    try {
      const rows = await control.select().from(schema.tenants).orderBy(asc(schema.tenants.id));
      cache = { at: Date.now(), list: rows.map(toTenant) };
      return cache.list;
    } catch (err) {
      // A short database hiccup should not take every company down.
      if (!cache) throw err;
      console.error("the company list could not be refreshed", err);
      cache.at = Date.now();
      return cache.list;
    } finally {
      loading = null;
    }
  })();
  return loading;
}

/** Call after changing the tenants table. */
export async function refreshTenants() {
  await loading?.catch(() => {});
  cache = null;
  return allTenants();
}

/** "Acme.example.com:5173" → "acme.example.com". */
export const hostOnly = (host: string) => host.trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");

export type Target = { kind: "admin" } | { kind: "tenant"; tenant: Tenant } | null;

/** A company answers at one address only, so a Google sign-in always returns to where it started. */
export async function resolveHost(host: string): Promise<Target> {
  const name = hostOnly(host);
  if (name === ADMIN_HOST) return { kind: "admin" };
  const list = await allTenants();
  const tenant =
    list.find((t) => t.domain === name) ??
    (name.endsWith(suffix)
      ? list.find((t) => !t.domain && t.slug === name.slice(0, -suffix.length))
      : undefined);
  return tenant ? { kind: "tenant", tenant } : null;
}

const originFor = (host: string) => `${appUrl.protocol}//${host}${appUrl.port ? `:${appUrl.port}` : ""}`;
export const tenantOrigin = (t: Pick<Tenant, "domain" | "slug">) =>
  originFor(t.domain ?? `${t.slug}${suffix}`);
export const adminOrigin = () => originFor(ADMIN_HOST);

/** Is this Origin header the site the request was sent to? */
export function sameSite(origin: string, host: string) {
  try {
    const from = new URL(origin);
    return from.protocol === appUrl.protocol && from.hostname === hostOnly(host);
  } catch {
    return false;
  }
}

/**
 * Run work for each active company, a few at a time. One company's failure never stops the others. Each
 * gets connections of its own for its turn and gives them back at the end of it, so going round every
 * company costs four connections, not one for each.
 */
export async function forEachTenant(what: string, fn: (tenant: Tenant) => Promise<unknown>) {
  const queue = (await allTenants()).filter((t) => t.status === "active");
  const worker = async () => {
    for (let t = queue.shift(); t; t = queue.shift()) {
      const tenant = t;
      try {
        await runInTenant(tenant, () => withOwnConnections(() => fn(tenant)));
      } catch (err) {
        console.error(`${what} failed for ${tenant.slug}`, err);
      }
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
}
