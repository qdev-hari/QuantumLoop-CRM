// Request limits kept in memory. One process serves every request (see realtime.ts), so a counter here
// sees them all and needs no Redis. Each limit counts in fixed one-minute windows, holds a stated
// number of keys at most, and clears what has expired while it handles a later request: no timers.
// If a limit cannot record a request it lets it through; a bookkeeping problem must never become an
// error for the person.
import type { Context, Env as HonoEnv } from "hono";
import { createMiddleware } from "hono/factory";
import { DOWNLOADS } from "../auth/middleware";
import { env } from "../env";
import { currentTenant } from "../tenancy/context";
import { clientAddress } from "../tenancy/middleware";
import type { AppEnv } from "./context";

type Options = { max: number; windowMs: number; maxKeys: number; now?: () => number };
export type Verdict = { ok: boolean; retryAfterSec: number };
export type Limiter = ReturnType<typeof createLimiter>;

const everyLimiter = new Set<{ reset(): void }>();

export function createLimiter({ max, windowMs, maxKeys, now = Date.now }: Options) {
  const hits = new Map<string, { n: number; until: number }>();
  let sweepAt = 0;
  let warnedAt = Number.NEGATIVE_INFINITY;

  const sweep = (t: number) => {
    for (const [key, entry] of hits) if (entry.until <= t) hits.delete(key);
  };

  const limiter = {
    max,
    take(key: string): Verdict {
      const t = now();
      // Once a window, forget everyone whose window has ended.
      if (t >= sweepAt) {
        sweep(t);
        sweepAt = t + windowMs;
      }
      let entry = hits.get(key);
      if (!entry || entry.until <= t) {
        if (!entry && hits.size >= maxKeys) {
          sweep(t);
          // Still full: more sources than it is sized for. Let this one through uncounted rather
          // than grow without end.
          if (hits.size >= maxKeys) {
            if (t - warnedAt >= 60_000) {
              warnedAt = t;
              console.warn(`A request limit is full (${maxKeys} sources); new sources pass uncounted.`);
            }
            return { ok: true, retryAfterSec: 0 };
          }
        }
        entry = { n: 0, until: t + windowMs };
        hits.set(key, entry);
      }
      entry.n += 1;
      return { ok: entry.n <= max, retryAfterSec: Math.max(1, Math.ceil((entry.until - t) / 1000)) };
    },
    reset() {
      hits.clear();
      sweepAt = 0;
    },
    size() {
      return hits.size;
    },
  };
  everyLimiter.add(limiter);
  return limiter;
}

/** Forget every count. Tests call it whenever the database is reset, since user ids start again at 1. */
export function resetRateLimits() {
  for (const limiter of everyLimiter) limiter.reset();
}

/**
 * Count each request under keyOf(c); null means this request is not counted. A refusal is returned,
 * not thrown: the address limit runs before any error handler. The body has the same shape onError
 * gives, so the web app shows the message and does not retry.
 */
export function limitBy<E extends HonoEnv = HonoEnv>(
  limiter: Pick<Limiter, "max" | "take">,
  keyOf: (c: Context<E>) => string | null,
  message: string,
) {
  if (limiter.max <= 0) return createMiddleware<E>((_c, next) => next());
  return createMiddleware<E>((c, next) => {
    let verdict: Verdict | null = null;
    try {
      const key = keyOf(c);
      if (key !== null) verdict = limiter.take(key);
    } catch (err) {
      console.error("request limit skipped", err);
    }
    if (verdict && !verdict.ok)
      return Promise.resolve(
        c.json({ error: { code: "rate_limited", message } }, 429, {
          "Retry-After": String(verdict.retryAfterSec),
        }),
      );
    return next();
  });
}

/**
 * One key per connection: IPv4 as it is, IPv6 cut to its first four groups (the /64). One home
 * connection is handed billions of IPv6 addresses, so counting each one separately would count nothing.
 */
export function normalizeAddress(address: string) {
  let a = address.trim().toLowerCase();
  if (a.startsWith("::ffff:") && a.includes(".")) a = a.slice("::ffff:".length);
  if (!a.includes(":")) return a;
  a = a.replace(/%.*$/, "");
  const [head = "", tail] = a.split("::");
  const front = head ? head.split(":") : [];
  const back = tail ? tail.split(":") : [];
  const groups =
    tail === undefined
      ? front
      : [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back];
  return `${groups
    .slice(0, 4)
    .map((g) => (Number.parseInt(g, 16) || 0).toString(16))
    .join(":")}::/64`;
}

/**
 * The address limit's key, or null for no limit. A loopback address is the deploy's health check, or
 * every visitor at once if the proxy setting is wrong; neither may be counted as one source.
 */
export function addressKeyOf(address: string) {
  const a = address.trim().toLowerCase();
  if (a === "unknown" || a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1") return null;
  return normalizeAddress(a);
}

// ---- the app's limits ----

const MINUTE = 60_000;

// A whole branch office can share one address, so this is only a flood stop: 50 a second.
export const addressLimit = limitBy(
  createLimiter({ max: env.RATE_LIMIT_ADDRESS, windowMs: MINUTE, maxKeys: 50_000 }),
  (c) => addressKeyOf(clientAddress(c)),
  "Too many requests from this network. Wait a minute and try again.",
);

// User ids repeat across companies, so the company is part of the key. A support visit has its own
// allowance and never uses up the manager's.
const personKey = (c: Context<AppEnv>) => {
  const user = c.get("user");
  return `${currentTenant().id}:${user.id}${user.support ? ":support" : ""}`;
};

// Ten a second is far above anyone using the web app, and well below a script copying it out.
export const userLimit = limitBy<AppEnv>(
  createLimiter({ max: env.RATE_LIMIT_USER, windowMs: MINUTE, maxKeys: 20_000 }),
  personKey,
  "You are doing that too fast. Wait a moment and try again.",
);

/** Routes that build a file or read a spreadsheet in: started by hand, and costly for the server. */
export function isHeavy(method: string, path: string) {
  if (method === "GET") return DOWNLOADS.test(path) || path.endsWith("/import-template");
  return method === "POST" && path.endsWith("/import");
}

export const heavyLimit = limitBy<AppEnv>(
  createLimiter({ max: env.RATE_LIMIT_HEAVY, windowMs: MINUTE, maxKeys: 20_000 }),
  (c) => (isHeavy(c.req.method, c.req.path) ? personKey(c) : null),
  "Too many downloads and imports at once. Wait a minute and try again.",
);

/** For the super admin site: the same allowance as a person, counted apart from every company. */
export const adminLimiter = createLimiter({ max: env.RATE_LIMIT_USER, windowMs: MINUTE, maxKeys: 20_000 });
