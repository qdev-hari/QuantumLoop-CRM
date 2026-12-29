import { sql as dsql } from "drizzle-orm";
import { type ErrorHandler, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { requireAuth, requireModule } from "./auth/middleware";
import { authRoutes } from "./auth/routes";
import type { AppEnv } from "./lib/context";
import { AppError } from "./lib/errors";
import { heavyLimit, userLimit } from "./lib/rate-limit";
import { smallBodies } from "./lib/small-bodies";
import { activityRoutes } from "./modules/activity/routes";
import { attendanceRoutes } from "./modules/attendance/routes";
import { branchesRoutes } from "./modules/branches/routes";
import { calendarRoutes } from "./modules/calendar/routes";
import { syncAfterChanges } from "./modules/calendar/sync";
import { dailyRoutes } from "./modules/cases/daily-routes";
import { casesRoutes } from "./modules/cases/routes";
import { chatRoutes } from "./modules/chat/routes";
import { companiesRoutes, contactsRoutes } from "./modules/companies/routes";
import { customizeRoutes } from "./modules/customize/routes";
import { dashboardRoutes } from "./modules/dashboard/routes";
import { emailRoutes } from "./modules/email/routes";
import { fieldRoutes } from "./modules/field/routes";
import { filesRoutes } from "./modules/files/routes";
import { announcementsRoutes, exportRoutes, helpRoutes } from "./modules/help/routes";
import { invoicesRoutes, settingsRoutes } from "./modules/invoices/routes";
import { leadsRoutes } from "./modules/leads/routes";
import { locationsRoutes } from "./modules/locations/routes";
import { meetingsRoutes } from "./modules/meetings/routes";
import { liveRoutes } from "./modules/notifications/routes";
import { projectsRoutes } from "./modules/projects/routes";
import { remindersRoutes } from "./modules/reminders/routes";
import { renewalsRoutes } from "./modules/renewals/routes";
import { reportsRoutes } from "./modules/reports/routes";
import { rolesRoutes } from "./modules/roles/routes";
import { searchRoutes } from "./modules/search/routes";
import { tasksRoutes } from "./modules/tasks/routes";
import { teamWorkRoutes } from "./modules/teamwork/routes";
import { profileRoutes } from "./modules/users/profile";
import { usersRoutes } from "./modules/users/routes";
import { clientAddress, sameSiteOnly } from "./tenancy/middleware";
import { control } from "./tenancy/registry";

const protectedApi = new Hono<AppEnv>()
  .use(requireAuth)
  .use(userLimit)
  .use(heavyLimit)
  // Changes to tasks, projects, reminders and leads reach Google Calendar within seconds.
  .use(syncAfterChanges)
  // Each part of the app is open only to roles that include it.
  .use("/dashboard/*", requireModule("dashboard"))
  .use("/leads/*", requireModule("leads"))
  .use("/companies/*", requireModule("companies"))
  .use("/contacts/*", requireModule("companies"))
  .use("/activity/*", requireModule("activity_logs"))
  .use("/field/*", requireModule("field_visits"))
  .use("/cases/*", requireModule("cases"))
  .use("/invoices/*", requireModule("invoices"))
  .use("/settings/*", requireModule("invoice_settings"))
  .use("/projects/*", requireModule("projects"))
  .use("/tasks/*", requireModule("tasks"))
  .use("/reminders/*", requireModule("reminders"))
  .use("/attendance/*", requireModule("attendance"))
  .use("/team-work/*", requireModule("team_work"))
  .use("/renewals/*", requireModule("renewals"))
  .use("/chat/*", requireModule("chat"))
  .route("/users", usersRoutes)
  .route("/roles", rolesRoutes)
  .route("/branches", branchesRoutes)
  .route("/customize", customizeRoutes)
  .route("/profiles", profileRoutes)
  .route("/email", emailRoutes)
  .route("/calendar", calendarRoutes)
  .route("/dashboard", dashboardRoutes)
  .route("/leads", leadsRoutes)
  .route("/companies", companiesRoutes)
  .route("/contacts", contactsRoutes)
  .route("/search", searchRoutes)
  .route("/activity", activityRoutes)
  .route("/field", fieldRoutes)
  .route("/cases/daily", dailyRoutes)
  .route("/cases", casesRoutes)
  .route("/files", filesRoutes)
  .route("/reports", reportsRoutes)
  .route("/invoices", invoicesRoutes)
  .route("/settings", settingsRoutes)
  .route("/projects", projectsRoutes)
  .route("/tasks", tasksRoutes)
  .route("/reminders", remindersRoutes)
  .route("/meetings", meetingsRoutes)
  .route("/attendance", attendanceRoutes)
  .route("/locations", locationsRoutes)
  .route("/team-work", teamWorkRoutes)
  .route("/renewals", renewalsRoutes)
  .route("/chat", chatRoutes)
  .route("/live", liveRoutes)
  .route("/help", helpRoutes)
  .route("/announcements", announcementsRoutes)
  .route("/company-export", exportRoutes);

export const api = new Hono<AppEnv>()
  .use(async (c, next) => {
    c.set("remoteAddr", clientAddress(c));
    await next();
  })
  .use(sameSiteOnly)
  .use(smallBodies)
  .get("/health", async (c) => {
    await control.execute(dsql`select 1`);
    return c.json({ ok: true });
  })
  .route("/auth", authRoutes)
  .route("/", protectedApi);

export const onError: ErrorHandler<any> = (err, c) => {
  if (err instanceof AppError) {
    return c.json(
      {
        error: {
          code: err.code,
          message: err.message,
          ...(err.fields ? { fields: err.fields } : {}),
          ...err.extra,
        },
      },
      err.status,
    );
  }
  if (err instanceof HTTPException) {
    const status = err.status;
    const message = status === 413 ? "That upload is too large." : err.message || "Request refused.";
    return c.json({ error: { code: status === 413 ? "too_large" : "bad_request", message } }, status);
  }
  console.error(err);
  return c.json({ error: { code: "server_error", message: "Something went wrong. Please try again." } }, 500);
};
api.onError(onError);

api.notFound((c) => c.json({ error: { code: "not_found", message: "Not found." } }, 404));

export type AppType = typeof api;
