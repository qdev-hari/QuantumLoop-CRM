import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { setupTest } from "../test/helpers";
import { addressKeyOf, createLimiter, isHeavy, limitBy, normalizeAddress } from "./rate-limit";

const MINUTE = 60_000;
const clock = (start = 1_000_000) => {
  let t = start;
  return { now: () => t, pass: (ms: number) => (t += ms) };
};

describe("createLimiter", () => {
  test("allows max calls per window, then refuses until the window ends", () => {
    const time = clock();
    const limiter = createLimiter({ max: 3, windowMs: MINUTE, maxKeys: 10, now: time.now });
    for (let i = 0; i < 3; i++) expect(limiter.take("a").ok).toBe(true);
    const refused = limiter.take("a");
    expect(refused.ok).toBe(false);
    expect(refused.retryAfterSec).toBeGreaterThanOrEqual(1);
    expect(refused.retryAfterSec).toBeLessThanOrEqual(60);
    time.pass(MINUTE);
    expect(limiter.take("a").ok).toBe(true);
  });

  test("counts each key separately", () => {
    const time = clock();
    const limiter = createLimiter({ max: 1, windowMs: MINUTE, maxKeys: 10, now: time.now });
    expect(limiter.take("a").ok).toBe(true);
    expect(limiter.take("a").ok).toBe(false);
    expect(limiter.take("b").ok).toBe(true);
  });

  test("holds at most maxKeys; a newcomer passes uncounted while it is full", () => {
    const time = clock();
    const limiter = createLimiter({ max: 1, windowMs: MINUTE, maxKeys: 2, now: time.now });
    limiter.take("a");
    limiter.take("b");
    expect(limiter.take("c").ok).toBe(true);
    expect(limiter.take("c").ok).toBe(true);
    expect(limiter.size()).toBe(2);
    time.pass(MINUTE);
    limiter.take("d");
    expect(limiter.size()).toBe(1);
    expect(limiter.take("d").ok).toBe(false);
  });
});

describe("addresses", () => {
  test("normalizeAddress joins IPv4-mapped and same-/64 addresses", () => {
    expect(normalizeAddress("::ffff:203.0.113.5")).toBe("203.0.113.5");
    expect(normalizeAddress("2001:db8:1:2::9")).toBe(normalizeAddress("2001:db8:1:2:aaaa::1"));
    expect(normalizeAddress("2001:db8:1:3::9")).not.toBe(normalizeAddress("2001:db8:1:2::9"));
    expect(normalizeAddress("2001:DB8:0001:0002::9")).toBe(normalizeAddress("2001:db8:1:2::9"));
  });

  test("unknown and loopback addresses are not limited", () => {
    expect(addressKeyOf("unknown")).toBeNull();
    expect(addressKeyOf("127.0.0.1")).toBeNull();
    expect(addressKeyOf("::1")).toBeNull();
    expect(addressKeyOf("203.0.113.5")).toBe("203.0.113.5");
  });

  test("downloads and imports are the heavy routes", () => {
    expect(isHeavy("GET", "/api/leads/export")).toBe(true);
    expect(isHeavy("GET", "/api/attendance/register.xlsx")).toBe(true);
    expect(isHeavy("GET", "/api/company-export")).toBe(true);
    expect(isHeavy("GET", "/api/invoices/7/pdf")).toBe(true);
    expect(isHeavy("POST", "/api/cases/import")).toBe(true);
    expect(isHeavy("GET", "/api/leads")).toBe(false);
    expect(isHeavy("POST", "/api/files/lead")).toBe(false);
  });
});

describe("limitBy", () => {
  const app = (max: number, key: string | null) =>
    new Hono()
      .use(limitBy(createLimiter({ max, windowMs: MINUTE, maxKeys: 10 }), () => key, "Slow down."))
      .get("/", (c) => c.text("ok"));

  test("a refusal is a 429 in the app's error shape, with Retry-After", async () => {
    const a = app(1, "k");
    expect((await a.request("/")).status).toBe(200);
    const res = await a.request("/");
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: { code: "rate_limited", message: "Slow down." } });
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
  });

  test("a null key and a max of 0 never refuse", async () => {
    const unkeyed = app(1, null);
    const off = app(0, "k");
    for (let i = 0; i < 5; i++) {
      expect((await unkeyed.request("/")).status).toBe(200);
      expect((await off.request("/")).status).toBe(200);
    }
  });
});

describe("through the server", () => {
  test("one person gets 600 requests a minute; someone else is unaffected", async () => {
    const t = await setupTest();
    const mgr = await t.user("manager");
    const other = await t.user("manager");
    const as = t.as(mgr);
    for (let i = 0; i < 600; i += 50) {
      const batch = await Promise.all(Array.from({ length: 50 }, () => as.get("/api/users/directory")));
      expect(batch.every((r) => r.status === 200)).toBe(true);
    }
    const refused = await as.get("/api/users/directory");
    expect(refused.status).toBe(429);
    expect((await refused.json()).error.code).toBe("rate_limited");
    expect((await t.as(other).get("/api/users/directory")).status).toBe(200);
  }, 60_000);

  test("downloads stop at 20 a minute while ordinary requests go on", async () => {
    const t = await setupTest();
    const mgr = await t.user("manager");
    const as = t.as(mgr);
    for (let i = 0; i < 20; i++) expect((await as.get("/api/leads/export")).status).toBe(200);
    expect((await as.get("/api/leads/export")).status).toBe(429);
    expect((await as.get("/api/leads")).status).toBe(200);
  }, 60_000);
});
