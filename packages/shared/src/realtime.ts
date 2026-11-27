// Messages the server pushes over /api/live. The client updates or invalidates its query cache
// for each one (PLAN 6).

export type LiveCounts = {
  chat: number;
  tasks: number;
  leads: number;
  all: number;
  remindersDue: number;
  remindersUrl: string | null;
};

export type LiveChatItem = { id: number; from: number; name: string; body: string };
export type LiveNoteItem = {
  id: number;
  task: number | null;
  lead: number | null;
  title: string;
  body: string | null;
};

export type ChatMessageDto = {
  id: number;
  senderId: number;
  recipientId: number;
  body: string;
  sentAt: string;
  isRead: boolean;
  clientId: string;
};

export type LiveMessage =
  | ({ type: "counts" } & LiveCounts & { chatCursor: number; noteCursor: number })
  | { type: "chat.message"; message: ChatMessageDto; senderName: string }
  | { type: "chat.read"; readerId: number; peerId: number; through: number }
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
