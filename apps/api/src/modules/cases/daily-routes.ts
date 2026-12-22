// The recovery daily report (mounted at /api/cases/daily, behind the Recovery module).
import { todayIst } from "@crm/shared/time";
import { z } from "zod";
import { overseesIn, requirePermission } from "../../auth/middleware";
import { db } from "../../db/client";
import { logActivity } from "../../lib/audit";
import { router } from "../../lib/context";
import { broadcast } from "../../lib/realtime";
import { allowedFor, both, seenIn } from "../../lib/scope";
import { v } from "../../lib/validate";
import { currentTenant } from "../../tenancy/context";
import { saveReport } from "../teamwork/service";
import { rangeWorkbook, recoveryDay, recoveryRange, recoveryTeamDay } from "./daily";
import "./daily-jobs";

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .optional();
const range = z.object({ from: day, to: day });
const sees = overseesIn("cases");
const defaults = (q: { from?: string; to?: string }) => {
  const today = todayIst();
  return { from: q.from ?? `${today.slice(0, 7)}-01`, to: q.to ?? today };
};

export const dailyRoutes = router()
  .get(
    "/day",
    v("query", z.object({ date: day, userId: z.coerce.number().int().positive().optional() })),
    async (c) => {
      const user = c.get("user");
      const q = c.req.valid("query");
      c.header("Cache-Control", "no-store");
      return c.json(await recoveryDay(user, q.userId ?? user.id, q.date ?? todayIst()));
    },
  )
  /** Today's note. It is the same note as Team Work's daily summary. */
  .put(
    "/day/report",
    v(
      "json",
      z.object({
        done: z.string().default(""),
        blockers: z.string().default(""),
        plan: z.string().default(""),
      }),
    ),
    async (c) => {
      await saveReport(c.get("user"), c.req.valid("json"));
      broadcast({ type: "invalidate", keys: ["cases:daily"] });
      return c.json({ ok: true, message: "Today's report saved." });
    },
  )

  // ---- people who look after others ----
  .get("/team", sees, v("query", z.object({ date: day })), async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(
      await recoveryTeamDay(c.req.valid("query").date ?? todayIst(), await seenIn(c.get("user"), "cases")),
    );
  })
  .get("/range", sees, v("query", range), async (c) => {
    const { from, to } = defaults(c.req.valid("query"));
    c.header("Cache-Control", "no-store");
    return c.json(await recoveryRange(from, to, await seenIn(c.get("user"), "cases")));
  })
  .get("/range.xlsx", sees, requirePermission("reports.export"), v("query", range), async (c) => {
    const { from, to } = defaults(c.req.valid("query"));
    const me = c.get("user");
    const only = both(await seenIn(me, "cases"), await allowedFor(me, "reports.export"));
    const book = await rangeWorkbook(from, to, only, currentTenant().name);
    await logActivity(db, me, "Report Exported", "cases", null, `Daily report totals ${from} to ${to}`);
    return c.body(book, 200, {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="daily-report-${from}-to-${to}.xlsx"`,
    });
  });
