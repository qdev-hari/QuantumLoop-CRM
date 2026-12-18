// Inside a company: its managers' help requests to the platform, the platform's announcements, and a copy
// of all the company's data for its managers.

import { todayIst } from "@crm/shared/time";
import { z } from "zod";
import { managerOnly } from "../../auth/middleware";
import { db } from "../../db/client";
import { logActivity } from "../../lib/audit";
import { router } from "../../lib/context";
import { idParam, str, v } from "../../lib/validate";
import { currentFor } from "../../platform/announcements";
import { exportCompany } from "../../platform/companies";
import { answerFromCompany, ask, closeFromCompany, myRequest, myRequests } from "../../platform/help";
import { currentTenant } from "../../tenancy/context";

export const announcementsRoutes = router().get("/", async (c) => {
  c.header("Cache-Control", "no-store");
  return c.json({ announcements: await currentFor(currentTenant().id) });
});

export const helpRoutes = router()
  .use(managerOnly)
  .get("/", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ requests: await myRequests() });
  })
  .post("/", v("json", z.object({ subject: str(150), body: str(5000) })), async (c) => {
    const { subject, body } = c.req.valid("json");
    const made = await ask(c.get("user"), subject, body);
    return c.json({ request: made, message: "Sent. You'll get a notification when support answers." });
  })
  .get("/:id", v("param", idParam), async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(await myRequest(c.req.valid("param").id));
  })
  .post("/:id/reply", v("param", idParam), v("json", z.object({ body: str(5000) })), async (c) => {
    await answerFromCompany(c.get("user"), c.req.valid("param").id, c.req.valid("json").body);
    return c.json({ ok: true, message: "Sent." });
  })
  .post("/:id/close", v("param", idParam), async (c) => {
    await closeFromCompany(c.req.valid("param").id);
    return c.json({ ok: true, message: "Closed." });
  });

/** Everything the company has, for its managers. Recorded in its activity log before any of it is sent. */
export const exportRoutes = router().get("/", managerOnly, async (c) => {
  const copy = await exportCompany();
  await logActivity(
    db,
    c.get("user"),
    "Data Exported",
    "company_settings",
    null,
    "All data",
    "A copy of everything",
  );
  const name = currentTenant().slug || "company";
  return new Response(copy.stream, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${name}-${todayIst()}.zip"`,
      "Cache-Control": "no-store",
    },
  });
});
