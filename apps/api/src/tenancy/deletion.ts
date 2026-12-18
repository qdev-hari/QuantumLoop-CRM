// Deleting a company for good. It is paused first, then waits a week in which it can still be kept; after
// that its database and files are removed. The entry in the super admins' log stays.
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { and, eq, lte } from "drizzle-orm";
import postgres from "postgres";
import { databaseUrl, dropClient } from "../db/client";
import { env } from "../env";
import { dbNameFor } from "./provision";
import { control, refreshTenants } from "./registry";
import { platformAudit, tenants } from "./schema";

export const KEEP_DAYS = 7;

/** Remove every company whose week is over. One failure is recorded and tried again later. */
export async function purgeDeleted(now = new Date()) {
  const due = await control
    .select()
    .from(tenants)
    .where(and(lte(tenants.deleteAfter, now), eq(tenants.isPrimary, false)));
  let gone = 0;
  for (const t of due) {
    try {
      // Only ever a database this app made for a company, never the first company's or another program's.
      if (t.isPrimary || t.status === "active" || !t.dbName.startsWith(dbNameFor("")))
        throw new Error(`"${t.dbName}" is not a database that may be deleted.`);
      // The week counts from a pause. One paused only after it was marked had been working in between,
      // so that mark is not an instruction to delete it now: it is taken off, and has to be given again.
      const markedAt = t.deleteAfter!.getTime() - KEEP_DAYS * 86_400_000;
      if (t.status === "suspended" && (t.suspendedAt?.getTime() ?? 0) > markedAt + 60_000) {
        await control
          .update(tenants)
          .set({ deleteAfter: null, deleteReason: null, updatedAt: new Date() })
          .where(eq(tenants.id, t.id));
        await control.insert(platformAudit).values({
          adminName: "System",
          action: "Company kept",
          tenantId: t.id,
          tenantName: t.name,
          details: { why: "It was paused after it was marked for deletion. Mark it again if it should go." },
        });
        continue;
      }
      await dropClient(t.id);
      const admin = postgres(databaseUrl("postgres"), { max: 1, onnotice: () => {} });
      try {
        await admin.unsafe(`DROP DATABASE IF EXISTS "${t.dbName.replaceAll('"', "")}" WITH (FORCE)`);
      } finally {
        await admin.end();
      }
      await rm(join(resolve(env.DATA_DIR), "tenants", String(Number(t.id))), {
        recursive: true,
        force: true,
      });
      await control.delete(tenants).where(eq(tenants.id, t.id));
      await control.insert(platformAudit).values({
        adminName: "System",
        action: "Company deleted for good",
        tenantName: t.name,
        details: { slug: t.slug, reason: t.deleteReason },
      });
      gone += 1;
    } catch (err) {
      console.error(`deleting company ${t.slug} failed`, err);
      await control
        .update(tenants)
        .set({ lastError: `Deleting it failed: ${err instanceof Error ? err.message : err}`.slice(0, 500) })
        .where(eq(tenants.id, t.id));
    }
  }
  if (due.length) await refreshTenants();
  return gone;
}
