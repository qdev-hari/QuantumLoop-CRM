import type { ChatAttachmentDto, ChatMessageDto } from "@crm/shared/realtime";
import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { api, call, upload } from "@/lib/api";

/** A conversation: with one person, or a group. */
export type ChatTarget = { kind: "user" | "group"; id: number };

const fetchContacts = () => call(api.chat.contacts.$get());

type Cursor = { before?: number; after?: number };
const cursorQuery = (cursor: Cursor) => ({
  ...(cursor.before !== undefined ? { before: String(cursor.before) } : {}),
  ...(cursor.after !== undefined ? { after: String(cursor.after) } : {}),
});

const fetchPeerMessages = (peerId: number, cursor: Cursor) =>
  call(api.chat[":peerId"].messages.$get({ param: { peerId: String(peerId) }, query: cursorQuery(cursor) }));
const fetchGroupMessages = (groupId: number, cursor: Cursor) =>
  call(
    api.chat.groups[":groupId"].messages.$get({
      param: { groupId: String(groupId) },
      query: cursorQuery(cursor),
    }),
  );
const fetchGroup = (groupId: number) =>
  call(api.chat.groups[":groupId"].$get({ param: { groupId: String(groupId) } }));

export type ContactList = Awaited<ReturnType<typeof fetchContacts>>;
export type Contact = ContactList["contacts"][number];
export type GroupSummary = ContactList["groups"][number];
export type Peer = Awaited<ReturnType<typeof fetchPeerMessages>>["peer"];
export type Group = Awaited<ReturnType<typeof fetchGroup>>["group"];
export type Message = ChatMessageDto;
export type Attachment = ChatAttachmentDto;

/** One page of either kind of conversation, in one shape. */
export type MessagesPage = {
  messages: Message[];
  more: boolean;
  peer: Peer | null;
  group: Group | null;
  /** Groups: the newest message I have read. */
  readThrough: number;
};

export async function fetchMessages(target: ChatTarget, cursor: Cursor = {}): Promise<MessagesPage> {
  if (target.kind === "group") {
    const page = await fetchGroupMessages(target.id, cursor);
    return { ...page, peer: null };
  }
  const page = await fetchPeerMessages(target.id, cursor);
  return { ...page, group: null, readThrough: 0 };
}

export const CONTACTS_KEY = ["chat", "contacts"] as const;
export const messagesKey = (target: ChatTarget) => ["chat", "messages", target.kind, target.id] as const;
export const groupKey = (groupId: number) => ["chat", "group", String(groupId)] as const;

export const contactsQuery = queryOptions({
  queryKey: CONTACTS_KEY,
  queryFn: fetchContacts,
  staleTime: 15_000,
});

/** A group's name and members; the server invalidates it (`chat:group:<id>`) when either changes. */
export const groupQuery = (groupId: number) =>
  queryOptions({
    queryKey: groupKey(groupId),
    queryFn: async () => (await fetchGroup(groupId)).group,
    staleTime: 60_000,
    retry: false,
  });

/**
 * A conversation as pages of 50, newest page first; older pages load as the user scrolls up.
 * Live messages are merged into the newest page, and a catch-up (`after`) runs on mount and when
 * the tab returns, so the cache is never refetched page by page (that would leave gaps).
 */
export const messagesQuery = (target: ChatTarget) =>
  infiniteQueryOptions({
    queryKey: messagesKey(target),
    queryFn: ({ pageParam }) => fetchMessages(target, pageParam === undefined ? {} : { before: pageParam }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => (last.more ? last.messages[0]?.id : undefined),
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 5 * 60_000,
  });

type Sent = { message: Message; nextClientId: string; duplicate: boolean };
const targetPath = (target: ChatTarget) =>
  target.kind === "group" ? `/chat/groups/${target.id}` : `/chat/${target.id}`;

/** Send text, or text with files (multipart). The client id makes a retry safe. */
export function postMessage(
  target: ChatTarget,
  input: { body: string; clientId: string; files: File[] },
): Promise<Sent> {
  if (input.files.length) {
    const form = new FormData();
    form.set("body", input.body);
    form.set("clientId", input.clientId);
    for (const file of input.files) form.append("files", file);
    return upload<Sent>(`${targetPath(target)}/files`, form);
  }
  const json = { body: input.body, clientId: input.clientId };
  return target.kind === "group"
    ? call(api.chat.groups[":groupId"].messages.$post({ param: { groupId: String(target.id) }, json }))
    : call(api.chat[":peerId"].messages.$post({ param: { peerId: String(target.id) }, json }));
}

export function postRead(target: ChatTarget, through: number) {
  return target.kind === "group"
    ? call(
        api.chat.groups[":groupId"].read.$post({ param: { groupId: String(target.id) }, json: { through } }),
      )
    : call(api.chat[":peerId"].read.$post({ param: { peerId: String(target.id) }, json: { through } }));
}

export const attachmentUrl = (id: number) => `/api/chat/attachments/${id}`;

// ---- a conversation's files (the chat info panel) ----

const fetchFiles = (target: ChatTarget) =>
  target.kind === "group"
    ? call(api.chat.groups[":groupId"].attachments.$get({ param: { groupId: String(target.id) } }))
    : call(api.chat[":peerId"].attachments.$get({ param: { peerId: String(target.id) } }));

export type ChatFile = Awaited<ReturnType<typeof fetchFiles>>["attachments"][number];

export const filesKey = (target: ChatTarget) => ["chat", "files", target.kind, target.id] as const;

/** Every file still in a conversation. Refetched each time the panel opens and when one changes. */
export const filesQuery = (target: ChatTarget) =>
  queryOptions({
    queryKey: filesKey(target),
    queryFn: async () => (await fetchFiles(target)).attachments,
    staleTime: 0,
  });

/** Delete a file from its conversation for everyone; returns the message it was in. */
export const deleteFile = (id: number) =>
  call(api.chat.attachments[":id"].$delete({ param: { id: String(id) } }));

/** "PDF", "PNG"… from the file's name; "File" when it has no extension. */
export function fileType(name: string) {
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1) : "";
  return /^[a-z0-9]{1,10}$/i.test(ext) ? ext.toUpperCase() : "File";
}

export type FileSort = "date" | "size" | "type";
/** The order each sort starts in: newest, largest, A to Z. */
export const FILE_SORT_START: Record<FileSort, "asc" | "desc"> = { date: "desc", size: "desc", type: "asc" };

type Sortable = Pick<ChatFile, "id" | "name" | "size" | "sentAt">;
export function sortFiles<T extends Sortable>(files: readonly T[], by: FileSort, dir: "asc" | "desc"): T[] {
  const sign = dir === "asc" ? 1 : -1;
  const byName = (a: T, b: T) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  // Ties always fall back to newest first, so the list never shuffles between renders.
  const newest = (a: T, b: T) => b.id - a.id;
  return [...files].sort((a, b) => {
    if (by === "size") return sign * (a.size - b.size) || newest(a, b);
    if (by === "type")
      return sign * fileType(a.name).localeCompare(fileType(b.name)) || byName(a, b) || newest(a, b);
    return sign * (Date.parse(a.sentAt) - Date.parse(b.sentAt) || a.id - b.id);
  });
}

export const ROLE_NAMES: Record<string, string> = {
  manager: "Customer Relations Manager",
  telecaller: "Telecaller",
  field_sales: "Field Sales Executive",
};

/** "6f1c…" — client ids compare in Flask's uuid.hex form. */
export const hexId = (clientId: string) => clientId.replace(/-/g, "").toLowerCase();

export const CHAT_MAX = 4000;
export const FILE_MAX_BYTES = 10 * 1024 * 1024;
export const FILES_PER_MESSAGE = 5;
export const UPLOAD_MAX_BYTES = 20 * 1024 * 1024;
export const GROUP_NAME_MAX = 80;

export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Why these files cannot be attached, or null when they can. */
export function fileProblem(files: File[]): string | null {
  if (files.length > FILES_PER_MESSAGE) return `A message can carry up to ${FILES_PER_MESSAGE} files.`;
  const big = files.find((f) => f.size > FILE_MAX_BYTES);
  if (big) return `${big.name}: files can be up to 10 MB.`;
  const empty = files.find((f) => f.size === 0);
  if (empty) return `${empty.name}: the file is empty.`;
  if (files.reduce((n, f) => n + f.size, 0) > UPLOAD_MAX_BYTES)
    return "Together these files are over 20 MB. Send them in two messages.";
  return null;
}
