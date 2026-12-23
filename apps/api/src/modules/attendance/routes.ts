// Attendance API (mounted at /api/attendance, behind the Attendance module).
import { ATTENDANCE_MODES, LEAVE_TYPES, WFH_DECISIONS } from "@crm/shared/attendance";
import { todayIst } from "@crm/shared/time";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { managerOnly, overseesIn, requirePermission } from "../../auth/middleware";
import { db } from "../../db/client";
import { logActivity } from "../../lib/audit";
import { router } from "../../lib/context";
import { AppError, badRequest, forbidden } from "../../lib/errors";
import { allowedFor, both, seenIn, within } from "../../lib/scope";
import { storage } from "../../lib/storage";
import { idParam, v } from "../../lib/validate";
import {
  PHOTO_MAX_BYTES,
  punch,
  punchesOn,
  punchesToReview,
  punchPhoto,
  punchPhotoKey,
  refuseWithoutEvidence,
  reviewPunch,
} from "./evidence";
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

const sees = overseesIn("attendance");
const decides = requirePermission("attendance.approve");

export const attendanceRoutes = router()
  // ---- everyone: their own attendance ----
  .get("/today", async (c) => c.json(await myToday(c.get("user").id)))
  .post("/punch-in", v("json", mode), async (c) => {
    await refuseWithoutEvidence("in");
    return c.json(await punchIn(c.get("user"), c.req.valid("json").mode));
  })
  .post("/punch-out", async (c) => {
    await refuseWithoutEvidence("out");
    return c.json(await punchOut(c.get("user")));
  })
  // With a selfie and location, as a form: kind, mode, photo, lat, lng, accuracy, note.
  .post(
    "/punch",
    bodyLimit({
      maxSize: PHOTO_MAX_BYTES + 64 * 1024,
      onError: () => {
        throw new AppError(413, "That photo is too large.");
      },
    }),
    async (c) => {
      const form = await c.req.formData();
      const text = (k: string) => String(form.get(k) ?? "");
      const fields = z
        .object({ kind: z.enum(["in", "out"]), mode: z.enum(ATTENDANCE_MODES) })
        .safeParse({ kind: text("kind"), mode: text("mode") || "office" });
      if (!fields.success) throw badRequest("Try punching again.");
      const photo = form.get("photo");
      return c.json(
        await punch(c.get("user"), {
          ...fields.data,
          photo: photo instanceof File && photo.size ? new Uint8Array(await photo.arrayBuffer()) : null,
          fix: text("lat")
            ? { lat: Number(text("lat")), lng: Number(text("lng")), accuracy: Number(text("accuracy")) }
            : null,
          note: text("note"),
        }),
      );
    },
  )
  .get(
    "/punches",
    v("query", z.object({ day: z.string().max(10), userId: z.coerce.number().int().positive().optional() })),
    async (c) => {
      const me = c.get("user");
      const q = c.req.valid("query");
      const userId = q.userId ?? me.id;
      if (userId !== me.id && !within(await seenIn(me, "attendance"), userId))
        throw forbidden("Only their managers can see other people's attendance.");
      return c.json({ punches: await punchesOn(userId, q.day) });
    },
  )
  .get("/punches/:id/photo", v("param", idParam), async (c) => {
    const me = c.get("user");
    const file = await punchPhoto(c.req.valid("param").id, me.id, await seenIn(me, "attendance"));
    return new Response(storage.file(punchPhotoKey(file)), {
      headers: {
        "Content-Type": file.endsWith(".webp") ? "image/webp" : "image/jpeg",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  })
  .post("/mode", v("json", mode), async (c) =>
    c.json(await switchMode(c.get("user"), c.req.valid("json").mode)),
  )
  // Someone else's month is for managers.
  .get("/month", v("query", month), async (c) => {
    const user = c.get("user");
    const q = c.req.valid("query");
    const userId = q.userId ?? user.id;
    if (userId !== user.id && !within(await seenIn(user, "attendance"), userId))
      throw forbidden("Only their managers can see other people's attendance.");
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

  // ---- people who look after others, each limited to whom they reach ----
  .get("/team", sees, async (c) =>
    c.json(await teamToday(new Date(), await seenIn(c.get("user"), "attendance"))),
  )
  .get("/approvals", decides, async (c) => {
    const only = await allowedFor(c.get("user"), "attendance.approve");
    return c.json({
      items: await pendingApprovals(only),
      requests: await pendingRequests(only),
      punches: await punchesToReview(only),
    });
  })
  .get("/summary", sees, async (c) => {
    const me = c.get("user");
    const team = await teamToday(new Date(), await seenIn(me, "attendance"));
    return c.json(await todaySummary(team.people, await allowedFor(me, "attendance.approve")));
  })
  .post(
    "/requests/decide",
    decides,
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
      const result = await decideRequests(
        c.get("user"),
        body.ids,
        body.decision,
        body.note,
        await allowedFor(c.get("user"), "attendance.approve"),
      );
      return c.json({
        ...result,
        message: `${result.decided} ${result.decided === 1 ? "request" : "requests"} ${body.decision}.${
          result.visits.length
            ? result.visits.length === 1
              ? ` 1 visit is planned on those days: ${result.visits[0]!.number}. Move it or give it to someone else.`
              : ` ${result.visits.length} visits are planned on those days: ${result.visits.map((v) => v.number).join(", ")}. Move them or give them to someone else.`
            : ""
        }`,
      });
    },
  )
  .get("/register.xlsx", sees, requirePermission("reports.export"), v("query", month), async (c) => {
    const me = c.get("user");
    const m = c.req.valid("query").month ?? thisMonth();
    const only = both(await seenIn(me, "attendance"), await allowedFor(me, "reports.export"));
    const book = await registerWorkbook(m, only);
    await logActivity(db, me, "Report Exported", "attendance", null, `Attendance register ${m}`);
    return c.body(book, 200, {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="attendance-${m}.xlsx"`,
    });
  })
  .post(
    "/approvals",
    decides,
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
      const result = await decide(
        c.get("user"),
        body.ids,
        body.decision,
        body.note,
        await allowedFor(c.get("user"), "attendance.approve"),
      );
      return c.json({
        ...result,
        message: `${result.decided} WFH ${result.decided === 1 ? "day" : "days"} ${body.decision}.`,
      });
    },
  )
  .get("/register", sees, v("query", month), async (c) =>
    c.json(
      await register(
        c.req.valid("query").month ?? thisMonth(),
        new Date(),
        await seenIn(c.get("user"), "attendance"),
      ),
    ),
  )
  .patch(
    "/days/:id",
    decides,
    v("param", idParam),
    v(
      "json",
      z.object({ punchIn: z.string(), punchOut: z.string().nullish(), reason: z.string().default("") }),
    ),
    async (c) => {
      const body = c.req.valid("json");
      await correctTimes(
        c.get("user"),
        c.req.valid("param").id,
        { punchIn: body.punchIn, punchOut: body.punchOut ?? null, reason: body.reason },
        await allowedFor(c.get("user"), "attendance.approve"),
      );
      return c.json({ ok: true, message: "Times corrected." });
    },
  )
  .post(
    "/punches/:id/review",
    decides,
    v("param", idParam),
    v("json", z.object({ note: z.string().max(500).default("") })),
    async (c) => {
      const me = c.get("user");
      await reviewPunch(
        me,
        c.req.valid("param").id,
        c.req.valid("json").note,
        await allowedFor(me, "attendance.approve"),
      );
      return c.json({ ok: true, message: "Marked as looked at." });
    },
  )

  // ---- the whole company: managers ----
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
    v(
      "json",
      z.object({
        workingDays: z.array(z.number().int().min(0).max(6)).max(7),
        evidence: z
          .object({ selfieIn: z.boolean(), selfieOut: z.boolean(), location: z.boolean() })
          .optional(),
      }),
    ),
    async (c) =>
      c.json({
        ...(await saveSettings(c.get("user"), c.req.valid("json").workingDays, c.req.valid("json").evidence)),
        message: "Saved.",
      }),
  );
