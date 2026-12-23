import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { serveStatic, upgradeWebSocket, websocket } from "hono/bun";
import { api } from "./app";
import { env, isProduction } from "./env";
import { startJobs } from "./jobs";
import { publicDir } from "./lib/public-dir";
import { addressLimit } from "./lib/rate-limit";
import { securityHeaders } from "./lib/security-headers";
import { liveSocketHandler } from "./modules/notifications/socket";
import { ensurePresetRoles } from "./modules/roles/service";
import { platformApi } from "./platform/routes";
import { tenancy } from "./tenancy/middleware";
import { adminOrigin, forEachTenant } from "./tenancy/registry";

export function buildServer() {
  const root = new Hono();
  const dir = publicDir();
  root.use(
    "*",
    securityHeaders({
      https: env.SESSION_COOKIE_SECURE,
      mode: env.CSP_MODE,
      indexHtml: dir ? readFileSync(join(dir, "index.html"), "utf8") : null,
    }),
  );
  root.use("/api/*", addressLimit);
  root.use("/api/*", tenancy);
  root.route("/api/platform", platformApi);
  root.get("/api/live", upgradeWebSocket(liveSocketHandler));
  root.route("/api", api);

  if (dir) {
    // Hashed build assets never change, so browsers may keep them; index.html is always revalidated.
    root.use("/assets/*", async (c, next) => {
      await next();
      c.header("Cache-Control", "public, max-age=31536000, immutable");
    });
    root.use("/*", serveStatic({ root: dir }));
    const index = Bun.file(join(dir, "index.html"));
    root.get("*", async (c) => {
      c.header("Cache-Control", "no-cache");
      return c.html(await index.text());
    });
  } else {
    root.get("/", (c) =>
      c.text(
        "QuantumLoop CRM API is running. Start the web app with `bun run dev:web` and open http://localhost:5173.",
      ),
    );
  }
  return root;
}

export function serve() {
  const root = buildServer();
  forEachTenant("writing preset roles", ensurePresetRoles).catch((err) =>
    console.error("The company list could not be read. Run `crm migrate` (bun run db:migrate) first.", err),
  );
  const server = Bun.serve({
    port: env.PORT,
    hostname: env.LISTEN_HOST,
    fetch: root.fetch,
    websocket,
    maxRequestBodySize: 21 * 1024 * 1024,
    idleTimeout: 60,
  });
  startJobs();
  if (isProduction && !env.TRUST_PROXY_HEADERS)
    console.warn(
      "TRUST_PROXY_HEADERS is off, so the server cannot tell its visitors' addresses apart: the per-address request limit is inactive.",
    );
  console.log(`QuantumLoop CRM listening on http://localhost:${server.port}`);
  console.log(`Super admin site: ${adminOrigin()}`);
  return server;
}
