// The one in-process timer (PLAN 7.5). It ticks once a minute; there is no cron and no queue.
import type { ModuleKey } from "@crm/shared/access";
import { pruneExpiredSessions } from "./auth/sessions";
import { billingTick } from "./platform/billing";
import { purgeDeleted } from "./tenancy/deletion";
import { forEachTenant } from "./tenancy/registry";

type Job = {
  name: string;
  everyMinutes: number;
  /** Skip companies that do not have this module. */
  module?: ModuleKey;
  /** Runs once for each active company, with that company's database. */
  run: () => Promise<unknown>;
};
const jobs: Job[] = [];
const busy = new Set<string>();
let started = false;
let tick = 0;

export function registerJob(job: Job) {
  jobs.push(job);
}

registerJob({ name: "prune-sessions", everyMinutes: 60 * 6, run: pruneExpiredSessions });

/** Run one job for every active company. A run that is still going is not started twice. */
export async function runJob(name: string) {
  const job = jobs.find((j) => j.name === name);
  if (!job || busy.has(name)) return;
  busy.add(name);
  try {
    await forEachTenant(`job ${name}`, async (tenant) => {
      if (!job.module || tenant.modules.includes(job.module)) await job.run();
    });
  } catch (err) {
    console.error(`job ${name} failed`, err);
  } finally {
    busy.delete(name);
  }
}

export function startJobs() {
  if (started) return;
  started = true;
  setInterval(async () => {
    tick += 1;
    if (tick % 60 === 0) await purgeDeleted().catch((err) => console.error("deleting companies failed", err));
    if (tick % 60 === 30) await billingTick().catch((err) => console.error("billing reminders failed", err));
    for (const job of jobs) if (tick % job.everyMinutes === 0) await runJob(job.name);
  }, 60_000).unref?.();
}
