// The one in-process timer (PLAN 7.5). It ticks once a minute; there is no cron and no queue.
import { pruneExpiredSessions } from "./auth/sessions";

type Job = { name: string; everyMinutes: number; run: () => Promise<void> };
const jobs: Job[] = [];
let started = false;
let tick = 0;

export function registerJob(job: Job) {
  jobs.push(job);
}

registerJob({ name: "prune-sessions", everyMinutes: 60 * 6, run: pruneExpiredSessions });

export function startJobs() {
  if (started) return;
  started = true;
  setInterval(async () => {
    tick += 1;
    for (const job of jobs) {
      if (tick % job.everyMinutes !== 0) continue;
      try {
        await job.run();
      } catch (err) {
        console.error(`job ${job.name} failed`, err);
      }
    }
  }, 60_000).unref?.();
}
