// The two daily notifications: a reminder to write today's note, and the managers' digest.
// The minute job checks the IST clock; each notification is sent at most once a day per person.
import { weekdayIndex } from "@crm/shared/attendance";
import { istParts, todayIst } from "@crm/shared/time";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../../db/client";
import { notifications, users } from "../../db/schema";
import { registerJob } from "../../jobs";
import { transaction } from "../../lib/tx";
import { getSettings, holidayMap } from "../attendance/service";
import { notify } from "../notifications/service";
import { digest } from "./service";

/** IST wall-clock times, "HH:MM". */
export const REMIND_AT = "18:30";
export const DIGEST_AT = "20:00";

export const hm = (now: Date) => {
  const p = istParts(now);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
};

export async function workingDay(day: string) {
  const [{ workingDays }, holidays] = await Promise.all([getSettings(), holidayMap(day, day)]);
  return workingDays.includes(weekdayIndex(day)) && !holidays.has(day);
}

export async function alreadySent(userId: number, kind: string, day: string) {
  const [row] = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(and(eq(notifications.userId, userId), eq(notifications.kind, kind), eq(notifications.dueOn, day)));
  return Boolean(row);
}

/** At REMIND_AT: everyone who worked today and has not written their note. */
export async function sendReminders(now = new Date()) {
  const day = todayIst(now);
  if (hm(now) < REMIND_AT || !(await workingDay(day))) return 0;
  const { notSubmitted } = await digest(day, now);
  let sent = 0;
  for (const p of notSubmitted) {
    // Someone with Recovery too may have had that reminder instead: it is the same note.
    if (
      (await alreadySent(p.id, "teamwork_reminder", day)) ||
      (await alreadySent(p.id, "recovery_reminder", day))
    )
      continue;
    await transaction((tx) =>
      notify(tx, {
        userId: p.id,
        kind: "teamwork_reminder",
        dueOn: day,
        title: "Write today's work summary",
        body: "A few lines on what you did, anything blocking you, and tomorrow's plan.",
      }),
    );
    sent += 1;
  }
  return sent;
}

/** At DIGEST_AT: each active manager gets the day in one line. */
export async function sendDigest(now = new Date()) {
  const day = todayIst(now);
  if (hm(now) < DIGEST_AT || !(await workingDay(day))) return 0;
  const d = await digest(day, now);
  const worked = d.people.filter((p) => p.worked).length;
  if (!worked) return 0;
  const hours = Math.round((d.seconds / 3600) * 10) / 10;
  const title = `Today: ${worked - d.notSubmitted.length} of ${worked} summaries in · ${hours}h logged${
    d.blockers ? ` · ${d.blockers} ${d.blockers === 1 ? "blocker" : "blockers"}` : ""
  }`;
  const managers = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, "manager"), isNull(users.deactivatedAt)));
  let sent = 0;
  for (const m of managers) {
    if (await alreadySent(m.id, "teamwork_digest", day)) continue;
    await transaction((tx) =>
      notify(tx, {
        userId: m.id,
        kind: "teamwork_digest",
        dueOn: day,
        title,
        body: "Open the daily digest.",
      }),
    );
    sent += 1;
  }
  return sent;
}

registerJob({
  name: "team-work-notes",
  everyMinutes: 5,
  module: "team_work",
  run: async () => {
    await sendReminders();
    await sendDigest();
  },
});
