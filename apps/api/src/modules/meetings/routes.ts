// Google Meet meetings (mounted at /api/meetings). Everyone signed in may start one; what they can
// read is decided in the service: only meetings they are in.
import { z } from "zod";
import { registerJob } from "../../jobs";
import { router } from "../../lib/context";
import { idParam, v } from "../../lib/validate";
import {
  cancelMeeting,
  createMeeting,
  getMeeting,
  joinLink,
  meetingsInMonth,
  meetingToday,
  seenMeeting,
  sendMeetingReminders,
  updateMeeting,
} from "./service";

registerJob({ name: "meeting-reminders", everyMinutes: 1, run: () => sendMeetingReminders() });

const text = z.string().nullish();
const people = z.array(z.coerce.number().int().positive()).max(200).nullish();
// The service checks the range and gives the message; this only reads a number out of a form.
const minutes = z
  .union([z.number(), z.string()])
  .nullish()
  .transform((x) => {
    if (x === null || x === undefined || x === "") return null;
    const n = typeof x === "string" ? Number(x) : x;
    return Number.isFinite(n) ? n : Number.NaN;
  });

const createBody = z.object({
  title: text,
  notes: text,
  people,
  now: z.boolean().optional(),
  date: text,
  time: text,
  duration: minutes,
  chat: z.object({ kind: z.enum(["user", "group"]), id: z.coerce.number().int().positive() }).nullish(),
});
const changeBody = z.object({ title: text, notes: text, people, date: text, time: text, duration: minutes });

export const meetingsRoutes = router()
  // ?month=YYYY-MM; the current month in India when left out.
  .get("/", v("query", z.object({ month: z.string().optional() })), async (c) => {
    const asked = c.req.valid("query").month;
    const month = asked && /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : meetingToday().slice(0, 7);
    c.header("Cache-Control", "no-store");
    return c.json(await meetingsInMonth(c.get("user").id, month));
  })
  .post("/", v("json", createBody), async (c) => {
    const meeting = await createMeeting(c.get("user"), c.req.valid("json"));
    return c.json({ meeting, day: meeting.date });
  })
  .get("/:id", v("param", idParam), async (c) => {
    const userId = c.get("user").id;
    const meeting = await getMeeting(userId, c.req.valid("param").id);
    await seenMeeting(userId, meeting.id);
    c.header("Cache-Control", "no-store");
    return c.json({ meeting });
  })
  // "Join" in a notification: a full-page visit that goes on to Google Meet.
  .get("/:id/join", v("param", idParam), async (c) => {
    c.header("Cache-Control", "no-store");
    return c.redirect(await joinLink(c.get("user").id, c.req.valid("param").id));
  })
  .patch("/:id", v("param", idParam), v("json", changeBody), async (c) => {
    const meeting = await updateMeeting(c.get("user"), c.req.valid("param").id, c.req.valid("json"));
    return c.json({ meeting, day: meeting.date });
  })
  .post("/:id/cancel", v("param", idParam), async (c) => {
    return c.json(await cancelMeeting(c.get("user"), c.req.valid("param").id));
  });
