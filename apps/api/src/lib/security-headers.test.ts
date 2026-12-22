import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { client } from "../test/helpers";
import { type CspMode, inlineScriptHashes, securityHeaders } from "./security-headers";

const THEME = "\n  document.documentElement.dataset.theme = 'dark';\n";
const PAGE = `<!doctype html><html><head>
<script type="module" src="/assets/index.js"></script>
<script>${THEME}</script>
<script src="/registerSW.js"></script>
</head><body></body></html>`;
const sha = (text: string) => `sha256-${new Bun.CryptoHasher("sha256").update(text).digest("base64")}`;

function app(options: { https?: boolean; mode?: CspMode } = {}) {
  return new Hono()
    .use(securityHeaders({ https: options.https ?? false, mode: options.mode ?? "enforce", indexHtml: PAGE }))
    .get("/api/thing", (c) => c.json({ ok: true }))
    .get("/api/quiet", (c) => {
      c.header("Referrer-Policy", "no-referrer");
      return c.json({ ok: true });
    })
    .get("*", (c) => c.html(PAGE));
}
const get = (a: Hono, path: string, host = "crm.example.com") =>
  a.request(`http://${host}${path}`, { headers: { host } });
const csp = (res: Response) => res.headers.get("content-security-policy") ?? "";

describe("security headers", () => {
  test("inlineScriptHashes hashes only scripts without src", () => {
    expect(inlineScriptHashes(PAGE)).toEqual([sha(THEME)]);
  });

  test("a JSON response has the four standard headers and no policy", async () => {
    const res = await get(app(), "/api/thing");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(res.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(res.headers.get("permissions-policy")).toContain("camera=(self)");
    expect(res.headers.has("content-security-policy")).toBe(false);
    expect(res.headers.has("content-security-policy-report-only")).toBe(false);
  });

  test("an HTML page carries the policy with the script hash", async () => {
    const policy = csp(await get(app(), "/"));
    expect(policy).toContain(`'${sha(THEME)}'`);
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("frame-ancestors 'self'");
    expect(policy).not.toContain("unsafe-eval");
    expect(policy).toMatch(/script-src 'self' 'sha256-[^']+'(;|$)/);
  });

  test("HSTS and wss:// only over HTTPS", async () => {
    const secure = await get(app({ https: true }), "/", "acme.crm.example.com");
    expect(secure.headers.get("strict-transport-security")).toBe("max-age=31536000");
    expect(csp(secure)).toContain("connect-src 'self' wss://acme.crm.example.com");
    const plain = await get(app({ https: false }), "/", "localhost:3100");
    expect(plain.headers.has("strict-transport-security")).toBe(false);
    expect(csp(plain)).toContain("connect-src 'self' ws://localhost:3100");
  });

  test("a header the route set itself is kept", async () => {
    const res = await get(app(), "/api/quiet");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });

  test("a Host header that is not a plain host name never reaches the policy", async () => {
    const res = await app().request("http://localhost/", { headers: { host: `evil.test"; script-src *` } });
    const policy = csp(res);
    expect(policy).toContain("default-src 'self'");
    expect(policy).not.toContain("evil.test");
    expect(policy).toContain("connect-src 'self';");
  });

  test("report mode uses the report-only header; off sends no policy", async () => {
    const report = await get(app({ mode: "report" }), "/");
    expect(report.headers.has("content-security-policy")).toBe(false);
    expect(report.headers.get("content-security-policy-report-only")).toContain("default-src 'self'");
    const off = await get(app({ mode: "off" }), "/");
    expect(off.headers.has("content-security-policy")).toBe(false);
    expect(off.headers.has("content-security-policy-report-only")).toBe(false);
    expect(off.headers.get("x-frame-options")).toBe("SAMEORIGIN");
  });

  test("the real server sends them too", async () => {
    const res = await client().get("/api/health");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });
});
