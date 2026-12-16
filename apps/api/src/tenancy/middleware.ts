// First thing every API request meets: which company (or the super admin site) is this address?
import type { Context } from "hono";
import { getConnInfo } from "hono/bun";
import { csrf } from "hono/csrf";
import { createMiddleware } from "hono/factory";
import { env } from "../env";
import { runInTenant } from "./context";
import { allTenants, resolveHost, sameSite, tenantOrigin } from "./registry";

/** The address the browser used. The proxy in front must pass the Host header on unchanged. */
export const requestHost = (c: Context) => c.req.header("host") ?? new URL(c.req.url).host;

export function clientAddress(c: Context) {
  if (env.TRUST_PROXY_HEADERS) {
    const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
    if (forwarded) return forwarded;
  }
  try {
    return getConnInfo(c).remote.address ?? "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * JSON bodies cannot be sent cross-site without a CORS preflight, which this API never grants; the
 * origin check covers form and multipart posts (SPEC S5). Only the very same address is accepted:
 * one company's site is as foreign to another's as any other website.
 */
export const sameSiteOnly = csrf({ origin: (origin, c) => sameSite(origin, requestHost(c)) });

// Google only redirects to addresses registered in advance, so every company shares one callback
// address. The state ends in ".<slug>"; the visit is passed on to that company's own address, which
// holds the cookie with the matching state and the PKCE verifier. Without that cookie the code is
// useless, and the destination is always a listed company.
const CALLBACKS = new Set(["/api/auth/google/callback", "/api/calendar/callback"]);
export const stateFor = (random: string, slug: string) => `${random}.${slug}`;

const refuse = (c: Context, status: 403 | 404, code: string, message: string) =>
  c.json({ error: { code, message } }, status, { "Cache-Control": "no-store" });

export const tenancy = createMiddleware(async (c, next) => {
  const path = c.req.path;
  // The deploy check asks 127.0.0.1, which is no company's address.
  if (path === "/api/health") return next();
  const target = await resolveHost(requestHost(c));

  if (CALLBACKS.has(path)) {
    const slug = (c.req.query("state") ?? "").split(".")[1];
    const owner = slug ? (await allTenants()).find((t) => t.slug === slug) : undefined;
    if (owner && !(target?.kind === "tenant" && target.tenant.id === owner.id))
      return c.redirect(`${tenantOrigin(owner)}${path}${new URL(c.req.url).search}`);
  }

  const platform = path === "/api/platform" || path.startsWith("/api/platform/");
  if (target?.kind === "admin") return platform ? next() : refuse(c, 404, "not_found", "Not found.");
  if (platform) return refuse(c, 404, "not_found", "Not found.");

  if (!target || target.tenant.status === "creating" || target.tenant.status === "failed")
    return refuse(
      c,
      404,
      "unknown_company",
      "There is no company at this address. Check the link you were given.",
    );
  if (target.tenant.status === "suspended")
    return refuse(
      c,
      403,
      "company_suspended",
      `${target.tenant.name}'s account is paused. Contact your administrator.`,
    );
  return runInTenant(target.tenant, next);
});
