// The recovery daily report's two notifications, at the same times as Team Work's: a reminder to write
// today's note, and the managers' day in one line. Someone who has both modules gets one reminder.
import { todayIst } from "@crm/shared/time";
import { registerJob } from "../../jobs";
import { seenIn, within } from "../../lib/scope";
import { transaction } from "../../lib/tx";
import { viewersWhere } from "../../lib/viewer";
import { notify } from "../notifications/service";
import { alreadySent, DIGEST_AT, hm, REMIND_AT, workingDay } from "../teamwork/jobs";
import { addUp, recoveryTeamDay } from "./daily";

const rupees = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

/** At REMIND_AT: everyone with Recovery who worked today and has not written their note. */
export async function sendRecoveryReminders(now = new Date()) {
  const day = todayIst(now);
  if (hm(now) < REMIND_AT || !(await workingDay(day))) return 0;
  const { notSubmitted } = await recoveryTeamDay(day, null);
  let sent = 0;
  for (const p of notSubmitted) {
    if (
      (await alreadySent(p.id, "recovery_reminder", day)) ||
      (await alreadySent(p.id, "teamwork_reminder", day))
    )
      continue;
    await transaction((tx) =>
      notify(tx, {
        userId: p.id,
        kind: "recovery_reminder",
        dueOn: day,
        title: "Write today's daily report",
        body: "Your visits and collections are filled in. Add a few lines on the day and tomorrow's plan.",
      }),
    );
    sent += 1;
  }
  return sent;
}

/** "Today: 6 of 8 reports in · 23 visits · ₹1,85,000 reported". Counts only the notes that are owed. */
export function digestLine(
  d: Pick<Awaited<ReturnType<typeof recoveryTeamDay>>, "people" | "totals" | "notSubmitted">,
) {
  const owed = d.people.filter((p) => p.owes).length;
  const t = d.totals;
  return [
    `Today: ${owed - d.notSubmitted.length} of ${owed} reports in`,
    `${t.visits} ${t.visits === 1 ? "visit" : "visits"}`,
    `${rupees.format(t.collected)} reported`,
    ...(t.closed ? [`${t.closed} ${t.closed === 1 ? "case" : "cases"} closed`] : []),
  ].join(" · ");
}

/**
 * At DIGEST_AT: everyone who manages cases for someone gets the day in one line, for the people they
 * reach. The day is worked out once and cut down for each of them; nobody hears of a day nobody in
 * their reach worked.
 */
export async function sendRecoveryDigest(now = new Date()) {
  const day = todayIst(now);
  if (hm(now) < DIGEST_AT || !(await workingDay(day))) return 0;
  const d = await recoveryTeamDay(day, null);
  if (!d.people.some((p) => p.worked)) return 0;
  const managers = (await viewersWhere(undefined)).filter(
    (v) => v.role === "manager" || v.grants.can["cases.manage"],
  );
  let sent = 0;
  for (const m of managers) {
    const only = await seenIn(m, "cases");
    const people = d.people.filter((p) => within(only, p.id));
    if (!people.some((p) => p.worked)) continue;
    const ids = new Set(people.map((p) => p.id));
    const title = digestLine({
      people,
      totals: addUp(people.map((p) => p.figures)),
      notSubmitted: d.notSubmitted.filter((p) => ids.has(p.id)),
    });
    if (await alreadySent(m.id, "recovery_digest", day)) continue;
    await transaction((tx) =>
      notify(tx, {
        userId: m.id,
        kind: "recovery_digest",
        dueOn: day,
        title,
        body: "Open the daily report.",
      }),
    );
    sent += 1;
  }
  return sent;
}

registerJob({
  name: "recovery-daily-report",
  everyMinutes: 5,
  module: "cases",
  run: async () => {
    await sendRecoveryReminders();
    await sendRecoveryDigest();
  },
});
