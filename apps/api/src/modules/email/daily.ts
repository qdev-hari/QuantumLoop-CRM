// The daily list: one email to each person with tasks due today or late, on working days.
import { weekdayIndex } from "@crm/shared/attendance";
import { caseNumber } from "@crm/shared/records";
import { daysBetween, nowTimeIst, todayIst } from "@crm/shared/time";
import { and, asc, eq, isNotNull, isNull, lte } from "drizzle-orm";
import { db } from "../../db/client";
import { emailOutbox, users, workTaskAssignees, workTasks } from "../../db/schema";
import { getSettings, holidayMap } from "../attendance/service";
import { deliverSoon, readSettings } from "./deliver";
import { linkTo, sendsEmail } from "./queue";

const KIND = "task_daily";
const SHOWN = 20;
/** Started late, or switched on in the afternoon: this many hours after its time it is left for tomorrow. */
const WINDOW_HOURS = 4;
const minutes = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3));

export async function queueDailyTasks(now = new Date()) {
  if (!(await sendsEmail(db, KIND))) return 0;
  const { dailyAt } = await readSettings();
  const late = minutes(nowTimeIst(now)) - minutes(dailyAt);
  if (late < 0 || late > WINDOW_HOURS * 60) return 0;
  const today = todayIst(now);
  const [{ workingDays }, holidays] = await Promise.all([getSettings(), holidayMap(today, today)]);
  if (!workingDays.includes(weekdayIndex(today)) || holidays.has(today)) return 0;

  const rows = await db
    .select({
      userId: users.id,
      off: users.emailOff,
      title: workTasks.title,
      caseId: workTasks.caseId,
      due: workTasks.dueDate,
    })
    .from(workTaskAssignees)
    .innerJoin(workTasks, eq(workTasks.id, workTaskAssignees.taskId))
    .innerJoin(users, eq(users.id, workTaskAssignees.userId))
    .where(
      and(
        isNull(workTasks.closedAs),
        lte(workTasks.dueDate, today),
        isNull(users.deactivatedAt),
        isNotNull(users.email),
      ),
    )
    .orderBy(asc(users.id), asc(workTasks.dueDate), asc(workTasks.id));
  const people = new Map<number, string[]>();
  for (const r of rows) {
    if (r.off.includes(KIND)) continue;
    const days = daysBetween(r.due!, today);
    const when = days === 0 ? "due today" : `${days} ${days === 1 ? "day" : "days"} late`;
    const line = `• ${r.caseId ? `Task on ${caseNumber(r.caseId)}` : r.title}, ${when}`;
    const lines = people.get(r.userId);
    if (lines) lines.push(line);
    else people.set(r.userId, [line]);
  }
  let made = 0;
  for (const [userId, lines] of people) {
    const more = lines.length - SHOWN;
    const done = await db
      .insert(emailOutbox)
      .values({
        kind: KIND,
        userId,
        day: today,
        values: {
          title: "Your tasks for today",
          count: `${lines.length} ${lines.length === 1 ? "task" : "tasks"}`,
          tasks: [...lines.slice(0, SHOWN), ...(more > 0 ? [`and ${more} more`] : [])].join("\n"),
          link: linkTo("/tasks"),
        },
      })
      .onConflictDoNothing()
      .returning({ id: emailOutbox.id });
    made += done.length;
  }
  if (made) deliverSoon();
  return made;
}
