// Messages the server pushes over /api/live. The client updates or invalidates its query cache
// for each one (PLAN 6).

export type LiveCounts = {
  chat: number;
  tasks: number;
  leads: number;
  /** Unread renewal reminders. */
  renewals: number;
  /** Unread notices about recovery cases. */
  cases: number;
  all: number;
  remindersDue: number;
  remindersUrl: string | null;
  /** Managers: attendance items waiting for a decision. */
  attendance: number;
};

export type LiveChatItem = {
  id: number;
  from: number;
  name: string;
  body: string;
  /** Set for a message in a group conversation. */
  group: number | null;
  groupName: string | null;
};
export type LiveNoteItem = {
  id: number;
  kind?: string;
  task: number | null;
  lead: number | null;
  renewal?: number | null;
  case?: number | null;
  /** A meeting the person is in: "Join" opens its Google Meet link. */
  meeting?: number | null;
  title: string;
  body: string | null;
};

export type ChatAttachmentDto = {
  id: number;
  name: string;
  size: number;
  /** Shown inline in the conversation (a photo); anything else is a download. */
  image: boolean;
  /** Deleted from the conversation: the file is gone, only its name is left. */
  removed: boolean;
};

/** A direct message has `recipientId`; a group message has `groupId`. */
export type ChatMessageDto = {
  id: number;
  senderId: number;
  recipientId: number | null;
  groupId: number | null;
  body: string;
  attachments: ChatAttachmentDto[];
  sentAt: string;
  isRead: boolean;
  clientId: string;
};

export type LiveMessage =
  | ({ type: "counts" } & LiveCounts & { chatCursor: number; noteCursor: number })
  | { type: "chat.message"; message: ChatMessageDto; senderName: string; groupName?: string | null }
  // Direct: `peerId` is the other person. Group: `groupId` is set and only the reader is told.
  // A message changed after it was sent (an attachment was removed from it).
  | { type: "chat.update"; message: ChatMessageDto }
  | { type: "chat.read"; readerId: number; peerId: number; through: number; groupId?: number | null }
  | { type: "presence"; userId: number; online: boolean; lastSeenAt: string | null }
  | { type: "notification"; note: LiveNoteItem }
  | { type: "invalidate"; keys: string[] }
  | { type: "timer"; running: { id: number; taskId: number; title: string; startedAt: string } | null };

/** Fallback poll payload, GET /api/live/state */
export type LiveState = LiveCounts & {
  chats: LiveChatItem[];
  notes: LiveNoteItem[];
  chatCursor: number;
  noteCursor: number;
};
