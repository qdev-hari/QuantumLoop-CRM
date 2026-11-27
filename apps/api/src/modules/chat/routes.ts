import { z } from "zod";
import { router } from "../../lib/context";
import { v } from "../../lib/validate";
import { chatContacts, chatHistory, chatPeer, markConversationRead, sendMessage } from "./service";

const peerParam = z.object({ peerId: z.coerce.number().int().positive() });
const cursor = z
  .string()
  .optional()
  .transform((s, ctx) => {
    if (s === undefined || s === "") return undefined;
    const n = Number(s);
    if (!Number.isInteger(n) || n < 0) {
      ctx.addIssue({ code: "custom", message: "Invalid message id." });
      return z.NEVER;
    }
    return n;
  });

export const chatRoutes = router()
  .get("/contacts", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ contacts: await chatContacts(c.get("user").id) });
  })
  // ?before=<id> for older pages, ?after=<id> for newer ones; neither = the latest page.
  .get(
    "/:peerId/messages",
    v("param", peerParam),
    v("query", z.object({ before: cursor, after: cursor })),
    async (c) => {
      const me = c.get("user");
      const peer = await chatPeer(me, c.req.valid("param").peerId);
      const q = c.req.valid("query");
      const page = await chatHistory(
        me.id,
        peer.id,
        q.before !== undefined ? { before: q.before } : q.after !== undefined ? { after: q.after } : {},
      );
      c.header("Cache-Control", "no-store");
      return c.json({ peer, ...page });
    },
  )
  .post(
    "/:peerId/messages",
    v("param", peerParam),
    v("json", z.object({ body: z.unknown().optional(), clientId: z.unknown().optional() })),
    async (c) => {
      const body = c.req.valid("json");
      return c.json(await sendMessage(c.get("user"), c.req.valid("param").peerId, body));
    },
  )
  .post(
    "/:peerId/read",
    v("param", peerParam),
    v(
      "json",
      z.object({
        through: z.coerce.number("Invalid message id.").int("Invalid message id."),
      }),
    ),
    async (c) => {
      return c.json(
        await markConversationRead(c.get("user"), c.req.valid("param").peerId, c.req.valid("json").through),
      );
    },
  );
