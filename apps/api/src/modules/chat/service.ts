// Employee chat (app.py L2927-3059, SPEC 13.2). Any user can message any other user, not themselves.
// v2 additions: group conversations (chat_groups) and file attachments (chat_attachments).
import type { ChatAttachmentDto, ChatMessageDto } from "@crm/shared/realtime";
import { and, asc, desc, sql as dsql, eq, gt, inArray, isNull, lt, lte, or } from "drizzle-orm";
import { db } from "../../db/client";
import { chatAttachments, chatGroupMembers, chatGroups, chatMessages, users } from "../../db/schema";
import type { CurrentUser } from "../../lib/context";
import { badRequest, conflict, forbidden, notFound } from "../../lib/errors";
import { publish, publishMany, pushCounts } from "../../lib/realtime";
import { storage } from "../../lib/storage";
import { afterCommit, transaction } from "../../lib/tx";

export const CHAT_PAGE_SIZE = 50;
export const CHAT_MAX_LENGTH = 4000;
export const CHAT_FILE_MAX_BYTES = 10 * 1024 * 1024;
export const CHAT_FILES_PER_MESSAGE = 5;
// One request carries every file of a message and must fit the proxy's body limit (deploy/nginx-site.conf).
export const CHAT_UPLOAD_MAX_BYTES = 20 * 1024 * 1024;
export const CHAT_GROUP_NAME_MAX = 80;
export const CHAT_FILE_ROOT = "chat_files";

/** Who a message is for: one person, or a group the sender belongs to. */
export type ChatTarget = { kind: "user"; peerId: number } | { kind: "group"; groupId: number };

type MessageRow = typeof chatMessages.$inferSelect;
type AttachmentRow = typeof chatAttachments.$inferSelect;
type Reader = Pick<typeof db, "select">;

// ---------- attachments ----------

const IMAGE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

// Programs and scripts that run on a double-click are refused; everything else is a plain download.
const BLOCKED_TYPES = new Set([
  ".exe",
  ".msi",
  ".bat",
  ".cmd",
  ".com",
  ".scr",
  ".pif",
  ".cpl",
  ".vbs",
  ".vbe",
  ".js",
  ".jse",
  ".wsf",
  ".wsh",
  ".ps1",
  ".psm1",
  ".hta",
  ".jar",
  ".lnk",
  ".reg",
  ".dll",
  ".sh",
  ".apk",
  ".app",
  ".dmg",
]);

function extensionOf(name: string) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
}

export const attachmentKey = (stored: string) => `${CHAT_FILE_ROOT}/${stored}`;
export const attachmentImageType = (stored: string) => IMAGE_TYPES[extensionOf(stored)] ?? null;

function attachmentDto(row: AttachmentRow): ChatAttachmentDto {
  return {
    id: row.id,
    name: row.originalName,
    size: row.sizeBytes,
    image: attachmentImageType(row.storedName) !== null,
    removed: row.removedAt !== null,
  };
}

async function attachmentsFor(reader: Reader, messageIds: number[]) {
  const byMessage = new Map<number, ChatAttachmentDto[]>();
  if (!messageIds.length) return byMessage;
  const rows = await reader
    .select()
    .from(chatAttachments)
    .where(inArray(chatAttachments.messageId, messageIds))
    .orderBy(asc(chatAttachments.id));
  for (const row of rows) {
    const list = byMessage.get(row.messageId) ?? [];
    list.push(attachmentDto(row));
    byMessage.set(row.messageId, list);
  }
  return byMessage;
}

type CheckedFile = { name: string; stored: string; file: File };

/** Validate uploaded files: at most five, each up to 10 MB, no programs. Throws the first problem. */
export function checkFiles(uploads: unknown[]): CheckedFile[] {
  const files = uploads.filter((u): u is File => u instanceof File);
  if (files.length > CHAT_FILES_PER_MESSAGE)
    throw badRequest(`A message can carry up to ${CHAT_FILES_PER_MESSAGE} files.`);
  const maxMb = CHAT_FILE_MAX_BYTES / (1024 * 1024);
  return files.map((file) => {
    const raw = (file.name || "").replace(/\\/g, "/");
    const name =
      Array.from(raw.slice(raw.lastIndexOf("/") + 1).trim())
        .slice(0, 150)
        .join("") || "file";
    if (!file.size) throw badRequest(`${name}: the file is empty.`);
    if (file.size > CHAT_FILE_MAX_BYTES) throw badRequest(`${name}: files can be up to ${maxMb} MB.`);
    const ext = extensionOf(name);
    if (BLOCKED_TYPES.has(ext)) throw badRequest(`${name}: this file type cannot be sent.`);
    // The name on disk is random; only a plain extension is kept so photos can be recognised.
    const safeExt = /^\.[a-z0-9]{1,10}$/.test(ext) ? ext : "";
    return { name, stored: `${crypto.randomUUID().replace(/-/g, "")}${safeExt}`, file };
  });
}

async function removeStored(storedNames: readonly string[]) {
  for (const stored of storedNames) await storage.delete(attachmentKey(stored));
}

/** The attachment and its file, if this user may see the message it belongs to. */
export async function attachmentFor(me: CurrentUser, attachmentId: number) {
  const [row] = await db
    .select({
      storedName: chatAttachments.storedName,
      originalName: chatAttachments.originalName,
      senderId: chatMessages.senderId,
      recipientId: chatMessages.recipientId,
      groupId: chatMessages.groupId,
    })
    .from(chatAttachments)
    .innerJoin(chatMessages, eq(chatMessages.id, chatAttachments.messageId))
    .where(and(eq(chatAttachments.id, attachmentId), isNull(chatAttachments.removedAt)));
  if (!row) throw notFound("File not found.");
  const allowed =
    row.groupId !== null
      ? (await membership(db, row.groupId, me.id)) !== null
      : row.senderId === me.id || row.recipientId === me.id;
  if (!allowed || !storage.exists(attachmentKey(row.storedName))) throw notFound("File not found.");
  return row;
}

/** Messages of one conversation, as seen by `userId`. */
function conversationScope(userId: number, target: ChatTarget) {
  return target.kind === "group"
    ? eq(chatMessages.groupId, target.groupId)
    : or(
        and(eq(chatMessages.senderId, userId), eq(chatMessages.recipientId, target.peerId)),
        and(eq(chatMessages.senderId, target.peerId), eq(chatMessages.recipientId, userId)),
      );
}

/**
 * Every file still in a conversation, newest first. The caller has already checked that `me` is
 * in it. A file can be deleted by whoever sent it and, in a group, by the group's admins.
 */
export async function chatAttachmentList(me: CurrentUser, target: ChatTarget, isGroupAdmin = false) {
  const rows = await db
    .select({
      file: chatAttachments,
      messageId: chatMessages.id,
      senderId: chatMessages.senderId,
      senderName: users.name,
      sentAt: chatMessages.sentAt,
    })
    .from(chatAttachments)
    .innerJoin(chatMessages, eq(chatMessages.id, chatAttachments.messageId))
    .innerJoin(users, eq(users.id, chatMessages.senderId))
    .where(and(conversationScope(me.id, target), isNull(chatAttachments.removedAt)))
    .orderBy(desc(chatAttachments.id));
  return rows.map((r) => ({
    ...attachmentDto(r.file),
    messageId: r.messageId,
    senderId: r.senderId,
    senderName: r.senderName,
    sentAt: r.sentAt.toISOString(),
    canDelete: r.senderId === me.id || isGroupAdmin,
  }));
}

/**
 * Delete a file from its conversation, for everyone: the stored file goes and the message keeps a
 * "removed" marker in its place. Allowed for the sender and, in a group, its admins.
 */
export async function removeAttachment(me: CurrentUser, attachmentId: number) {
  const [row] = await db
    .select({ file: chatAttachments, message: chatMessages })
    .from(chatAttachments)
    .innerJoin(chatMessages, eq(chatMessages.id, chatAttachments.messageId))
    .where(eq(chatAttachments.id, attachmentId));
  const { file, message } = row ?? {};
  const mine = message?.groupId ? await membership(db, message.groupId, me.id) : null;
  const inside = message?.groupId
    ? mine !== null
    : message?.senderId === me.id || message?.recipientId === me.id;
  if (!file || !message || !inside || file.removedAt) throw notFound("File not found.");
  if (message.senderId !== me.id && !mine?.isAdmin)
    throw forbidden(
      message.groupId
        ? "Only the person who sent this file or a group admin can delete it."
        : "Only the person who sent this file can delete it.",
    );
  return transaction(async (tx) => {
    const changed = await tx
      .update(chatAttachments)
      .set({ removedAt: new Date(), removedBy: me.id })
      .where(and(eq(chatAttachments.id, attachmentId), isNull(chatAttachments.removedAt)))
      .returning({ id: chatAttachments.id });
    if (!changed.length) throw notFound("File not found.");
    const dto = toDto(message, (await attachmentsFor(tx, [message.id])).get(message.id));
    const audience = message.groupId
      ? await memberIds(tx, message.groupId)
      : [message.senderId, message.recipientId!];
    afterCommit(() => {
      void removeStored([file.storedName]);
      publishMany([...new Set([...audience, me.id])], { type: "chat.update", message: dto });
    });
    return { ok: true as const, message: dto };
  });
}

// ---------- people and groups ----------

export function toDto(row: MessageRow, attachments: ChatAttachmentDto[] = []): ChatMessageDto {
  return {
    id: row.id,
    senderId: row.senderId,
    recipientId: row.recipientId,
    groupId: row.groupId,
    body: row.body,
    attachments,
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

async function membership(reader: Reader, groupId: number, userId: number) {
  const [row] = await reader
    .select()
    .from(chatGroupMembers)
    .where(and(eq(chatGroupMembers.groupId, groupId), eq(chatGroupMembers.userId, userId)));
  return row ?? null;
}

async function memberIds(reader: Reader, groupId: number) {
  const rows = await reader
    .select({ userId: chatGroupMembers.userId })
    .from(chatGroupMembers)
    .where(eq(chatGroupMembers.groupId, groupId));
  return rows.map((r) => r.userId);
}

/** A group this user belongs to, with its members; anything else is a 404. */
export async function chatGroup(me: CurrentUser, groupId: number) {
  const [group] = await db.select().from(chatGroups).where(eq(chatGroups.id, groupId));
  const mine = group ? await membership(db, groupId, me.id) : null;
  if (!group || !mine) throw notFound("Group not found.");
  const members = await db
    .select({
      id: users.id,
      name: users.name,
      role: users.role,
      isAdmin: chatGroupMembers.isAdmin,
    })
    .from(chatGroupMembers)
    .innerJoin(users, eq(users.id, chatGroupMembers.userId))
    .where(eq(chatGroupMembers.groupId, groupId))
    .orderBy(desc(chatGroupMembers.isAdmin), dsql`lower(${users.name})`, users.id);
  return {
    id: group.id,
    name: group.name,
    createdAt: group.createdAt.toISOString(),
    canManage: mine.isAdmin,
    members,
  };
}

async function adminGroup(me: CurrentUser, groupId: number) {
  const group = await chatGroup(me, groupId);
  if (!group.canManage) throw forbidden("Only a group admin can do that.");
  return group;
}

function groupName(value: unknown) {
  const name = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!name || name.length > CHAT_GROUP_NAME_MAX)
    throw badRequest(`Enter a group name of up to ${CHAT_GROUP_NAME_MAX} characters.`, {
      name: "Enter a group name.",
    });
  return name;
}

async function existingUserIds(ids: number[]) {
  if (!ids.length) return [];
  const rows = await db.select({ id: users.id }).from(users).where(inArray(users.id, ids));
  return rows.map((r) => r.id);
}

/** Tell these people that their group list (and this group's details) changed. */
function groupChanged(groupId: number, userIds: Iterable<number>) {
  const ids = [...userIds];
  afterCommit(() => {
    publishMany(ids, { type: "invalidate", keys: ["chat:contacts", `chat:group:${groupId}`] });
    pushCounts(...ids);
  });
}

export async function createGroup(me: CurrentUser, input: { name?: unknown; memberIds: number[] }) {
  const name = groupName(input.name);
  const others = await existingUserIds([...new Set(input.memberIds)].filter((id) => id !== me.id));
  if (!others.length) throw badRequest("Add at least one other person to the group.");
  const id = await transaction(async (tx) => {
    const [group] = await tx.insert(chatGroups).values({ name, createdBy: me.id }).returning();
    await tx
      .insert(chatGroupMembers)
      .values([
        { groupId: group!.id, userId: me.id, isAdmin: true },
        ...others.map((userId) => ({ groupId: group!.id, userId })),
      ]);
    groupChanged(group!.id, [me.id, ...others]);
    return group!.id;
  });
  return chatGroup(me, id);
}

export async function renameGroup(me: CurrentUser, groupId: number, value: unknown) {
  await adminGroup(me, groupId);
  const name = groupName(value);
  await transaction(async (tx) => {
    await tx.update(chatGroups).set({ name }).where(eq(chatGroups.id, groupId));
    groupChanged(groupId, await memberIds(tx, groupId));
  });
  return chatGroup(me, groupId);
}

export async function addGroupMembers(me: CurrentUser, groupId: number, userIds: number[]) {
  const group = await adminGroup(me, groupId);
  const have = new Set(group.members.map((m) => m.id));
  const fresh = await existingUserIds([...new Set(userIds)].filter((id) => !have.has(id)));
  if (!fresh.length) throw badRequest("Choose at least one person who is not in the group yet.");
  await transaction(async (tx) => {
    // People who join later see the history but start with nothing unread.
    const [{ newest }] = (await tx
      .select({ newest: dsql<number>`coalesce(max(${chatMessages.id}), 0)::int` })
      .from(chatMessages)
      .where(eq(chatMessages.groupId, groupId))) as [{ newest: number }];
    await tx
      .insert(chatGroupMembers)
      .values(fresh.map((userId) => ({ groupId, userId, lastReadId: newest })))
      .onConflictDoNothing();
    groupChanged(groupId, await memberIds(tx, groupId));
  });
  return chatGroup(me, groupId);
}

/** Remove someone (admins), or leave (yourself). The group goes when its last member does. */
export async function removeGroupMember(me: CurrentUser, groupId: number, userId: number) {
  const group = await chatGroup(me, groupId);
  if (userId !== me.id && !group.canManage) throw forbidden("Only a group admin can do that.");
  const target = group.members.find((m) => m.id === userId);
  if (!target) throw notFound("That person is not in the group.");
  const remaining = group.members.filter((m) => m.id !== userId);
  if (!remaining.length) {
    await deleteGroupRows(groupId, [userId]);
    return { ok: true as const, deleted: true };
  }
  await transaction(async (tx) => {
    await tx
      .delete(chatGroupMembers)
      .where(and(eq(chatGroupMembers.groupId, groupId), eq(chatGroupMembers.userId, userId)));
    // A group always has an admin: when the last one goes, the longest-standing member takes over.
    if (!remaining.some((m) => m.isAdmin)) {
      const [next] = await tx
        .select({ userId: chatGroupMembers.userId })
        .from(chatGroupMembers)
        .where(eq(chatGroupMembers.groupId, groupId))
        .orderBy(asc(chatGroupMembers.joinedAt), asc(chatGroupMembers.userId))
        .limit(1);
      await tx
        .update(chatGroupMembers)
        .set({ isAdmin: true })
        .where(and(eq(chatGroupMembers.groupId, groupId), eq(chatGroupMembers.userId, next!.userId)));
    }
    groupChanged(groupId, [userId, ...remaining.map((m) => m.id)]);
  });
  return { ok: true as const, deleted: false };
}

/** Make a member an admin, or take that away (admins only). A group always keeps one admin. */
export async function setGroupAdmin(me: CurrentUser, groupId: number, userId: number, isAdmin: boolean) {
  const group = await adminGroup(me, groupId);
  const target = group.members.find((m) => m.id === userId);
  if (!target) throw notFound("That person is not in the group.");
  if (target.isAdmin !== isAdmin) {
    if (!isAdmin && !group.members.some((m) => m.isAdmin && m.id !== userId))
      throw badRequest("A group needs at least one admin. Make someone else an admin first.");
    await transaction(async (tx) => {
      await tx
        .update(chatGroupMembers)
        .set({ isAdmin })
        .where(and(eq(chatGroupMembers.groupId, groupId), eq(chatGroupMembers.userId, userId)));
      groupChanged(
        groupId,
        group.members.map((m) => m.id),
      );
    });
  }
  return chatGroup(me, groupId);
}

async function deleteGroupRows(groupId: number, notifyIds: number[]) {
  await transaction(async (tx) => {
    const files = await tx
      .select({ storedName: chatAttachments.storedName })
      .from(chatAttachments)
      .innerJoin(chatMessages, eq(chatMessages.id, chatAttachments.messageId))
      .where(eq(chatMessages.groupId, groupId));
    await tx.delete(chatGroups).where(eq(chatGroups.id, groupId));
    groupChanged(groupId, notifyIds);
    afterCommit(() => {
      void removeStored(files.map((f) => f.storedName));
    });
  });
}

export async function deleteGroup(me: CurrentUser, groupId: number) {
  const group = await adminGroup(me, groupId);
  await deleteGroupRows(
    groupId,
    group.members.map((m) => m.id),
  );
  return { ok: true as const };
}

// ---------- lists ----------

const PREVIEW = dsql`coalesce(nullif(substr(m.body, 1, 100), ''), 'Sent an attachment')`;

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
    SELECT u.id, u.name, u.role, m.id AS last_id,
      CASE WHEN m.id IS NULL THEN NULL ELSE ${PREVIEW} END AS preview, m.sent_at,
      m.sender_id AS last_sender,
      (SELECT count(*)::int FROM ${chatMessages} c
        WHERE c.recipient_id = ${userId} AND c.sender_id = u.id AND c.is_read = false) AS unread
    FROM ${users} u
    LEFT JOIN LATERAL (
      SELECT c.id, c.body, c.sent_at, c.sender_id FROM ${chatMessages} c
      WHERE (c.sender_id = ${userId} AND c.recipient_id = u.id) OR (c.sender_id = u.id AND c.recipient_id = ${userId})
      ORDER BY c.id DESC LIMIT 1
    ) m ON true
    WHERE u.id <> ${userId} AND (u.deactivated_at IS NULL OR m.id IS NOT NULL)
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

/** My groups, most recently active first, with the last message and my unread count. */
export async function chatGroupList(userId: number) {
  const rows = await db.execute<{
    id: number;
    name: string;
    created_at: Date | string;
    members: number;
    last_id: number | null;
    preview: string | null;
    sent_at: Date | string | null;
    last_sender: number | null;
    last_sender_name: string | null;
    unread: number;
  }>(dsql`
    SELECT g.id, g.name, g.created_at,
      (SELECT count(*)::int FROM ${chatGroupMembers} x WHERE x.group_id = g.id) AS members,
      m.id AS last_id, CASE WHEN m.id IS NULL THEN NULL ELSE ${PREVIEW} END AS preview, m.sent_at,
      m.sender_id AS last_sender, m.sender_name AS last_sender_name,
      (SELECT count(*)::int FROM ${chatMessages} c
        WHERE c.group_id = g.id AND c.id > gm.last_read_id AND c.sender_id <> ${userId}) AS unread
    FROM ${chatGroupMembers} gm
    JOIN ${chatGroups} g ON g.id = gm.group_id
    LEFT JOIN LATERAL (
      SELECT c.id, c.body, c.sent_at, c.sender_id, s.name AS sender_name FROM ${chatMessages} c
      JOIN ${users} s ON s.id = c.sender_id
      WHERE c.group_id = g.id ORDER BY c.id DESC LIMIT 1
    ) m ON true
    WHERE gm.user_id = ${userId}
    ORDER BY coalesce(m.sent_at, g.created_at) DESC, g.id DESC
  `);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    memberCount: r.members,
    createdAt: new Date(r.created_at).toISOString(),
    lastMessageId: r.last_id,
    preview: r.preview,
    sentAt: r.sent_at ? new Date(r.sent_at).toISOString() : null,
    lastSenderId: r.last_sender,
    lastSenderName: r.last_sender_name,
    unread: r.unread,
  }));
}

// ---------- history ----------

/** A page of a conversation (ascending), plus whether there are more beyond it. */
export async function chatHistory(
  userId: number,
  target: ChatTarget,
  opts: { after?: number; before?: number } = {},
) {
  const scope = conversationScope(userId, target);
  const forward = opts.after !== undefined;
  const cursor = forward
    ? gt(chatMessages.id, opts.after!)
    : opts.before !== undefined
      ? lt(chatMessages.id, opts.before)
      : undefined;
  const rows = await db
    .select()
    .from(chatMessages)
    .where(cursor ? and(scope, cursor) : scope)
    .orderBy(forward ? asc(chatMessages.id) : desc(chatMessages.id))
    .limit(CHAT_PAGE_SIZE + 1);
  const batch = rows.slice(0, CHAT_PAGE_SIZE);
  if (!forward) batch.reverse();
  const files = await attachmentsFor(
    db,
    batch.map((m) => m.id),
  );
  return { messages: batch.map((m) => toDto(m, files.get(m.id))), more: rows.length > CHAT_PAGE_SIZE };
}

// ---------- sending ----------

export async function sendMessage(
  me: CurrentUser,
  target: ChatTarget,
  input: { body?: unknown; clientId?: unknown; files?: unknown[] },
) {
  const group = target.kind === "group" ? await chatGroup(me, target.groupId) : null;
  if (target.kind === "user") await chatPeer(me, target.peerId);
  const files = checkFiles(input.files ?? []);
  const body = typeof input.body === "string" ? input.body.trim() : "";
  if ((!body && !files.length) || body.length > CHAT_MAX_LENGTH)
    throw badRequest("Enter a message of up to 4,000 characters.");
  const clientId = normaliseClientId(input.clientId);
  if (!clientId) throw badRequest("That message could not be sent. Reload the page and try again.");
  const recipientId = target.kind === "user" ? target.peerId : null;
  const groupId = target.kind === "group" ? target.groupId : null;

  const stored: string[] = [];
  let keepFiles = false;
  try {
    for (const f of files) {
      await storage.put(attachmentKey(f.stored), await f.file.arrayBuffer());
      stored.push(f.stored);
    }
    const result = await transaction(async (tx) => {
      const [inserted] = await tx
        .insert(chatMessages)
        .values({ senderId: me.id, recipientId, groupId, body, clientId })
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
      // conversation is refused, with a fresh id for the next attempt.
      if (saved.recipientId !== recipientId || saved.groupId !== groupId || saved.body !== body)
        throw conflict("That message id was already used. Send again to post this text.", {
          nextClientId: newClientId(),
        });
      if (inserted && files.length) {
        await tx.insert(chatAttachments).values(
          files.map((f) => ({
            messageId: inserted.id,
            originalName: f.name,
            storedName: f.stored,
            sizeBytes: f.file.size,
          })),
        );
      }
      const message = toDto(saved, (await attachmentsFor(tx, [saved.id])).get(saved.id));
      if (inserted) {
        const recipients = group
          ? group.members.map((m) => m.id).filter((id) => id !== me.id)
          : [recipientId!];
        afterCommit(() => {
          const live = {
            type: "chat.message" as const,
            message,
            senderName: me.name,
            groupName: group?.name ?? null,
          };
          publishMany(recipients, live);
          publish(me.id, live); // the sender's other tabs
          pushCounts(...recipients);
        });
      }
      return { message, nextClientId: newClientId(), duplicate: !inserted };
    });
    keepFiles = !result.duplicate;
    return result;
  } finally {
    // A refused message, or a retry of one already stored, leaves no files behind.
    if (!keepFiles) await removeStored(stored);
  }
}

// ---------- reading ----------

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

/** Move my read marker in a group forward to `through`; tells my other tabs. */
export async function markGroupRead(me: CurrentUser, groupId: number, through: number) {
  await chatGroup(me, groupId);
  return transaction(async (tx) => {
    const [{ newest }] = (await tx
      .select({ newest: dsql<number>`coalesce(max(${chatMessages.id}), 0)::int` })
      .from(chatMessages)
      .where(and(eq(chatMessages.groupId, groupId), lte(chatMessages.id, through)))) as [{ newest: number }];
    const rows = await tx
      .update(chatGroupMembers)
      .set({ lastReadId: newest })
      .where(
        and(
          eq(chatGroupMembers.groupId, groupId),
          eq(chatGroupMembers.userId, me.id),
          lt(chatGroupMembers.lastReadId, newest),
        ),
      )
      .returning({ userId: chatGroupMembers.userId });
    if (rows.length) {
      afterCommit(() => {
        publish(me.id, { type: "chat.read", readerId: me.id, peerId: me.id, through: newest, groupId });
        pushCounts(me.id);
      });
    }
    return { ok: true as const, marked: rows.length, through: newest };
  });
}

/** My read marker in a group, so the screen knows which messages are new. */
export async function groupReadMarker(userId: number, groupId: number) {
  return (await membership(db, groupId, userId))?.lastReadId ?? 0;
}
