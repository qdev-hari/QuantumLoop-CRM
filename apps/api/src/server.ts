import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Hono } from "hono";
import { serveStatic, upgradeWebSocket, websocket } from "hono/bun";
import { api } from "./app";
import { env } from "./env";
import { startJobs } from "./jobs";
import { liveSocketHandler } from "./modules/notifications/socket";
import { ensurePresetRoles } from "./modules/roles/service";
import { platformApi } from "./platform/routes";
import { tenancy } from "./tenancy/middleware";
import { adminOrigin, forEachTenant } from "./tenancy/registry";

function publicDir() {
  const candidates = [
    process.env.PUBLIC_DIR,
    join(dirname(process.execPath), "public"),
    resolve(import.meta.dir, "../../web/dist"),
  ].filter(Boolean) as string[];
  return candidates.find((d) => existsSync(join(d, "index.html"))) ?? null;
}

export function buildServer() {
  const root = new Hono();
  root.use("/api/*", tenancy);
  root.route("/api/platform", platformApi);
  root.get("/api/live", upgradeWebSocket(liveSocketHandler));
  root.route("/api", api);

  const dir = publicDir();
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
    fetch: root.fetch,
    websocket,
    maxRequestBodySize: 21 * 1024 * 1024,
    idleTimeout: 60,
  });
  startJobs();
  console.log(`QuantumLoop CRM listening on http://localhost:${server.port}`);
  console.log(`Super admin site: ${adminOrigin()}`);
  return server;
}
