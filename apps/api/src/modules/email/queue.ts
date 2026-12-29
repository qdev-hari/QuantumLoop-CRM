// Writing down an email to send. It happens in the same transaction as the notification it is for, so
// there is one only if the change was saved, and nobody waits for a mail server.
import { type EmailValues, emailEvent } from "@crm/shared/email";
import { caseNumber } from "@crm/shared/records";
import { longDate } from "@crm/shared/time";
import { eq } from "drizzle-orm";
import type { Tx } from "../../db/client";
import {
  emailOutbox,
  emailSettings,
  emailTemplates,
  leads,
  meetings,
  type notifications,
  projects,
  renewalServices,
  users,
  workTasks,
} from "../../db/schema";
import { afterCommit } from "../../lib/tx";
import { currentTenant } from "../../tenancy/context";
import { tenantOrigin } from "../../tenancy/registry";
import { toWall } from "../reminders/recurrence";
import { deliverSoon } from "./deliver";

type Note = typeof notifications.$inferSelect;

/** Does this company send this email now? */
export async function sendsEmail(tx: Tx, kind: string) {
  const event = emailEvent(kind);
  if (!event) return false;
  const [settings] = await tx.select({ on: emailSettings.enabled }).from(emailSettings);
  if (!settings?.on) return false;
  const [own] = await tx
    .select({ on: emailTemplates.enabled })
    .from(emailTemplates)
    .where(eq(emailTemplates.kind, kind));
  return own?.on ?? event.on;
}

/** Where the email's button goes: the same place as the notification in the app (live-toasts.tsx). */
function pathFor(n: Note) {
  if (n.leadId) return `/leads/${n.leadId}`;
  if (n.taskId) return `/tasks/${n.taskId}`;
  if (n.caseId) return `/cases/${n.caseId}`;
  if (n.renewalId) return `/renewals/${n.renewalId}`;
  if (["attendance_wfh", "attendance_request", "attendance_missing"].includes(n.kind))
    return "/attendance/team?tab=approvals";
  if (n.kind.startsWith("attendance")) return "/attendance";
  if (n.kind.startsWith("case_")) return "/cases";
  if (n.kind === "help_reply") return "/help";
  if (n.kind === "billing") return "/customize?tab=company";
  if (n.kind === "teamwork_digest") return "/team-work?tab=digest";
  if (n.kind === "teamwork_reminder") return "/team-work?tab=day";
  if (n.kind === "recovery_digest") return "/cases/daily?tab=team";
  if (n.kind === "recovery_reminder") return "/cases/daily";
  if (n.kind.startsWith("meeting_")) return "/reminders";
  return "/";
}
export const linkTo = (path: string) => `${tenantOrigin(currentTenant())}${path}`;

/** The values that belong to this notification. The person's name and the date are added when it is sent. */
async function valuesFor(tx: Tx, n: Note): Promise<EmailValues> {
  const values: EmailValues = { title: n.title, details: n.body ?? "", link: linkTo(pathFor(n)) };
  if (n.actorId) {
    const [actor] = await tx.select({ name: users.name }).from(users).where(eq(users.id, n.actorId));
    values.actor_name = actor?.name ?? "";
  }
  if (n.taskId) {
    const [task] = await tx
      .select({
        title: workTasks.title,
        caseId: workTasks.caseId,
        priority: workTasks.priority,
        dueDate: workTasks.dueDate,
        project: projects.name,
      })
      .from(workTasks)
      .leftJoin(projects, eq(projects.id, workTasks.projectId))
      .where(eq(workTasks.id, n.taskId));
    if (task) {
      values.item = task.caseId ? `Task on ${caseNumber(task.caseId)}` : task.title;
      // What is typed on a case may be about the borrower, so it stays in the app.
      if (task.caseId) values.details = "";
      values.priority = task.priority ?? "";
      values.due_date = task.dueDate ? longDate(task.dueDate) : "";
      values.project = task.project ?? "";
    }
  } else if (n.leadId) {
    const [lead] = await tx.select({ name: leads.name }).from(leads).where(eq(leads.id, n.leadId));
    values.item = lead?.name ?? "";
  } else if (n.renewalId) {
    const [service] = await tx
      .select({ name: renewalServices.name })
      .from(renewalServices)
      .where(eq(renewalServices.id, n.renewalId));
    values.item = service?.name ?? "";
  }
  if (n.kind.startsWith("case_")) {
    values.details = "";
    values.item = n.caseId ? caseNumber(n.caseId) : "";
  }
  if (n.meetingId) {
    const [meeting] = await tx
      .select({ title: meetings.title, startsAt: meetings.startsAt, meetUrl: meetings.meetUrl })
      .from(meetings)
      .where(eq(meetings.id, n.meetingId));
    if (meeting) {
      const wall = toWall(meeting.startsAt);
      const day = wall.slice(0, 10);
      values.item = meeting.title;
      values.when = `${longDate(day)}, ${wall.slice(11, 16)} IST`;
      values.meet_link = meeting.meetUrl;
      // About to start: the button joins. Otherwise it opens the meeting in the CRM.
      values.link =
        n.kind === "meeting_soon" || n.kind === "meeting_started"
          ? meeting.meetUrl
          : linkTo(`/reminders?day=${day}&meeting=${n.meetingId}`);
    }
  }
  return values;
}

export async function queueEmail(tx: Tx, n: Note) {
  if (!(await sendsEmail(tx, n.kind))) return;
  const [to] = await tx
    .select({ email: users.email, gone: users.deactivatedAt, off: users.emailOff })
    .from(users)
    .where(eq(users.id, n.userId));
  if (!to?.email || to.gone || to.off.includes(n.kind)) return;
  await tx.insert(emailOutbox).values({ kind: n.kind, userId: n.userId, values: await valuesFor(tx, n) });
  afterCommit(deliverSoon);
}
