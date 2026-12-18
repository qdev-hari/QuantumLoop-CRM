// Which company the running code works for. Every company (tenant) has its own database, its own
// files and its own live sockets; they are all reached through the tenant set here, so a query can
// only ever touch the company whose address the request came in on.
import { AsyncLocalStorage } from "node:async_hooks";
import type { ModuleKey } from "@crm/shared/access";
import type { CompanyTheme } from "@crm/shared/appearance";

export type TenantStatus = "creating" | "active" | "suspended" | "failed";

export type Tenant = {
  id: number;
  /** The company's part of the address: <slug>.<PLATFORM_DOMAIN>. */
  slug: string;
  name: string;
  status: TenantStatus;
  /** The company the app ran for before it had companies. It keeps the original database and files. */
  isPrimary: boolean;
  dbName: string;
  /** A full address of its own, used instead of the slug address. */
  domain: string | null;
  /** Modules in use. Roles can only switch on modules from this list. */
  modules: ModuleKey[];
  /** Modules the plan allows; the company may have switched some off. */
  planModules: ModuleKey[];
  /** Its own logo: a file in its branding folder. */
  logo: string | null;
  /** The small square one, for the menu rail and the browser tab. In the same folder. */
  icon: string | null;
  /** Set by its managers; null is the standard look. */
  theme: CompanyTheme | null;
  maxUsers: number | null;
  /** When set, only Google accounts on this email domain can sign in. */
  emailDomain: string | null;
};

const store = new AsyncLocalStorage<Tenant>();

// The test suites written before companies existed query the database outside any request. They get
// a default company; the isolation tests switch it off to prove nothing relies on it.
let testDefault: Tenant | null = null;
export function setTestTenant(tenant: Tenant | null) {
  if (process.env.NODE_ENV !== "test") throw new Error("setTestTenant is for tests only");
  testDefault = tenant;
}

export function runInTenant<T>(tenant: Tenant, fn: () => T): T {
  return store.run(tenant, fn);
}

export function currentTenant(): Tenant {
  const tenant = store.getStore() ?? testDefault;
  if (!tenant) throw new Error("No company in context: this code must run inside runInTenant().");
  return tenant;
}

/**
 * In-memory state kept separately for each company. User ids repeat between companies, so a plain
 * module-level Map keyed by user id would mix them up.
 */
export function perTenant<T>(make: () => T): () => T {
  const all = new Map<number, T>();
  return () => {
    const { id } = currentTenant();
    let value = all.get(id);
    if (value === undefined) {
      value = make();
      all.set(id, value);
    }
    return value;
  };
}
