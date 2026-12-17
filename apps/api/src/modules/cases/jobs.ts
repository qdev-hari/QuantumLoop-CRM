// Each morning: remind people of follow-ups and visits due today, and tell managers about what slipped.
import { caseNumber } from "@crm/shared/records";
import { addDays, longDate, nowTimeIst, todayIst } from "@crm/shared/time";
import { and, eq, lt, lte } from "drizzle-orm";
import { db } from "../../db/client";
import { caseFollowups, cases, caseVisits, notifications } from "../../db/schema";
import { registerJob } from "../../jobs";
import { transaction } from "../../lib/tx";
import { notify } from "../notifications/service";
import { visitRules } from "./service";

export async function sendCaseReminders(now = new Date()) {
  const { remindAt, remindDaysBefore } = await visitRules();
  if (nowTimeIst(now) < remindAt) return 0;
  const today = todayIst(now);
  const soon = addDays(today, remindDaysBefore);
  const yesterday = addDays(today, -1);
  let sent = 0;
  /** Once per person, case, kind and day, however often the job runs. */
  const once = async (userId: number | null, caseId: number, kind: string, title: string, body: string) => {
    if (!userId) return;
    await transaction(async (tx) => {
      const [there] = await tx
        .select({ id: notifications.id })
        .from(notifications)
        .where(
          and(
            eq(notifications.userId, userId),
            eq(notifications.caseId, caseId),
            eq(notifications.kind, kind),
            eq(notifications.dueOn, today),
          ),
        );
      if (there) return;
      await notify(tx, { userId, caseId, kind, title, body, dueOn: today });
      sent += 1;
    });
  };

  const followUps = await db
    .select({
      caseId: caseFollowups.caseId,
      ownerId: caseFollowups.ownerId,
      day: caseFollowups.day,
      managerId: cases.managerId,
    })
    .from(caseFollowups)
    .innerJoin(cases, eq(cases.id, caseFollowups.caseId))
    .where(and(eq(caseFollowups.status, "open"), lte(caseFollowups.day, soon)));
  for (const f of followUps) {
    const no = caseNumber(f.caseId);
    if (remindDaysBefore && f.day === soon)
      await once(f.ownerId, f.caseId, "case_followup_soon", `Follow up on ${no} on ${longDate(f.day)}`, "");
    if (f.day === today) await once(f.ownerId, f.caseId, "case_followup_due", `Follow up on ${no} today`, "");
    // Said once, the day after: the list keeps showing it as overdue.
    if (f.day === yesterday) {
      await once(
        f.ownerId,
        f.caseId,
        "case_followup_late",
        `Follow-up on ${no} is overdue`,
        "It was due yesterday.",
      );
      if (f.managerId !== f.ownerId)
        await once(
          f.managerId,
          f.caseId,
          "case_followup_late",
          `Follow-up on ${no} is overdue`,
          "It was due yesterday.",
        );
    }
  }
  const visits = await db
    .select({
      caseId: caseVisits.caseId,
      assigneeId: caseVisits.assigneeId,
      day: caseVisits.day,
      timeFrom: caseVisits.timeFrom,
      managerId: cases.managerId,
    })
    .from(caseVisits)
    .innerJoin(cases, eq(cases.id, caseVisits.caseId))
    .where(and(eq(caseVisits.status, "scheduled"), lt(caseVisits.day, addDays(today, 1))));
  for (const v of visits) {
    const no = caseNumber(v.caseId);
    if (v.day === today)
      await once(
        v.assigneeId,
        v.caseId,
        "case_visit_due",
        `Visit for ${no} today`,
        v.timeFrom ? `From ${v.timeFrom}` : "",
      );
    if (v.day === yesterday)
      await once(
        v.managerId,
        v.caseId,
        "case_visit_late",
        `Visit for ${no} did not happen`,
        "It was planned for yesterday.",
      );
  }
  return sent;
}

registerJob({
  name: "case-reminders",
  everyMinutes: 5,
  module: "cases",
  run: () => sendCaseReminders(),
});
