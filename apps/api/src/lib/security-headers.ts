// Security headers on every response, and a content security policy on every HTML page. The app sends
// them itself so they hold whatever sits in front of it. Hono's secureHeaders() is not used: its
// defaults add Cross-Origin-Resource-Policy: same-origin, which would stop mail apps loading the
// company logo from /api/auth/email-logo.png.
import { createMiddleware } from "hono/factory";
import { requestHost } from "../tenancy/middleware";

export type CspMode = "enforce" | "report" | "off";
type Options = { https: boolean; mode: CspMode; indexHtml: string | null };

// Set only when the route has not set its own: several routes send their own nosniff, and the
// support sign-in sends Referrer-Policy: no-referrer, and theirs must win.
const ALWAYS: Array<[string, string]> = [
  ["X-Content-Type-Options", "nosniff"],
  ["X-Frame-Options", "SAMEORIGIN"],
  ["Referrer-Policy", "strict-origin-when-cross-origin"],
  // Visit photos use the camera and check-ins use the location, so those stay on for the app itself.
  ["Permissions-Policy", "camera=(self), geolocation=(self), microphone=(), payment=(), usb=()"],
];
// No includeSubDomains and no preload: a company can bring a domain of its own, and its other
// subdomains are not ours to force onto HTTPS.
const HSTS = "max-age=31536000";

/**
 * A sha256 source for each inline <script> in the page (one with no src attribute), so the theme script
 * in index.html runs without allowing inline scripts in general. Worked out from the built page, never
 * written down by hand: the build may change the script.
 */
export function inlineScriptHashes(html: string): string[] {
  const hashes: string[] = [];
  for (const [, attrs = "", body = ""] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (/\ssrc\s*=/i.test(` ${attrs}`)) continue;
    hashes.push(`sha256-${new Bun.CryptoHasher("sha256").update(body).digest("base64")}`);
  }
  return hashes;
}

// The Host header is the visitor's to set on any non-API path, so it reaches the policy only when it
// looks like a host name and nothing else.
const PLAIN_HOST = /^[a-z0-9.-]+(:\d{1,5})?$/i;

/**
 * Where each source in the policy comes from:
 * - script-src: the app's own files, plus the inline theme script by its hash.
 * - style-src 'unsafe-inline': the theme script adds a <style>, UI libraries write inline styles, and
 *   email designs are inline styles throughout. Google Fonts serves the stylesheets.
 * - font-src: Google Fonts, for the standard font and each person's chosen one.
 * - img-src data: blob: https:: camera previews are blob: URLs; email designs may show pictures from any
 *   HTTPS address. The email preview is a sandboxed srcdoc frame, which inherits this policy.
 * - media-src blob:: the camera preview.
 * - connect-src: the API, plus the live socket by name, because Safari before 15.4 does not count
 *   ws:/wss: as 'self'.
 * - frame-src: the OpenStreetMap map on a field visit (features/field/status.tsx).
 * - worker-src and manifest-src: the service worker and the PWA manifest.
 */
function policyFor(scriptHashes: string[], socket: string | null) {
  return [
    "default-src 'self'",
    `script-src ${["'self'", ...scriptHashes.map((h) => `'${h}'`)].join(" ")}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob:",
    `connect-src 'self'${socket ? ` ${socket}` : ""}`,
    "frame-src 'self' https://www.openstreetmap.org",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join("; ");
}

export function securityHeaders({ https, mode, indexHtml }: Options) {
  const hashes = indexHtml ? inlineScriptHashes(indexHtml) : [];
  const policyHeader =
    mode === "enforce"
      ? "Content-Security-Policy"
      : mode === "report"
        ? "Content-Security-Policy-Report-Only"
        : null;
  const scheme = https ? "wss" : "ws";

  return createMiddleware(async (c, next) => {
    await next();
    const apply = (headers: Headers) => {
      for (const [name, value] of ALWAYS) if (!headers.has(name)) headers.set(name, value);
      if (https && !headers.has("Strict-Transport-Security")) headers.set("Strict-Transport-Security", HSTS);
      // JSON, pictures, spreadsheets and PDFs get no policy, which keeps the browser's PDF viewer working.
      if (!policyHeader || !(headers.get("content-type") ?? "").toLowerCase().startsWith("text/html")) return;
      const host = requestHost(c);
      headers.set(policyHeader, policyFor(hashes, PLAIN_HOST.test(host) ? `${scheme}://${host}` : null));
    };
    try {
      apply(c.res.headers);
    } catch {
      // A response whose headers cannot be changed: copy it once, then add them.
      c.res = new Response(c.res.body, c.res);
      apply(c.res.headers);
    }
  });
}
