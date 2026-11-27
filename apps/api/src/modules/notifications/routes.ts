import { z } from "zod";
import { router } from "../../lib/context";
import { v } from "../../lib/validate";
import { checkDueTasks, liveState, markAllRead, recentNotifications } from "./service";

export const liveRoutes = router()
  // Fallback when the WebSocket is unavailable: counts plus anything new since the cursors.
  .get(
    "/state",
    v(
      "query",
      z.object({
        chat_after: z.coerce.number().int().default(-1),
        note_after: z.coerce.number().int().default(-1),
      }),
    ),
    async (c) => {
      const user = c.get("user");
      await checkDueTasks(user.id);
      const q = c.req.valid("query");
      c.header("Cache-Control", "no-store");
      return c.json(await liveState(user.id, q.chat_after, q.note_after));
    },
  )
  .get("/notifications", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ notifications: await recentNotifications(c.get("user").id) });
  })
  .post("/notifications/read-all", async (c) => {
    await markAllRead(c.get("user").id);
    return c.json({ ok: true });
  });
