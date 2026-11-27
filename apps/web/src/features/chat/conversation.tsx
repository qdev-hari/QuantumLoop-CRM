import { addDays, todayIst } from "@crm/shared/time";
import { type InfiniteData, useQueryClient, useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AlertCircle, ArrowDown, ChevronLeft, Loader2, RotateCw, SendHorizontal } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, quick, spring, useReducedMotion } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Avatar, Panel } from "@/components/ui/display";
import { ApiError, api, call, errorMessage } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { COUNTS_KEY, type Counts, onLive } from "@/lib/realtime";
import { cn, formatDateTime, formatDay, formatTime } from "@/lib/utils";
import type { ChatView } from "./chat-layout";
import {
  CHAT_MAX,
  CONTACTS_KEY,
  type Contact,
  fetchMessages,
  hexId,
  type Message,
  type MessagesPage,
  messagesKey,
  messagesQuery,
  ROLE_NAMES,
} from "./queries";

type Pages = InfiniteData<MessagesPage, number | undefined>;

type Outgoing = {
  clientId: string;
  body: string;
  status: "sending" | "failed";
  error?: string;
  at: string;
  retried?: boolean;
};

type Shown = {
  key: string;
  id: number | null;
  body: string;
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

export function Conversation({ peerId, view }: { peerId: number; view?: ChatView }) {
  const me = useMe();
  const qc = useQueryClient();
  const reduce = useReducedMotion();
  const key = messagesKey(peerId);
  const query = useSuspenseInfiniteQuery(messagesQuery(peerId));
  const peer = query.data.pages[0]!.peer;
  const [outbox, setOutbox] = useState<Outgoing[]>([]);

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
    [qc, peerId],
  );
  const update = useCallback(
    (fn: (m: Message) => Message) => {
      qc.setQueryData<Pages>(key, (old) =>
        old ? { ...old, pages: old.pages.map((p) => ({ ...p, messages: p.messages.map(fn) })) } : old,
      );
    },
    [qc, peerId],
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
        const page = await fetchMessages(peerId, { after: latest.current.at(-1)?.id ?? 0 });
        append(page.messages);
        latest.current = [...latest.current, ...page.messages];
        if (!page.more || !page.messages.length) break;
      }
    } catch {
      // offline: the next visibility change or reconnect tries again
    } finally {
      catching.current = false;
    }
  }, [peerId, append]);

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
  }, [peerId]);

  // ---- reading ----
  const scrollRef = useRef<HTMLDivElement>(null);
  const acknowledged = useRef(0);
  const markRead = () => {
    const list = latest.current;
    const through = list.at(-1)?.id ?? 0;
    const unread = list.filter((m) => m.senderId === peerId && !m.isRead && m.id <= through).length;
    if (!unread || through <= acknowledged.current) return;
    // Read only while this window is in front, focused and scrolled to the newest message.
    if (document.visibilityState !== "visible" || !document.hasFocus() || !nearBottom(scrollRef.current))
      return;
    acknowledged.current = through;
    update((m) => (m.senderId === peerId && m.id <= through ? { ...m, isRead: true } : m));
    qc.setQueryData<{ contacts: Contact[] }>(CONTACTS_KEY, (old) =>
      old
        ? {
            contacts: old.contacts.map((c) =>
              c.id === peerId ? { ...c, unread: Math.max(0, c.unread - unread) } : c,
            ),
          }
        : old,
    );
    qc.setQueryData<Counts | null>(COUNTS_KEY, (old) =>
      old ? { ...old, chat: Math.max(0, old.chat - unread), all: Math.max(0, old.all - unread) } : old,
    );
    call(api.chat[":peerId"].read.$post({ param: { peerId: String(peerId) }, json: { through } })).catch(
      () => {
        acknowledged.current = 0; // try again on the next scroll or focus
      },
    );
  };
  const markReadRef = useRef(markRead);
  markReadRef.current = markRead;
  const catchUpRef = useRef(catchUp);
  catchUpRef.current = catchUp;

  // ---- live updates ----
  useEffect(() => {
    const off = onLive((msg) => {
      if (msg.type === "chat.message") {
        const m = msg.message;
        const here =
          (m.senderId === peerId && m.recipientId === me.id) ||
          (m.senderId === me.id && m.recipientId === peerId);
        if (!here) return;
        // The polling fallback sends a shortened body without a client id: fetch the real one.
        if (!m.clientId) catchUpRef.current();
        else append([m]);
      } else if (msg.type === "chat.read") {
        if (msg.readerId === peerId && msg.peerId === me.id)
          update((m) =>
            m.senderId === me.id && m.id <= msg.through && !m.isRead ? { ...m, isRead: true } : m,
          );
        else if (msg.readerId === me.id && msg.peerId === peerId) {
          acknowledged.current = Math.max(acknowledged.current, msg.through);
          update((m) =>
            m.senderId === peerId && m.id <= msg.through && !m.isRead ? { ...m, isRead: true } : m,
          );
        }
      }
    });
    return () => {
      off();
    };
  }, [peerId, me.id, append, update]);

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
      const r = await call(
        api.chat[":peerId"].messages.$post({
          param: { peerId: String(peerId) },
          json: { body: item.body, clientId: item.clientId },
        }),
      );
      append([r.message]);
      setOutbox((list) => list.filter((o) => o.clientId !== item.clientId));
      qc.invalidateQueries({ queryKey: CONTACTS_KEY });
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
  const send = (body: string) => {
    const item: Outgoing = {
      clientId: crypto.randomUUID(),
      body,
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
      body: m.body,
      sentAt: m.sentAt,
      mine: m.senderId === me.id,
      isRead: m.isRead,
    })),
    ...pending.map((o) => ({
      key: `o${o.clientId}`,
      id: null,
      body: o.body,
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
    if (!stick.current) setShowJump(confirmed.some((m) => m.senderId === peerId && !m.isRead));
  }, [newestId]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stick.current = nearBottom(el);
    if (stick.current && showJump) setShowJump(false);
    if (el.scrollTop < 160) loadOlder();
    markReadRef.current();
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
      a.mine === b.mine &&
      todayIst(new Date(a.sentAt)) === todayIst(new Date(b.sentAt)) &&
      Math.abs(new Date(b.sentAt).getTime() - new Date(a.sentAt).getTime()) < GROUP_GAP_MS;
    rows.push({ type: "msg", item, first: !joins(prev, item), last: !joins(item, next) });
  });

  return (
    <Panel
      className="flex h-full min-h-0 flex-col overflow-hidden"
      aria-label={`Conversation with ${peer.name}`}
    >
      <header className="flex min-w-0 items-center gap-2.5 border-b border-line px-2 py-2 sm:px-4 sm:py-2.5">
        <Button asChild variant="ghost" size="icon" className="sm:hidden">
          <Link to="/chat" search={view ? { view } : {}} aria-label="Back to conversations">
            <ChevronLeft />
          </Link>
        </Button>
        <Avatar name={peer.name} id={peer.id} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-bold leading-tight">{peer.name}</h2>
          <p className="truncate text-[12.5px] text-soft">
            {ROLE_NAMES[peer.role] ?? peer.role}
            {peer.email && <span className="hidden text-faint lg:inline"> · {peer.email}</span>}
          </p>
        </div>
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
                <Avatar name={peer.name} id={peer.id} size="lg" className="mx-auto" />
                <p className="mt-3 text-[15px] font-bold">Start the conversation with {peer.name}.</p>
                <p className="text-[13px] text-soft">Messages are private between the two of you.</p>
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
                  peerName={peer.name}
                  peerId={peer.id}
                  animate={!reduce && (row.item.id === null || row.item.id > (baseline.current ?? 0))}
                  receipt={
                    lastIsMine && row.item.id !== null && row.item.id === lastMineConfirmed?.id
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

      <Composer peerName={peer.name} onSend={send} />
    </Panel>
  );
}

function Bubble({
  item,
  first,
  last,
  peerName,
  peerId,
  animate,
  receipt,
  onRetry,
}: {
  item: Shown;
  first: boolean;
  last: boolean;
  peerName: string;
  peerId: number;
  animate: boolean;
  receipt: string | null;
  onRetry: () => void;
}) {
  const failed = item.outgoing?.status === "failed";
  const sending = item.outgoing?.status === "sending";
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
        <span className="w-7 shrink-0">{last && <Avatar name={peerName} id={peerId} size="sm" />}</span>
      )}
      <div
        className={cn(
          "flex min-w-0 max-w-[82%] flex-col sm:max-w-[72%] 2xl:max-w-[60%]",
          item.mine ? "items-end" : "items-start",
        )}
      >
        {first && !item.mine && (
          <span className="mb-0.5 px-1 text-[11.5px] font-semibold text-faint">{peerName}</span>
        )}
        <div
          title={`${formatDateTime(item.sentAt)} IST`}
          className={cn(
            "min-w-0 whitespace-pre-wrap break-words px-3.5 py-2 text-[14px] leading-relaxed [overflow-wrap:anywhere]",
            item.mine
              ? "rounded-2xl bg-primary text-primary-ink"
              : "rounded-2xl border border-line bg-panel-tint text-ink",
            item.mine ? (last ? "rounded-br-md" : "") : last ? "rounded-bl-md" : "",
            sending && "opacity-70",
            failed && "bg-danger-soft text-danger ring-1 ring-danger",
          )}
        >
          {item.body}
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
                <Loader2 className="size-3 animate-spin" aria-hidden /> Sending…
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

function Composer({ peerName, onSend }: { peerName: string; onSend: (body: string) => void }) {
  const [draft, setDraft] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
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

  const body = draft.trim();
  const submit = () => {
    if (!body || body.length > CHAT_MAX) {
      ref.current?.focus();
      return;
    }
    onSend(body);
    setDraft("");
    ref.current?.focus();
  };
  const near = draft.length >= CHAT_MAX - 400;

  return (
    <form
      className="border-t border-line bg-panel p-2.5 sm:p-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label htmlFor="chat-body" className="sr-only">
        Message {peerName}
      </label>
      <div className="flex min-w-0 items-end gap-2">
        <textarea
          id="chat-body"
          ref={ref}
          rows={1}
          value={draft}
          maxLength={CHAT_MAX}
          onChange={(e) => setDraft(e.target.value)}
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
        <Button type="submit" size="icon" aria-label="Send message" disabled={!body}>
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
