import type { ChatMessageDto } from "@crm/shared/realtime";
import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { api, call } from "@/lib/api";

const fetchContacts = () => call(api.chat.contacts.$get());

export const fetchMessages = (peerId: number, cursor: { before?: number; after?: number } = {}) =>
  call(
    api.chat[":peerId"].messages.$get({
      param: { peerId: String(peerId) },
      query: {
        ...(cursor.before !== undefined ? { before: String(cursor.before) } : {}),
        ...(cursor.after !== undefined ? { after: String(cursor.after) } : {}),
      },
    }),
  );

export type Contact = Awaited<ReturnType<typeof fetchContacts>>["contacts"][number];
export type MessagesPage = Awaited<ReturnType<typeof fetchMessages>>;
export type Peer = MessagesPage["peer"];
export type Message = ChatMessageDto;

export const CONTACTS_KEY = ["chat", "contacts"] as const;
export const messagesKey = (peerId: number) => ["chat", "messages", peerId] as const;

export const contactsQuery = queryOptions({
  queryKey: CONTACTS_KEY,
  queryFn: fetchContacts,
  staleTime: 15_000,
});

/**
 * A conversation as pages of 50, newest page first; older pages load as the user scrolls up.
 * Live messages are merged into the newest page, and a catch-up (`after`) runs on mount and when
 * the tab returns, so the cache is never refetched page by page (that would leave gaps).
 */
export const messagesQuery = (peerId: number) =>
  infiniteQueryOptions({
    queryKey: messagesKey(peerId),
    queryFn: ({ pageParam }) => fetchMessages(peerId, pageParam === undefined ? {} : { before: pageParam }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => (last.more ? last.messages[0]?.id : undefined),
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 5 * 60_000,
  });

export const ROLE_NAMES: Record<string, string> = {
  manager: "Customer Relations Manager",
  telecaller: "Telecaller",
  field_sales: "Field Sales Executive",
};

/** "6f1c…" — client ids compare in Flask's uuid.hex form. */
export const hexId = (clientId: string) => clientId.replace(/-/g, "").toLowerCase();

export const CHAT_MAX = 4000;
