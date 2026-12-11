// Attendance API (mounted at /api/attendance, behind the Attendance module).
import { ATTENDANCE_MODES, LEAVE_TYPES, WFH_DECISIONS } from "@crm/shared/attendance";
import { todayIst } from "@crm/shared/time";
import { z } from "zod";
import { managerOnly } from "../../auth/middleware";
import { router } from "../../lib/context";
import { forbidden } from "../../lib/errors";
import { idParam, v } from "../../lib/validate";
import { registerWorkbook } from "./export";
import {
  cancelRequest,
  decideRequests,
  myRequests,
  pendingRequests,
  requestCorrection,
  requestLeave,
  todaySummary,
} from "./requests";
import {
  addHoliday,
  correctTimes,
  decide,
  deleteHoliday,
  getSettings,
  listHolidays,
  myToday,
  pendingApprovals,
  personMonth,
  punchIn,
  punchOut,
  register,
  saveSettings,
  switchMode,
  teamToday,
  updateHoliday,
} from "./service";

const month = z.object({
  month: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .optional(),
  userId: z.coerce.number().int().positive().optional(),
});
const mode = z.object({ mode: z.enum(ATTENDANCE_MODES) });
const holiday = z.object({ day: z.string().default(""), name: z.string().default("") });
const thisMonth = () => todayIst().slice(0, 7);

export const attendanceRoutes = router()
  // ---- everyone: their own attendance ----
  .get("/today", async (c) => c.json(await myToday(c.get("user").id)))
  .post("/punch-in", v("json", mode), async (c) =>
    c.json(await punchIn(c.get("user"), c.req.valid("json").mode)),
  )
  .post("/punch-out", async (c) => c.json(await punchOut(c.get("user"))))
  .post("/mode", v("json", mode), async (c) =>
    c.json(await switchMode(c.get("user"), c.req.valid("json").mode)),
  )
  // Someone else's month is for managers.
  .get("/month", v("query", month), async (c) => {
    const user = c.get("user");
    const q = c.req.valid("query");
    const userId = q.userId ?? user.id;
    if (userId !== user.id && user.role !== "manager")
      throw forbidden("Only managers can see other people's attendance.");
    return c.json(await personMonth(userId, q.month ?? thisMonth()));
  })
  .get(
    "/holidays",
    v("query", z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() })),
    async (c) =>
      c.json({ holidays: await listHolidays(c.req.valid("query").year ?? Number(todayIst().slice(0, 4))) }),
  )
  .get("/settings", async (c) => c.json(await getSettings()))
  .get("/requests", async (c) => c.json({ requests: await myRequests(c.get("user").id) }))
  .post(
    "/requests/correction",
    v(
      "json",
      z.object({
        day: z.string().default(""),
        mode: z.enum(ATTENDANCE_MODES),
        punchIn: z.string().default(""),
        punchOut: z.string().nullish(),
        reason: z.string().default(""),
      }),
    ),
    async (c) => {
      const body = c.req.valid("json");
      const request = await requestCorrection(c.get("user"), { ...body, punchOut: body.punchOut ?? null });
      return c.json({ request, message: "Correction sent to the managers." });
    },
  )
  .post(
    "/requests/leave",
    v(
      "json",
      z.object({
        day: z.string().default(""),
        endDay: z.string().nullish(),
        leaveType: z.enum(LEAVE_TYPES),
        reason: z.string().default(""),
      }),
    ),
    async (c) => {
      const body = c.req.valid("json");
      const request = await requestLeave(c.get("user"), { ...body, endDay: body.endDay || null });
      return c.json({ request, message: "Leave request sent to the managers." });
    },
  )
  .post("/requests/:id/cancel", v("param", idParam), async (c) => {
    await cancelRequest(c.get("user"), c.req.valid("param").id);
    return c.json({ ok: true, message: "Request cancelled." });
  })

  // ---- managers ----
  .get("/team", managerOnly, async (c) => c.json(await teamToday()))
  .get("/approvals", managerOnly, async (c) =>
    c.json({ items: await pendingApprovals(), requests: await pendingRequests() }),
  )
  .get("/summary", managerOnly, async (c) => c.json(await todaySummary((await teamToday()).people)))
  .post(
    "/requests/decide",
    managerOnly,
    v(
      "json",
      z.object({
        ids: z.array(z.number().int().positive()).max(500),
        decision: z.enum(WFH_DECISIONS),
        note: z.string().max(500).default(""),
      }),
    ),
    async (c) => {
      const body = c.req.valid("json");
      const result = await decideRequests(c.get("user"), body.ids, body.decision, body.note);
      return c.json({
        ...result,
        message: `${result.decided} ${result.decided === 1 ? "request" : "requests"} ${body.decision}.`,
      });
    },
  )
  .get("/register.xlsx", managerOnly, v("query", month), async (c) => {
    const m = c.req.valid("query").month ?? thisMonth();
    return c.body(await registerWorkbook(m), 200, {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="attendance-${m}.xlsx"`,
    });
  })
  .post(
    "/approvals",
    managerOnly,
    v(
      "json",
      z.object({
        ids: z.array(z.number().int().positive()).max(500),
        decision: z.enum(WFH_DECISIONS),
        note: z.string().max(500).default(""),
      }),
    ),
    async (c) => {
      const body = c.req.valid("json");
      const result = await decide(c.get("user"), body.ids, body.decision, body.note);
      return c.json({
        ...result,
        message: `${result.decided} WFH ${result.decided === 1 ? "day" : "days"} ${body.decision}.`,
      });
    },
  )
  .get("/register", managerOnly, v("query", month), async (c) =>
    c.json(await register(c.req.valid("query").month ?? thisMonth())),
  )
  .patch(
    "/days/:id",
    managerOnly,
    v("param", idParam),
    v("json", z.object({ punchIn: z.string(), punchOut: z.string().nullish() })),
    async (c) => {
      const body = c.req.valid("json");
      await correctTimes(c.get("user"), c.req.valid("param").id, {
        punchIn: body.punchIn,
        punchOut: body.punchOut ?? null,
      });
      return c.json({ ok: true, message: "Times corrected." });
    },
  )
  .post("/holidays", managerOnly, v("json", holiday), async (c) =>
    c.json({ holiday: await addHoliday(c.get("user"), c.req.valid("json")), message: "Holiday added." }),
  )
  .patch("/holidays/:id", managerOnly, v("param", idParam), v("json", holiday), async (c) =>
    c.json({
      holiday: await updateHoliday(c.get("user"), c.req.valid("param").id, c.req.valid("json")),
      message: "Holiday updated.",
    }),
  )
  .delete("/holidays/:id", managerOnly, v("param", idParam), async (c) => {
    await deleteHoliday(c.get("user"), c.req.valid("param").id);
    return c.json({ ok: true, message: "Holiday removed." });
  })
  .put(
    "/settings",
    managerOnly,
    v("json", z.object({ workingDays: z.array(z.number().int().min(0).max(6)).max(7) })),
    async (c) =>
      c.json({ ...(await saveSettings(c.get("user"), c.req.valid("json").workingDays)), message: "Saved." }),
  );
