// Team Work API (mounted at /api/team-work, behind the Team Work module).
import { todayIst } from "@crm/shared/time";
import { z } from "zod";
import { overseesIn, requirePermission } from "../../auth/middleware";
import { db } from "../../db/client";
import { logActivity } from "../../lib/audit";
import { router } from "../../lib/context";
import { allowedFor, both, seenIn } from "../../lib/scope";
import { v } from "../../lib/validate";
import { hoursWorkbook } from "./export";
import "./jobs";
import {
  board,
  clearStatus,
  daySummary,
  digest,
  myStatus,
  projectReport,
  saveReport,
  setStatus,
  statusProjects,
  workSummary,
} from "./service";

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .optional();
const range = z.object({ from: day, to: day, projectId: z.coerce.number().int().positive().optional() });

const sees = overseesIn("team_work");

export const teamWorkRoutes = router()
  .get("/board", async (c) => c.json(await board(c.get("user"))))
  .get("/status", async (c) =>
    c.json({ status: await myStatus(c.get("user").id), projects: await statusProjects(c.get("user")) }),
  )
  .put(
    "/status",
    v(
      "json",
      z.object({ projectId: z.number().int().positive().nullish(), note: z.string().max(500).default("") }),
    ),
    async (c) => {
      const body = c.req.valid("json");
      await setStatus(c.get("user"), { projectId: body.projectId ?? null, note: body.note });
      return c.json({ status: await myStatus(c.get("user").id), message: "Status updated." });
    },
  )
  .delete("/status", async (c) => {
    await clearStatus(c.get("user"));
    return c.json({ ok: true, message: "Status cleared." });
  })
  .get(
    "/day",
    v("query", z.object({ date: day, userId: z.coerce.number().int().positive().optional() })),
    async (c) => {
      const user = c.get("user");
      const q = c.req.valid("query");
      return c.json(await daySummary(user, q.userId ?? user.id, q.date ?? todayIst()));
    },
  )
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
      return c.json({ ok: true, message: "Today's summary saved." });
    },
  )

  // ---- people who look after others ----
  .get("/digest", sees, v("query", z.object({ date: day })), async (c) =>
    c.json(
      await digest(
        c.req.valid("query").date ?? todayIst(),
        new Date(),
        await seenIn(c.get("user"), "team_work"),
      ),
    ),
  )
  .get("/projects", sees, v("query", range), async (c) => {
    const q = c.req.valid("query");
    const today = todayIst();
    return c.json(
      await projectReport(
        q.projectId ?? null,
        q.from ?? `${today.slice(0, 7)}-01`,
        q.to ?? today,
        new Date(),
        await seenIn(c.get("user"), "team_work"),
      ),
    );
  })
  .get("/hours.xlsx", sees, requirePermission("reports.export"), v("query", range), async (c) => {
    const q = c.req.valid("query");
    const today = todayIst();
    const from = q.from ?? `${today.slice(0, 7)}-01`;
    const to = q.to ?? today;
    const me = c.get("user");
    const only = both(await seenIn(me, "team_work"), await allowedFor(me, "reports.export"));
    const book = await hoursWorkbook(from, to, new Date(), only);
    await logActivity(db, me, "Report Exported", "team_work", null, `Project hours ${from} to ${to}`);
    return c.body(book, 200, {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="hours-${from}-to-${to}.xlsx"`,
    });
  })
  .get("/summary", sees, async (c) => c.json(await workSummary(c.get("user"))));
