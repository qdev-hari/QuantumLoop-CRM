// Employee chat (app.py L2927-3059, SPEC 13.2). Any user can message any other user, not themselves.
import type { ChatMessageDto } from "@crm/shared/realtime";
import { and, asc, desc, sql as dsql, eq, gt, lt, lte, or } from "drizzle-orm";
import { db } from "../../db/client";
import { chatMessages, users } from "../../db/schema";
import type { CurrentUser } from "../../lib/context";
import { badRequest, conflict, notFound } from "../../lib/errors";
import { publish, pushCounts } from "../../lib/realtime";
import { afterCommit, transaction } from "../../lib/tx";

export const CHAT_PAGE_SIZE = 50;
export const CHAT_MAX_LENGTH = 4000;

type MessageRow = typeof chatMessages.$inferSelect;

export function toDto(row: MessageRow): ChatMessageDto {
  return {
    id: row.id,
    senderId: row.senderId,
    recipientId: row.recipientId,
    body: row.body,
    sentAt: row.sentAt.toISOString(),
    isRead: row.isRead,
    clientId: row.clientId,
  };
}

/** A new client id in Flask's uuid.hex form. */
export function newClientId() {
  return crypto.randomUUID().replace(/-/g, "");
}

/** Python's uuid.UUID(text).hex: accepts dashes, braces and a urn:uuid: prefix; null if invalid. */
export function normaliseClientId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const hex = value
    .replaceAll("urn:", "")
    .replaceAll("uuid:", "")
    .replace(/^[{}]+|[{}]+$/g, "")
    .replace(/-/g, "");
  return /^[0-9a-fA-F]{32}$/.test(hex) ? hex.toLowerCase() : null;
}

/** `chat_employee`: the other person in a conversation; yourself or nobody is a 404. */
export async function chatPeer(me: CurrentUser, peerId: number) {
  if (peerId === me.id) throw notFound("Employee not found.");
  const [peer] = await db
    .select({ id: users.id, name: users.name, role: users.role, email: users.email })
    .from(users)
    .where(eq(users.id, peerId));
  if (!peer) throw notFound("Employee not found.");
  return peer;
}

/** Every other user, last message (100 chars), its sender and my unread count from them. */
export async function chatContacts(userId: number) {
  const rows = await db.execute<{
    id: number;
    name: string;
    role: string;
    last_id: number | null;
    preview: string | null;
    sent_at: Date | string | null;
    last_sender: number | null;
    unread: number;
  }>(dsql`
    SELECT u.id, u.name, u.role, m.id AS last_id, substr(m.body, 1, 100) AS preview, m.sent_at,
      m.sender_id AS last_sender,
      (SELECT count(*)::int FROM ${chatMessages} c
        WHERE c.recipient_id = ${userId} AND c.sender_id = u.id AND c.is_read = false) AS unread
    FROM ${users} u
    LEFT JOIN LATERAL (
      SELECT c.id, c.body, c.sent_at, c.sender_id FROM ${chatMessages} c
      WHERE (c.sender_id = ${userId} AND c.recipient_id = u.id) OR (c.sender_id = u.id AND c.recipient_id = ${userId})
      ORDER BY c.id DESC LIMIT 1
    ) m ON true
    WHERE u.id <> ${userId}
    ORDER BY m.id DESC NULLS LAST, lower(u.name), u.id
  `);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    role: r.role,
    lastMessageId: r.last_id,
    preview: r.preview,
    sentAt: r.sent_at ? new Date(r.sent_at).toISOString() : null,
    lastSenderId: r.last_sender,
    unread: r.unread,
  }));
}

/** A page of a conversation (ascending), plus whether there are more beyond it. */
export async function chatHistory(
  userId: number,
  peerId: number,
  opts: { after?: number; before?: number } = {},
) {
  const pair = or(
    and(eq(chatMessages.senderId, userId), eq(chatMessages.recipientId, peerId)),
    and(eq(chatMessages.senderId, peerId), eq(chatMessages.recipientId, userId)),
  );
  const forward = opts.after !== undefined;
  const cursor = forward
    ? gt(chatMessages.id, opts.after!)
    : opts.before !== undefined
      ? lt(chatMessages.id, opts.before)
      : undefined;
  const rows = await db
    .select()
    .from(chatMessages)
    .where(cursor ? and(pair, cursor) : pair)
    .orderBy(forward ? asc(chatMessages.id) : desc(chatMessages.id))
    .limit(CHAT_PAGE_SIZE + 1);
  const batch = rows.slice(0, CHAT_PAGE_SIZE);
  if (!forward) batch.reverse();
  return { messages: batch.map(toDto), more: rows.length > CHAT_PAGE_SIZE };
}

export async function sendMessage(
  me: CurrentUser,
  peerId: number,
  input: { body?: unknown; clientId?: unknown },
) {
  await chatPeer(me, peerId);
  const body = typeof input.body === "string" ? input.body.trim() : "";
  if (!body || body.length > CHAT_MAX_LENGTH) throw badRequest("Enter a message of up to 4,000 characters.");
  const clientId = normaliseClientId(input.clientId);
  if (!clientId) throw badRequest("That message could not be sent. Reload the page and try again.");
  return transaction(async (tx) => {
    const [inserted] = await tx
      .insert(chatMessages)
      .values({ senderId: me.id, recipientId: peerId, body, clientId })
      .onConflictDoNothing({ target: [chatMessages.senderId, chatMessages.clientId] })
      .returning();
    const saved =
      inserted ??
      (
        await tx
          .select()
          .from(chatMessages)
          .where(and(eq(chatMessages.senderId, me.id), eq(chatMessages.clientId, clientId)))
      )[0]!;
    // A retry of the same message is fine; the same id reused for different text or a different
    // person is refused, with a fresh id for the next attempt.
    if (saved.recipientId !== peerId || saved.body !== body)
      throw conflict("That message id was already used. Send again to post this text.", {
        nextClientId: newClientId(),
      });
    const message = toDto(saved);
    if (inserted) {
      afterCommit(() => {
        const live = { type: "chat.message" as const, message, senderName: me.name };
        publish(peerId, live);
        publish(me.id, live); // the sender's other tabs
        pushCounts(peerId);
      });
    }
    return { message, nextClientId: newClientId(), duplicate: !inserted };
  });
}

/** Mark messages from the peer up to `through` as read; tells my other tabs and the peer. */
export async function markConversationRead(me: CurrentUser, peerId: number, through: number) {
  await chatPeer(me, peerId);
  return transaction(async (tx) => {
    const rows = await tx
      .update(chatMessages)
      .set({ isRead: true })
      .where(
        and(
          eq(chatMessages.recipientId, me.id),
          eq(chatMessages.senderId, peerId),
          lte(chatMessages.id, through),
          eq(chatMessages.isRead, false),
        ),
      )
      .returning({ id: chatMessages.id });
    if (rows.length) {
      afterCommit(() => {
        const live = { type: "chat.read" as const, readerId: me.id, peerId, through };
        publish(me.id, live);
        publish(peerId, live);
        pushCounts(me.id);
      });
    }
    return { ok: true as const, marked: rows.length };
  });
}
