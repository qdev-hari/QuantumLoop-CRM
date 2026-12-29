import { addDays, todayIst } from "@crm/shared/time";
import { type InfiniteData, useQuery, useQueryClient, useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  AlertCircle,
  ArrowDown,
  Ban,
  ChevronLeft,
  Download,
  FileText,
  Info,
  Loader2,
  Paperclip,
  RotateCw,
  SendHorizontal,
  Video,
  X,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { AnimatePresence, motion, quick, spring, useReducedMotion } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Avatar, Panel } from "@/components/ui/display";
import { Tip } from "@/components/ui/menu";
import { MeetingDialog } from "@/features/meetings/meeting-dialog";
import { ApiError, errorMessage } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { presenceLabel, usePerson } from "@/lib/people";
import { COUNTS_KEY, type Counts, onLive } from "@/lib/realtime";
import { cn, formatDateTime, formatDay, formatTime } from "@/lib/utils";
import { ChatInfoDialog } from "./chat-info";
import type { ChatView } from "./chat-layout";
import { GroupAvatar } from "./group-dialogs";
import {
  type Attachment,
  attachmentUrl,
  CHAT_MAX,
  type ChatTarget,
  CONTACTS_KEY,
  type ContactList,
  contactsQuery,
  FILES_PER_MESSAGE,
  fetchMessages,
  fileProblem,
  fileSize,
  filesKey,
  groupQuery,
  hexId,
  type Message,
  type MessagesPage,
  messagesKey,
  messagesQuery,
  postMessage,
  postRead,
  ROLE_NAMES,
} from "./queries";

type Pages = InfiniteData<MessagesPage, number | undefined>;

/** Up to five names, then how many more. */
const namesOf = (names: string[]) =>
  names.length > 5 ? [...names.slice(0, 5), `${names.length - 5} more`] : names;

const WEB_ADDRESS = /(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]])/g;
/** A message's text with the web addresses in it as links, such as a meeting's Join link. */
function Linked({ text, mine }: { text: string; mine: boolean }) {
  const parts = text.split(WEB_ADDRESS);
  if (parts.length === 1) return text;
  return parts.map((part, i) =>
    i % 2 ? (
      <a
        key={i}
        href={part}
        target="_blank"
        rel="noreferrer noopener"
        className={cn("break-all font-semibold underline underline-offset-2", !mine && "text-link")}
      >
        {part}
      </a>
    ) : (
      part
    ),
  );
}

type Outgoing = {
  clientId: string;
  body: string;
  files: File[];
  status: "sending" | "failed";
  error?: string;
  at: string;
  retried?: boolean;
};

type Shown = {
  key: string;
  id: number | null;
  senderId: number;
  body: string;
  attachments: Attachment[];
  sentAt: string;
  mine: boolean;
  isRead: boolean;
  outgoing?: Outgoing;
};

const NEAR_BOTTOM = 48;
const GROUP_GAP_MS = 10 * 60_000;

function nearBottom(el: HTMLElement | null) {
  return !!el && el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM;
}

function dayLabel(day: string) {
  const today = todayIst();
  if (day === today) return "Today";
  if (day === addDays(today, -1)) return "Yesterday";
  return formatDay(day, day.slice(0, 4) === today.slice(0, 4) ? { year: undefined } : {});
}

export function Conversation({ target, view }: { target: ChatTarget; view?: ChatView }) {
  const me = useMe();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const reduce = useReducedMotion();
  const isGroup = target.kind === "group";
  const targetId = target.id;
  const key = messagesKey(target);
  const query = useSuspenseInfiniteQuery(messagesQuery(target));
  const newestPage = query.data.pages[0]!;
  const peer = newestPage.peer;
  const [outbox, setOutbox] = useState<Outgoing[]>([]);
  const [infoOpen, setInfoOpen] = useState(false);
  const [meetingOpen, setMeetingOpen] = useState(false);

  // ---- who is here ----
  // The group's name and members stay current: the server invalidates this when either changes.
  const groupInfo = useQuery({
    ...groupQuery(targetId),
    enabled: isGroup,
    initialData: newestPage.group ?? undefined,
  });
  const group = isGroup ? (groupInfo.data ?? newestPage.group) : null;
  const title = group?.name ?? peer?.name ?? "";
  const peerStatus = presenceLabel(usePerson(peer?.id));
  const people = useQuery(contactsQuery).data?.contacts;
  const nameOf = (userId: number) =>
    userId === me.id
      ? me.name
      : (group?.members.find((m) => m.id === userId)?.name ??
        people?.find((c) => c.id === userId)?.name ??
        peer?.name ??
        "Former employee");

  // Removed from the group (or it was deleted) while it is open: back to the list.
  const lost = isGroup && groupInfo.isError;
  useEffect(() => {
    if (!lost) return;
    toast("You are no longer in this group.");
    qc.removeQueries({ queryKey: key });
    navigate({ to: "/chat", replace: true });
  }, [lost]);

  // Groups have one read marker per member instead of a flag on each message.
  const [readThrough, setReadThrough] = useState(newestPage.readThrough);
  const readThroughRef = useRef(readThrough);
  readThroughRef.current = readThrough;
  useEffect(() => {
    setReadThrough((old) => Math.max(old, newestPage.readThrough));
  }, [newestPage.readThrough]);
  /** A message from someone else that I have not read yet. */
  const isUnread = (m: Message) =>
    isGroup ? m.senderId !== me.id && m.id > readThroughRef.current : m.senderId === targetId && !m.isRead;

  // ---- cache helpers ----
  const append = useCallback(
    (messages: Message[]) => {
      if (!messages.length) return;
      qc.setQueryData<Pages>(key, (old) => {
        if (!old?.pages.length) return old;
        const seen = new Set(old.pages.flatMap((p) => p.messages.map((m) => m.id)));
        const fresh = messages.filter((m) => !seen.has(m.id));
        if (!fresh.length) return old;
        const [first, ...rest] = old.pages;
        return {
          ...old,
          pages: [
            { ...first!, messages: [...first!.messages, ...fresh].sort((a, b) => a.id - b.id) },
            ...rest,
          ],
        };
      });
    },
    [qc, target.kind, targetId],
  );
  const update = useCallback(
    (fn: (m: Message) => Message) => {
      qc.setQueryData<Pages>(key, (old) =>
        old ? { ...old, pages: old.pages.map((p) => ({ ...p, messages: p.messages.map(fn) })) } : old,
      );
    },
    [qc, target.kind, targetId],
  );

  const confirmed = useMemo(() => {
    const all = [...query.data.pages].reverse().flatMap((p) => p.messages);
    const seen = new Set<number>();
    return all.filter((m) => {
      if (seen.has(m.id)) return false;
      seen.add(m.id);
      return true;
    });
  }, [query.data]);
  const latest = useRef(confirmed);
  latest.current = confirmed;
  const newestId = confirmed.at(-1)?.id ?? 0;
  const oldestId = confirmed[0]?.id ?? 0;

  // ---- catching up after time away ----
  const catching = useRef(false);
  const catchUp = useCallback(async () => {
    if (catching.current) return;
    catching.current = true;
    try {
      for (let i = 0; i < 20; i += 1) {
        const page = await fetchMessages(target, { after: latest.current.at(-1)?.id ?? 0 });
        append(page.messages);
        latest.current = [...latest.current, ...page.messages];
        if (!page.more || !page.messages.length) break;
      }
    } catch {
      // offline: the next visibility change or reconnect tries again
    } finally {
      catching.current = false;
    }
  }, [target.kind, targetId, append]);

  useEffect(() => {
    // Cached from an earlier visit: keep only the newest page and refresh it, so receipts and
    // anything missed are current without leaving gaps between pages.
    const state = qc.getQueryState(key);
    if (state && Date.now() - state.dataUpdatedAt > 5000) {
      qc.setQueryData<Pages>(key, (old) =>
        old && old.pages.length > 1
          ? { pages: old.pages.slice(0, 1), pageParams: old.pageParams.slice(0, 1) }
          : old,
      );
      query.refetch();
    }
  }, [target.kind, targetId]);

  // ---- reading ----
  const scrollRef = useRef<HTMLDivElement>(null);
  const acknowledged = useRef(0);
  const markRead = () => {
    const list = latest.current;
    const through = list.at(-1)?.id ?? 0;
    const unread = list.filter((m) => isUnread(m) && m.id <= through).length;
    if (!unread || through <= acknowledged.current) return;
    // Read only while this window is in front, focused and scrolled to the newest message.
    if (document.visibilityState !== "visible" || !document.hasFocus() || !nearBottom(scrollRef.current))
      return;
    acknowledged.current = through;
    if (isGroup) setReadThrough(through);
    else update((m) => (m.senderId === targetId && m.id <= through ? { ...m, isRead: true } : m));
    const less = <T extends { id: number; unread: number }>(rows: T[]) =>
      rows.map((c) => (c.id === targetId ? { ...c, unread: Math.max(0, c.unread - unread) } : c));
    qc.setQueryData<ContactList>(CONTACTS_KEY, (old) =>
      old ? (isGroup ? { ...old, groups: less(old.groups) } : { ...old, contacts: less(old.contacts) }) : old,
    );
    qc.setQueryData<Counts | null>(COUNTS_KEY, (old) =>
      old ? { ...old, chat: Math.max(0, old.chat - unread), all: Math.max(0, old.all - unread) } : old,
    );
    postRead(target, through).catch(() => {
      acknowledged.current = 0; // try again on the next scroll or focus
    });
  };
  const markReadRef = useRef(markRead);
  markReadRef.current = markRead;
  const catchUpRef = useRef(catchUp);
  catchUpRef.current = catchUp;

  // ---- live updates ----
  useEffect(() => {
    const off = onLive((msg) => {
      const here = (m: Message) =>
        isGroup
          ? m.groupId === targetId
          : !m.groupId &&
            ((m.senderId === targetId && m.recipientId === me.id) ||
              (m.senderId === me.id && m.recipientId === targetId));
      if (msg.type === "chat.message") {
        const m = msg.message;
        if (!here(m)) return;
        // The polling fallback sends a shortened body without a client id: fetch the real one.
        if (!m.clientId) catchUpRef.current();
        else append([m]);
        if (!m.clientId || m.attachments.length) qc.invalidateQueries({ queryKey: filesKey(target) });
      } else if (msg.type === "chat.update") {
        // A file was deleted from one of this conversation's messages.
        if (!here(msg.message)) return;
        update((m) => (m.id === msg.message.id ? { ...msg.message, isRead: m.isRead } : m));
        qc.invalidateQueries({ queryKey: filesKey(target) });
      } else if (msg.type === "chat.read") {
        if (msg.groupId) {
          // My own read marker, moved in another tab.
          if (isGroup && msg.groupId === targetId && msg.readerId === me.id) {
            acknowledged.current = Math.max(acknowledged.current, msg.through);
            setReadThrough((old) => Math.max(old, msg.through));
          }
        } else if (isGroup) return;
        else if (msg.readerId === targetId && msg.peerId === me.id)
          update((m) =>
            m.senderId === me.id && m.id <= msg.through && !m.isRead ? { ...m, isRead: true } : m,
          );
        else if (msg.readerId === me.id && msg.peerId === targetId) {
          acknowledged.current = Math.max(acknowledged.current, msg.through);
          update((m) =>
            m.senderId === targetId && m.id <= msg.through && !m.isRead ? { ...m, isRead: true } : m,
          );
        }
      }
    });
    return () => {
      off();
    };
  }, [target.kind, targetId, me.id, append, update]);

  useEffect(() => {
    const onFocus = () => markReadRef.current();
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      catchUpRef.current();
      markReadRef.current();
    };
    const onOnline = () => catchUpRef.current();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  // ---- sending (optimistic, retry reuses the client id) ----
  const deliver = async (item: Outgoing) => {
    setOutbox((list) =>
      list.map((o) => (o.clientId === item.clientId ? { ...o, status: "sending", error: undefined } : o)),
    );
    try {
      const r = await postMessage(target, item);
      append([r.message]);
      setOutbox((list) => list.filter((o) => o.clientId !== item.clientId));
      qc.invalidateQueries({ queryKey: CONTACTS_KEY });
      if (item.files.length) qc.invalidateQueries({ queryKey: filesKey(target) });
    } catch (err) {
      // 409: that id was taken by different text, so this message was not stored: send it under
      // the fresh id the server gave, once.
      const next =
        err instanceof ApiError && err.status === 409
          ? (err.extra.nextClientId as string | undefined)
          : undefined;
      if (next && !item.retried) {
        const moved = { ...item, clientId: next, retried: true };
        setOutbox((list) => list.map((o) => (o.clientId === item.clientId ? moved : o)));
        return deliver(moved);
      }
      const error =
        err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 409
          ? errorMessage(err)
          : undefined;
      setOutbox((list) =>
        list.map((o) => (o.clientId === item.clientId ? { ...o, status: "failed", error } : o)),
      );
    }
  };
  const forceBottom = useRef(false);
  const send = (body: string, files: File[]) => {
    const item: Outgoing = {
      clientId: crypto.randomUUID(),
      body,
      files,
      status: "sending",
      at: new Date().toISOString(),
    };
    forceBottom.current = true;
    setOutbox((list) => [...list, item]);
    deliver(item);
  };

  // ---- what is shown ----
  const confirmedIds = useMemo(() => new Set(confirmed.map((m) => hexId(m.clientId))), [confirmed]);
  const pending = outbox.filter((o) => !confirmedIds.has(hexId(o.clientId)));
  const shown: Shown[] = [
    ...confirmed.map((m) => ({
      key: `m${m.id}`,
      id: m.id,
      senderId: m.senderId,
      body: m.body,
      attachments: m.attachments ?? [],
      sentAt: m.sentAt,
      mine: m.senderId === me.id,
      isRead: m.isRead,
    })),
    ...pending.map((o) => ({
      key: `o${o.clientId}`,
      id: null,
      senderId: me.id,
      body: o.body,
      attachments: [],
      sentAt: o.at,
      mine: true,
      isRead: false,
      outgoing: o,
    })),
  ];
  const lastMineConfirmed = [...confirmed].reverse().find((m) => m.senderId === me.id);
  const lastIsMine = shown.at(-1)?.mine && !shown.at(-1)?.outgoing;

  // Messages already on screen at first render do not animate in.
  const baseline = useRef<number | null>(null);
  if (baseline.current === null) baseline.current = newestId;

  // ---- scrolling ----
  const stick = useRef(true);
  const anchor = useRef<{ height: number; top: number } | null>(null);
  const started = useRef(false);
  const [showJump, setShowJump] = useState(false);

  const loadOlder = () => {
    const el = scrollRef.current;
    if (!el || !query.hasNextPage || query.isFetchingNextPage) return;
    anchor.current = { height: el.scrollHeight, top: el.scrollTop };
    query.fetchNextPage();
  };

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (anchor.current) {
      // Older messages were added above: keep the same message under the reader's eye.
      el.scrollTop = el.scrollHeight - anchor.current.height + anchor.current.top;
      anchor.current = null;
      return;
    }
    if (!started.current || stick.current || forceBottom.current) {
      el.scrollTop = el.scrollHeight;
      started.current = true;
      forceBottom.current = false;
      stick.current = true;
    }
  }, [oldestId, newestId, pending.length]);

  useEffect(() => {
    markReadRef.current();
    if (!stick.current) setShowJump(confirmed.some(isUnread));
  }, [newestId]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stick.current = nearBottom(el);
    if (stick.current && showJump) setShowJump(false);
    if (el.scrollTop < 160) loadOlder();
    markReadRef.current();
  };
  // A photo that finishes loading makes the history taller: stay on the newest message.
  const onMediaLoad = () => {
    const el = scrollRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  };

  // ---- render rows: day dividers, then messages grouped by sender ----
  const rows: Array<
    { type: "day"; key: string; label: string } | { type: "msg"; item: Shown; first: boolean; last: boolean }
  > = [];
  let lastDay = "";
  shown.forEach((item, i) => {
    const day = todayIst(new Date(item.sentAt));
    if (day !== lastDay) {
      rows.push({ type: "day", key: `d${day}`, label: dayLabel(day) });
      lastDay = day;
    }
    const prev = shown[i - 1];
    const next = shown[i + 1];
    const joins = (a?: Shown, b?: Shown) =>
      !!a &&
      !!b &&
      a.senderId === b.senderId &&
      todayIst(new Date(a.sentAt)) === todayIst(new Date(b.sentAt)) &&
      Math.abs(new Date(b.sentAt).getTime() - new Date(a.sentAt).getTime()) < GROUP_GAP_MS;
    rows.push({ type: "msg", item, first: !joins(prev, item), last: !joins(item, next) });
  });

  return (
    <Panel
      className="flex h-full min-h-0 flex-col overflow-hidden"
      aria-label={isGroup ? `Group conversation: ${title}` : `Conversation with ${title}`}
    >
      <header className="flex min-w-0 items-center gap-2.5 border-b border-line px-2 py-2 sm:px-4 sm:py-2.5">
        <Button asChild variant="ghost" size="icon" className="sm:hidden">
          <Link to="/chat" search={view ? { view } : {}} aria-label="Back to conversations">
            <ChevronLeft />
          </Link>
        </Button>
        {/* The whole title opens the chat info panel: people, controls and files. */}
        <button
          type="button"
          onClick={() => setInfoOpen(true)}
          className="-my-1 flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-control px-1.5 text-left transition-colors hover:bg-panel-tint"
          aria-label={group ? `${group.name}: group info` : `${title}: chat info`}
        >
          {group ? (
            <>
              <GroupAvatar />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-bold leading-tight">{group.name}</span>
                <span className="block truncate text-[12.5px] text-soft">
                  {group.members.length} {group.members.length === 1 ? "member" : "members"}
                  <span className="hidden text-faint sm:inline">
                    {" · "}
                    {group.members.map((m) => (m.id === me.id ? "You" : m.name)).join(", ")}
                  </span>
                </span>
              </span>
            </>
          ) : (
            peer && (
              <>
                <Avatar name={peer.name} id={peer.id} presence />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] font-bold leading-tight">{peer.name}</span>
                  <span className="block truncate text-[12.5px] text-soft">
                    {ROLE_NAMES[peer.role] ?? peer.role}
                    {peerStatus && <span> · {peerStatus}</span>}
                    {peer.email && <span className="hidden text-faint lg:inline"> · {peer.email}</span>}
                  </span>
                </span>
              </>
            )
          )}
        </button>
        <Tip label="Start a meeting">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Start a meeting"
            onClick={() => setMeetingOpen(true)}
          >
            <Video />
          </Button>
        </Tip>
        <MeetingDialog
          target={
            meetingOpen
              ? {
                  kind: "new",
                  title: group ? group.name : peer ? `Meeting with ${peer.name}` : "",
                  chat: { kind: isGroup ? "group" : "user", id: targetId },
                  withNames: group
                    ? namesOf(group.members.filter((m) => m.id !== me.id).map((m) => m.name))
                    : peer
                      ? [peer.name]
                      : [],
                }
              : null
          }
          onClose={() => setMeetingOpen(false)}
        />
        <Button
          variant="ghost"
          size="icon"
          aria-label={group ? "Group info" : "Chat info"}
          onClick={() => setInfoOpen(true)}
        >
          <Info />
        </Button>
        <ChatInfoDialog
          target={target}
          peer={peer}
          group={group ?? null}
          open={infoOpen}
          onOpenChange={setInfoOpen}
        />
      </header>

      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          onScroll={onScroll}
          className="h-full overflow-y-auto overscroll-contain px-3 py-3 sm:px-5"
          role="log"
          aria-label="Message history, times in IST"
          aria-relevant="additions"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: the history scrolls by keyboard
          tabIndex={0}
        >
          {query.hasNextPage && (
            <div className="mb-2 flex justify-center">
              <Button variant="ghost" size="sm" onClick={loadOlder} loading={query.isFetchingNextPage}>
                Earlier messages
              </Button>
            </div>
          )}
          {shown.length === 0 && (
            <div className="grid h-full place-items-center text-center">
              <div>
                {isGroup ? (
                  <GroupAvatar size="lg" className="mx-auto" />
                ) : (
                  <Avatar name={title} id={targetId} size="lg" className="mx-auto" />
                )}
                <p className="mt-3 text-[15px] font-bold">
                  {isGroup ? `Start the conversation in ${title}.` : `Start the conversation with ${title}.`}
                </p>
                <p className="text-[13px] text-soft">
                  {isGroup
                    ? "Everyone in the group sees its messages and files."
                    : "Messages are private between the two of you."}
                </p>
              </div>
            </div>
          )}
          <div className="flex flex-col">
            {rows.map((row) =>
              row.type === "day" ? (
                <div key={row.key} className="sticky top-0 z-10 my-3 flex justify-center first:mt-0">
                  <span className="rounded-full border border-line bg-raised px-3 py-0.5 text-[11.5px] font-semibold text-soft shadow-card">
                    {row.label}
                  </span>
                </div>
              ) : (
                <Bubble
                  key={row.item.key}
                  item={row.item}
                  first={row.first}
                  last={row.last}
                  senderName={nameOf(row.item.senderId)}
                  onMediaLoad={onMediaLoad}
                  animate={!reduce && (row.item.id === null || row.item.id > (baseline.current ?? 0))}
                  receipt={
                    !isGroup && lastIsMine && row.item.id !== null && row.item.id === lastMineConfirmed?.id
                      ? row.item.isRead
                        ? "Seen"
                        : "Sent"
                      : null
                  }
                  onRetry={() => row.item.outgoing && deliver(row.item.outgoing)}
                />
              ),
            )}
          </div>
        </div>
        <AnimatePresence>
          {showJump && (
            <motion.div
              className="absolute inset-x-0 bottom-3 flex justify-center"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              transition={quick}
            >
              <Button
                size="sm"
                className="shadow-pop"
                onClick={() => {
                  const el = scrollRef.current;
                  el?.scrollTo({ top: el.scrollHeight, behavior: reduce ? "auto" : "smooth" });
                  setShowJump(false);
                }}
              >
                <ArrowDown /> New messages
              </Button>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <Composer peerName={title} onSend={send} />
    </Panel>
  );
}

function Bubble({
  item,
  first,
  last,
  senderName,
  animate,
  receipt,
  onRetry,
  onMediaLoad,
}: {
  item: Shown;
  first: boolean;
  last: boolean;
  senderName: string;
  animate: boolean;
  receipt: string | null;
  onRetry: () => void;
  onMediaLoad: () => void;
}) {
  const failed = item.outgoing?.status === "failed";
  const sending = item.outgoing?.status === "sending";
  const photos = item.attachments.filter((a) => a.image && !a.removed);
  const files = item.attachments.filter((a) => !a.image && !a.removed);
  const removed = item.attachments.filter((a) => a.removed);
  const waiting = item.outgoing?.files ?? [];
  return (
    <motion.div
      initial={animate ? { opacity: 0, y: 10, scale: 0.98 } : false}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={spring}
      className={cn(
        "flex min-w-0 items-end gap-2",
        item.mine ? "justify-end" : "justify-start",
        first ? "mt-2.5" : "mt-0.5",
      )}
    >
      {!item.mine && (
        <span className="w-7 shrink-0">
          {last && <Avatar name={senderName} id={item.senderId} size="sm" />}
        </span>
      )}
      <div
        className={cn(
          "flex min-w-0 max-w-[82%] flex-col sm:max-w-[72%] 2xl:max-w-[60%]",
          item.mine ? "items-end" : "items-start",
        )}
      >
        {first && !item.mine && (
          <span className="mb-0.5 px-1 text-[11.5px] font-semibold text-faint">{senderName}</span>
        )}
        <div
          title={`${formatDateTime(item.sentAt)} IST`}
          className={cn(
            "grid min-w-0 max-w-full gap-1.5 px-3.5 py-2 text-[14px] leading-relaxed",
            item.mine
              ? "rounded-2xl bg-primary text-primary-ink"
              : "rounded-2xl border border-line bg-panel-tint text-ink",
            item.mine ? (last ? "rounded-br-md" : "") : last ? "rounded-bl-md" : "",
            sending && "opacity-70",
            failed && "bg-danger-soft text-danger ring-1 ring-danger",
          )}
        >
          {photos.map((a) => (
            <a
              key={a.id}
              href={attachmentUrl(a.id)}
              target="_blank"
              rel="noreferrer"
              className="-mx-1.5 block min-w-0 first:-mt-0.5"
              aria-label={`Open photo ${a.name}`}
            >
              <img
                src={attachmentUrl(a.id)}
                alt={a.name}
                loading="lazy"
                onLoad={onMediaLoad}
                className="max-h-64 min-h-16 w-auto max-w-full rounded-xl bg-panel object-contain"
              />
            </a>
          ))}
          {files.map((a) => (
            <FileChip key={a.id} name={a.name} size={a.size} href={attachmentUrl(a.id)} />
          ))}
          {removed.map((a) => (
            <RemovedChip key={a.id} name={a.name} />
          ))}
          {waiting.map((f, i) => (
            <FileChip key={i} name={f.name} size={f.size} />
          ))}
          {item.body && (
            <span className="min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
              <Linked text={item.body} mine={item.mine} />
            </span>
          )}
        </div>
        {(last || item.outgoing || receipt) && (
          <div className="mt-0.5 flex items-center gap-1.5 px-1 text-[11px] text-faint">
            {failed ? (
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex min-h-8 items-center gap-1 font-semibold text-danger hover:underline"
              >
                <AlertCircle className="size-3.5" aria-hidden />
                {item.outgoing?.error ?? "Not sent"} — Retry
                <RotateCw className="size-3" aria-hidden />
              </button>
            ) : sending ? (
              <span className="inline-flex items-center gap-1">
                <Loader2 className="size-3 animate-spin" aria-hidden />
                {waiting.length ? "Uploading…" : "Sending…"}
              </span>
            ) : (
              <>
                <time dateTime={item.sentAt}>{formatTime(item.sentAt)}</time>
                {receipt && (
                  <span className={cn(receipt === "Seen" && "font-semibold text-soft")}>· {receipt}</span>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </motion.div>
  );
}

/** A file in a message: a download link once sent, a plain row while it uploads. */
function FileChip({ name, size, href }: { name: string; size: number; href?: string }) {
  const inner = (
    <>
      <FileText className="size-5 shrink-0 text-soft" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13.5px] font-semibold leading-snug">{name}</span>
        <span className="tabular block text-[11.5px] text-soft">{fileSize(size)}</span>
      </span>
      {href && <Download className="size-4 shrink-0 text-soft" aria-hidden />}
    </>
  );
  const box =
    "flex min-h-11 w-full min-w-0 max-w-full items-center gap-2.5 rounded-xl border border-line bg-panel px-2.5 py-1.5 text-ink sm:w-64";
  return href ? (
    <a href={href} download={name} className={cn(box, "transition-colors hover:border-line-strong")}>
      {inner}
      <span className="sr-only">Download</span>
    </a>
  ) : (
    <div className={box}>{inner}</div>
  );
}

/** Stands in for a file that was deleted from the conversation. */
function RemovedChip({ name }: { name: string }) {
  return (
    <div
      className="flex min-h-11 w-full min-w-0 max-w-full items-center gap-2.5 rounded-xl border border-dashed border-line-strong bg-panel px-2.5 py-1.5 text-soft sm:w-64"
      title={name}
    >
      <Ban className="size-[18px] shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-semibold italic leading-snug">File removed</span>
        <span className="block truncate text-[11.5px] line-through">{name}</span>
      </span>
    </div>
  );
}

function Composer({ peerName, onSend }: { peerName: string; onSend: (body: string, files: File[]) => void }) {
  const [draft, setDraft] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [coarse] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches,
  );

  // Auto-grow up to about seven lines.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 176)}px`;
  }, [draft]);

  const addFiles = (list: Iterable<File>) => {
    const next = [...files, ...list];
    if (next.length === files.length) return;
    const problem = fileProblem(next);
    if (problem) {
      toast.error(problem);
      return;
    }
    setFiles(next);
    ref.current?.focus();
  };

  const body = draft.trim();
  const submit = () => {
    if ((!body && !files.length) || body.length > CHAT_MAX) {
      ref.current?.focus();
      return;
    }
    onSend(body, files);
    setDraft("");
    setFiles([]);
    ref.current?.focus();
  };
  const near = draft.length >= CHAT_MAX - 400;

  return (
    <form
      className={cn(
        "border-t border-line bg-panel p-2.5 transition-colors duration-150 sm:p-3",
        dragging && "bg-accent-soft",
      )}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragging(false);
        addFiles(e.dataTransfer.files);
      }}
    >
      <label htmlFor="chat-body" className="sr-only">
        Message {peerName}
      </label>
      {files.length > 0 && (
        <ul className="mb-2 flex min-w-0 flex-wrap gap-1.5" aria-label="Files to send">
          {files.map((f, i) => (
            <li
              key={i}
              className="flex min-w-0 max-w-full items-center gap-2 rounded-control border border-line bg-panel-tint py-1 pl-2.5 pr-1 sm:max-w-64"
            >
              <FileText className="size-4 shrink-0 text-soft" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-semibold leading-tight">{f.name}</span>
                <span className="tabular block text-[11px] text-soft">{fileSize(f.size)}</span>
              </span>
              <button
                type="button"
                onClick={() => setFiles((list) => list.filter((_, j) => j !== i))}
                className="grid size-8 shrink-0 place-items-center rounded-control text-soft transition-colors hover:bg-panel hover:text-ink"
                aria-label={`Remove ${f.name}`}
              >
                <X className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex min-w-0 items-end gap-2">
        <input
          ref={picker}
          type="file"
          multiple
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={(e) => {
            addFiles(e.target.files ?? []);
            e.target.value = "";
          }}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Attach files (up to 10 MB each)"
          title="Attach files (up to 10 MB each)"
          disabled={files.length >= FILES_PER_MESSAGE}
          onClick={() => picker.current?.click()}
        >
          <Paperclip />
        </Button>
        <textarea
          id="chat-body"
          ref={ref}
          rows={1}
          value={draft}
          maxLength={CHAT_MAX}
          onChange={(e) => setDraft(e.target.value)}
          onPaste={(e) => {
            // A pasted screenshot or copied file becomes an attachment.
            if (!e.clipboardData.files.length) return;
            e.preventDefault();
            addFiles(e.clipboardData.files);
          }}
          onKeyDown={(e) => {
            // Enter sends and Shift+Enter starts a new line. Touch keyboards have no Shift+Enter, so
            // there Enter adds a line and Ctrl/Cmd+Enter (or the button) sends.
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            if (coarse && !(e.ctrlKey || e.metaKey)) return;
            e.preventDefault();
            submit();
          }}
          placeholder={
            coarse ? `Message ${peerName}` : `Message ${peerName} — Enter to send, Shift+Enter for a new line`
          }
          className="max-h-44 min-h-10 min-w-0 flex-1 resize-none rounded-control border border-line-strong bg-panel px-3 py-2 text-[14px] leading-relaxed text-ink placeholder:text-faint transition-[border-color,box-shadow] duration-150 hover:border-soft focus:border-focus focus:outline-none focus:ring-3 focus:ring-focus/20"
        />
        <Button type="submit" size="icon" aria-label="Send message" disabled={!body && !files.length}>
          <SendHorizontal />
        </Button>
      </div>
      {near && (
        <p
          className={cn(
            "tabular mt-1 px-1 text-right text-[11.5px]",
            draft.length >= CHAT_MAX ? "font-semibold text-danger" : "text-faint",
          )}
        >
          {draft.length.toLocaleString("en-IN")} / 4,000
        </p>
      )}
    </form>
  );
}
