import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { router } from "../../lib/context";
import { AppError } from "../../lib/errors";
import { attachment } from "../../lib/pdf";
import { storage } from "../../lib/storage";
import { idParam, v } from "../../lib/validate";
import {
  addGroupMembers,
  attachmentFor,
  attachmentImageType,
  attachmentKey,
  CHAT_UPLOAD_MAX_BYTES,
  chatAttachmentList,
  chatContacts,
  chatGroup,
  chatGroupList,
  chatHistory,
  chatPeer,
  createGroup,
  deleteGroup,
  groupReadMarker,
  markConversationRead,
  markGroupRead,
  removeAttachment,
  removeGroupMember,
  renameGroup,
  sendMessage,
  setGroupAdmin,
} from "./service";

const peerParam = z.object({ peerId: z.coerce.number().int().positive() });
const groupParam = z.object({ groupId: z.coerce.number().int().positive() });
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
const pageQuery = z.object({ before: cursor, after: cursor });
const page = (q: { before?: number; after?: number }) =>
  q.before !== undefined ? { before: q.before } : q.after !== undefined ? { after: q.after } : {};
const messageBody = z.object({ body: z.unknown().optional(), clientId: z.unknown().optional() });
const readBody = z.object({ through: z.coerce.number("Invalid message id.").int("Invalid message id.") });
const userIds = z.array(z.coerce.number().int().positive()).max(500);

// A message with files arrives as multipart: body, clientId and up to five "files".
const uploadLimit = bodyLimit({
  maxSize: CHAT_UPLOAD_MAX_BYTES + 64 * 1024,
  onError: () => {
    throw new AppError(413, "That upload is too large. Send fewer or smaller files (10 MB each).");
  },
});
async function uploadInput(req: { formData(): Promise<FormData> }) {
  const form = await req.formData();
  return { body: form.get("body"), clientId: form.get("clientId"), files: form.getAll("files") };
}

export const chatRoutes = router()
  .get("/contacts", async (c) => {
    const me = c.get("user");
    c.header("Cache-Control", "no-store");
    return c.json({ contacts: await chatContacts(me.id), groups: await chatGroupList(me.id) });
  })

  // ---- files ----
  .get("/attachments/:id", v("param", idParam), async (c) => {
    const file = await attachmentFor(c.get("user"), c.req.valid("param").id);
    const image = attachmentImageType(file.storedName);
    // Only photos open in the browser; every other type is a download, never rendered as a page.
    return new Response(storage.file(attachmentKey(file.storedName)), {
      headers: {
        "Content-Type": image ?? "application/octet-stream",
        "Content-Disposition": attachment(file.originalName, image !== null),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, max-age=3600",
      },
    });
  })

  // Deletes the file for everyone in the conversation: its sender, or a group admin.
  .delete("/attachments/:id", v("param", idParam), async (c) => {
    return c.json(await removeAttachment(c.get("user"), c.req.valid("param").id));
  })

  // ---- groups ----
  .post("/groups", v("json", z.object({ name: z.unknown().optional(), memberIds: userIds })), async (c) => {
    return c.json({ group: await createGroup(c.get("user"), c.req.valid("json")) });
  })
  .get("/groups/:groupId", v("param", groupParam), async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ group: await chatGroup(c.get("user"), c.req.valid("param").groupId) });
  })
  .patch(
    "/groups/:groupId",
    v("param", groupParam),
    v("json", z.object({ name: z.unknown().optional() })),
    async (c) => {
      return c.json({
        group: await renameGroup(c.get("user"), c.req.valid("param").groupId, c.req.valid("json").name),
      });
    },
  )
  .delete("/groups/:groupId", v("param", groupParam), async (c) => {
    return c.json(await deleteGroup(c.get("user"), c.req.valid("param").groupId));
  })
  .post("/groups/:groupId/members", v("param", groupParam), v("json", z.object({ userIds })), async (c) => {
    return c.json({
      group: await addGroupMembers(c.get("user"), c.req.valid("param").groupId, c.req.valid("json").userIds),
    });
  })
  // Removing yourself leaves the group.
  .delete(
    "/groups/:groupId/members/:userId",
    v("param", groupParam.extend({ userId: z.coerce.number().int().positive() })),
    async (c) => {
      const { groupId, userId } = c.req.valid("param");
      return c.json(await removeGroupMember(c.get("user"), groupId, userId));
    },
  )
  .patch(
    "/groups/:groupId/members/:userId",
    v("param", groupParam.extend({ userId: z.coerce.number().int().positive() })),
    v("json", z.object({ isAdmin: z.boolean() })),
    async (c) => {
      const { groupId, userId } = c.req.valid("param");
      return c.json({
        group: await setGroupAdmin(c.get("user"), groupId, userId, c.req.valid("json").isAdmin),
      });
    },
  )
  .get("/groups/:groupId/attachments", v("param", groupParam), async (c) => {
    const me = c.get("user");
    const group = await chatGroup(me, c.req.valid("param").groupId);
    c.header("Cache-Control", "no-store");
    return c.json({
      attachments: await chatAttachmentList(me, { kind: "group", groupId: group.id }, group.canManage),
    });
  })
  .get("/groups/:groupId/messages", v("param", groupParam), v("query", pageQuery), async (c) => {
    const me = c.get("user");
    const group = await chatGroup(me, c.req.valid("param").groupId);
    const history = await chatHistory(
      me.id,
      { kind: "group", groupId: group.id },
      page(c.req.valid("query")),
    );
    c.header("Cache-Control", "no-store");
    return c.json({ group, readThrough: await groupReadMarker(me.id, group.id), ...history });
  })
  .post("/groups/:groupId/messages", v("param", groupParam), v("json", messageBody), async (c) => {
    const target = { kind: "group" as const, groupId: c.req.valid("param").groupId };
    return c.json(await sendMessage(c.get("user"), target, c.req.valid("json")));
  })
  .post("/groups/:groupId/files", uploadLimit, v("param", groupParam), async (c) => {
    const target = { kind: "group" as const, groupId: c.req.valid("param").groupId };
    return c.json(await sendMessage(c.get("user"), target, await uploadInput(c.req)));
  })
  .post("/groups/:groupId/read", v("param", groupParam), v("json", readBody), async (c) => {
    return c.json(
      await markGroupRead(c.get("user"), c.req.valid("param").groupId, c.req.valid("json").through),
    );
  })

  // ---- direct conversations ----
  // ?before=<id> for older pages, ?after=<id> for newer ones; neither = the latest page.
  .get("/:peerId/messages", v("param", peerParam), v("query", pageQuery), async (c) => {
    const me = c.get("user");
    const peer = await chatPeer(me, c.req.valid("param").peerId);
    const history = await chatHistory(me.id, { kind: "user", peerId: peer.id }, page(c.req.valid("query")));
    c.header("Cache-Control", "no-store");
    return c.json({ peer, ...history });
  })
  .get("/:peerId/attachments", v("param", peerParam), async (c) => {
    const me = c.get("user");
    const peer = await chatPeer(me, c.req.valid("param").peerId);
    c.header("Cache-Control", "no-store");
    return c.json({ attachments: await chatAttachmentList(me, { kind: "user", peerId: peer.id }) });
  })
  .post("/:peerId/messages", v("param", peerParam), v("json", messageBody), async (c) => {
    const target = { kind: "user" as const, peerId: c.req.valid("param").peerId };
    return c.json(await sendMessage(c.get("user"), target, c.req.valid("json")));
  })
  .post("/:peerId/files", uploadLimit, v("param", peerParam), async (c) => {
    const target = { kind: "user" as const, peerId: c.req.valid("param").peerId };
    return c.json(await sendMessage(c.get("user"), target, await uploadInput(c.req)));
  })
  .post("/:peerId/read", v("param", peerParam), v("json", readBody), async (c) => {
    return c.json(
      await markConversationRead(c.get("user"), c.req.valid("param").peerId, c.req.valid("json").through),
    );
  });
