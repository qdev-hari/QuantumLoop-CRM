import { MODULES, type ModuleKey, type PermissionKey, seesOthers } from "@crm/shared/access";
import type { Role } from "@crm/shared/enums";
import { getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../lib/context";
import { AppError } from "../lib/errors";
import { cookieOptions, loadSession, SESSION_COOKIE } from "./sessions";

const NO_FILES = "Support access can't download files.";
/** Their own conversations, calendar and live feed; and downloads, which would be logged as the manager's. */
const CLOSED_TO_SUPPORT = /^\/api\/(chat|reminders|calendar|live|profiles\/me)(\/|$)/;
// Refused before the route runs: a download writes in the activity log who took it, and on a support
// visit that would be the manager who let support in. A new route that hands over a file belongs here.
export const DOWNLOADS = /\/(export|company-export|pdf|file|[^/]+\.(xlsx|csv|pdf))$/;

/** A support visit looks and nothing more. */
function refuseSupport(method: string, path: string) {
  if (method !== "GET" && method !== "HEAD")
    throw new AppError(403, "Support access is view only. Nothing was changed.");
  if (DOWNLOADS.test(path)) throw new AppError(403, NO_FILES);
  if (CLOSED_TO_SUPPORT.test(path)) throw new AppError(403, "This is not open to support.");
}

export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE) ?? "";
  const session = await loadSession(token);
  if (!session) throw new AppError(401, "Sign in to continue.");
  // A password given by someone else is only good for choosing their own.
  if (session.user.mustChangePassword && c.req.path !== "/api/profiles/me/password")
    throw new AppError(403, "Choose your own password to continue.");
  if (session.user.support) refuseSupport(c.req.method, c.req.path);
  c.set("user", session.user);
  c.set("sessionId", session.id);
  if (session.refreshed) setCookie(c, SESSION_COOKIE, token, cookieOptions(session.expiresAt));
  await next();
  // Whatever else would hand over a file.
  if (session.user.support && c.res.headers.get("content-disposition")?.startsWith("attachment"))
    throw new AppError(403, NO_FILES);
});

/** Role guard. Messages follow the Flask decorators (app.py L723-750). */
export function requireRole(...roles: Role[]) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const user = c.get("user");
    if (!roles.includes(user.role)) {
      const message =
        roles.length === 1 && roles[0] === "manager"
          ? "Only managers can access that."
          : "Only managers and Field Sales Executives can access that.";
      throw new AppError(403, message);
    }
    await next();
  });
}

/** Module guard: the person's roles must switch this part of the app on. */
export function requireModule(module: ModuleKey) {
  const label = MODULES.find((m) => m.key === module)?.label ?? module;
  return createMiddleware<AppEnv>(async (c, next) => {
    if (!c.get("user").modules.includes(module))
      throw new AppError(403, `Your role does not include ${label}. Ask a manager for access.`);
    await next();
  });
}

/** For people whose roles let them see others in this module. Handlers still limit it to whom. */
export function overseesIn(module: ModuleKey) {
  return createMiddleware<AppEnv>(async (c, next) => {
    if (!seesOthers(c.get("user").grants, module))
      throw new AppError(403, "Your role only includes your own records here.");
    await next();
  });
}

/** For people with this permission. Handlers still limit it to the people they reach. */
export function requirePermission(permission: PermissionKey) {
  return createMiddleware<AppEnv>(async (c, next) => {
    if (!c.get("user").grants.can[permission])
      throw new AppError(403, "Your role does not allow that. Ask a manager for access.");
    await next();
  });
}

export const managerOnly = requireRole("manager");
export const fieldOrManager = requireRole("manager", "field_sales");
