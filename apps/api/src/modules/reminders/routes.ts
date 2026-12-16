import { z } from "zod";
import { registerJob } from "../../jobs";
import { router } from "../../lib/context";
import { idParam, v } from "../../lib/validate";
import {
  completeReminder,
  createReminder,
  deleteReminder,
  getReminder,
  monthView,
  pushDueReminders,
  reminderDay,
  reopenReminder,
  snoozeReminder,
  updateReminder,
} from "./service";

registerJob({ name: "reminders-due", everyMinutes: 1, module: "reminders", run: () => pushDueReminders() });

const text = z
  .string()
  .nullish()
  .transform((s) => s ?? "");

// The form is checked by buildReminder with Flask's messages; the schema only shapes the input.
const reminderBody = z.object({
  title: text,
  date: text,
  time: text,
  notes: text,
  repeat: text,
  unit: z
    .string()
    .nullish()
    .transform((s) => s || "week"),
  every: z
    .union([z.number(), z.string()])
    .nullish()
    .transform((x) => {
      const n = typeof x === "string" ? Number.parseInt(x, 10) : x;
      return typeof n === "number" && Number.isInteger(n) ? n : null;
    }),
  days: z
    .array(z.union([z.number(), z.string()]))
    .nullish()
    .transform((list) => (list ?? []).map(Number).filter((d) => Number.isInteger(d))),
  until: text,
});

export const remindersRoutes = router()
  // ?month=YYYY-MM or ?day=YYYY-MM-DD (the selected day; its month is shown).
  .get("/", v("query", z.object({ month: z.string().optional(), day: z.string().optional() })), async (c) => {
    const q = c.req.valid("query");
    const day = q.day
      ? reminderDay(q.day)
      : q.month && /^\d{4}-\d{2}$/.test(q.month)
        ? reminderDay(`${q.month}-01`)
        : reminderDay(null);
    c.header("Cache-Control", "no-store");
    return c.json(await monthView(c.get("user").id, day));
  })
  .get("/:id", v("param", idParam), async (c) => {
    return c.json({ reminder: await getReminder(c.get("user").id, c.req.valid("param").id) });
  })
  .post("/", v("json", reminderBody), async (c) => {
    const reminder = await createReminder(c.get("user").id, c.req.valid("json"));
    return c.json({ reminder, day: reminder.date });
  })
  .patch("/:id", v("param", idParam), v("json", reminderBody), async (c) => {
    const reminder = await updateReminder(c.get("user").id, c.req.valid("param").id, c.req.valid("json"));
    return c.json({ reminder, day: reminder.date });
  })
  .post("/:id/complete", v("param", idParam), async (c) => {
    return c.json(await completeReminder(c.get("user").id, c.req.valid("param").id));
  })
  .post("/:id/reopen", v("param", idParam), async (c) => {
    return c.json(await reopenReminder(c.get("user").id, c.req.valid("param").id));
  })
  .post(
    "/:id/snooze",
    v("param", idParam),
    v("json", z.object({ until: z.enum(["hour", "tomorrow"], "Choose how long to snooze.") })),
    async (c) => {
      return c.json(
        await snoozeReminder(c.get("user").id, c.req.valid("param").id, c.req.valid("json").until),
      );
    },
  )
  .delete("/:id", v("param", idParam), async (c) => {
    return c.json(await deleteReminder(c.get("user").id, c.req.valid("param").id));
  });
