import { timeAgo } from "@crm/shared/time";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, Outlet, useNavigate, useParams } from "@tanstack/react-router";
import { MessageSquare, Search, Users } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { AnimatedList, ListItem } from "@/components/motion";
import { Avatar, EmptyState, Panel } from "@/components/ui/display";
import { Input } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { useMe } from "@/lib/auth";
import { onLive } from "@/lib/realtime";
import { cn } from "@/lib/utils";
import { CONTACTS_KEY, type Contact, contactsQuery, ROLE_NAMES } from "./queries";

export type ChatView = "recent" | "people";

/** Contacts on the left, the open conversation (or a welcome) on the right; stacked on phones. */
export function ChatLayout({ view }: { view?: ChatView }) {
  const params = useParams({ strict: false }) as { peerId?: string };
  const peerId = params.peerId ? Number(params.peerId) : null;
  const qc = useQueryClient();

  // New messages and read receipts change previews and unread counts.
  useEffect(() => {
    const off = onLive((msg) => {
      if (msg.type === "chat.message" || msg.type === "chat.read")
        qc.invalidateQueries({ queryKey: CONTACTS_KEY });
    });
    return () => {
      off();
    };
  }, [qc]);

  return (
    <div
      className={cn(
        "grid h-[calc(100dvh-10.5rem)] min-h-[420px] grid-cols-[minmax(0,1fr)] gap-3 sm:h-[calc(100dvh-7.5rem)] sm:min-h-[520px] lg:gap-4",
        "sm:grid-cols-[minmax(0,260px)_minmax(0,1fr)] lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)] 2xl:grid-cols-[minmax(0,360px)_minmax(0,1fr)]",
      )}
    >
      <ContactsPane view={view} peerId={peerId} className={cn(peerId !== null && "max-sm:hidden")} />
      <div className={cn("min-h-0 min-w-0", peerId === null && "max-sm:hidden")}>
        <Outlet />
      </div>
    </div>
  );
}

function ContactsPane({
  view,
  peerId,
  className,
}: {
  view?: ChatView;
  peerId: number | null;
  className?: string;
}) {
  const { data } = useSuspenseQuery(contactsQuery);
  const me = useMe();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const hasConversations = data.contacts.some((c) => c.sentAt);
  // With no conversations yet, show the people directory (Flask's chat()).
  const directory = view === "people" || (view !== "recent" && !hasConversations);
  const unreadTotal = data.contacts.reduce((n, c) => n + c.unread, 0);

  const shown = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return data.contacts
      .filter((c) => directory || c.sentAt)
      .filter((c) => !term || c.name.toLocaleLowerCase().includes(term));
  }, [data.contacts, directory, query]);
  const listed = data.contacts.filter((c) => directory || c.sentAt).length;

  return (
    <Panel
      as="aside"
      className={cn("flex min-h-0 flex-col overflow-hidden", className)}
      aria-label="Conversations and employees"
    >
      <div className="grid gap-2.5 border-b border-line p-3">
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="min-w-0 flex-1 truncate text-[20px] font-bold tracking-tight">Chat</h1>
          <Segmented
            size="sm"
            label="Employee chat lists"
            value={directory ? "people" : "recent"}
            onChange={(v) =>
              peerId !== null
                ? navigate({
                    to: "/chat/$peerId",
                    params: { peerId: String(peerId) },
                    search: { view: v },
                    replace: true,
                  })
                : navigate({ to: "/chat", search: { view: v }, replace: true })
            }
            options={[
              { value: "recent", label: "Recent", count: unreadTotal || undefined },
              { value: "people", label: "People" },
            ]}
          />
        </div>
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint"
            aria-hidden
          />
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Find an employee"
            aria-label="Find an employee in this list"
            className="pl-9"
          />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {shown.length === 0 ? (
          query.trim() && listed ? (
            <p className="px-4 py-6 text-center text-[13.5px] text-soft">No matching employees.</p>
          ) : (
            <EmptyState
              icon={directory ? <Users /> : <MessageSquare />}
              title={directory ? "No other employees yet" : "No conversations yet"}
              className="py-10"
            >
              {!directory && "Open People to start one."}
            </EmptyState>
          )
        ) : (
          <AnimatedList className="grid gap-0.5 p-1.5">
            {shown.map((c) => (
              <ListItem key={c.id}>
                <ContactRow contact={c} meId={me.id} active={c.id === peerId} view={view} />
              </ListItem>
            ))}
          </AnimatedList>
        )}
      </div>
    </Panel>
  );
}

function ContactRow({
  contact: c,
  meId,
  active,
  view,
}: {
  contact: Contact;
  meId: number;
  active: boolean;
  view?: ChatView;
}) {
  return (
    <Link
      to="/chat/$peerId"
      params={{ peerId: String(c.id) }}
      search={view ? { view } : {}}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex min-h-14 min-w-0 items-center gap-3 rounded-md px-2.5 py-2 transition-colors duration-150",
        active ? "bg-accent-soft" : "hover:bg-panel-tint",
      )}
    >
      <Avatar name={c.name} id={c.id} />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-baseline gap-2">
          <strong className={cn("min-w-0 flex-1 truncate text-[14px]", active && "text-accent")}>
            {c.name}
          </strong>
          {c.sentAt && <span className="shrink-0 text-[11.5px] text-faint">{timeAgo(c.sentAt)}</span>}
        </span>
        <span
          className={cn("block truncate text-[12.5px]", c.unread ? "font-semibold text-ink" : "text-soft")}
        >
          {c.sentAt
            ? `${c.lastSenderId === meId ? "You: " : ""}${c.preview ?? ""}`
            : (ROLE_NAMES[c.role] ?? c.role)}
        </span>
      </span>
      {c.unread > 0 && (
        <span className="tabular grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-primary px-1.5 text-[11px] font-bold text-primary-ink">
          <span aria-hidden>{c.unread > 99 ? "99+" : c.unread}</span>
          <span className="sr-only">{`${c.unread} unread ${c.unread === 1 ? "message" : "messages"}`}</span>
        </span>
      )}
    </Link>
  );
}

/** Shown beside the list on tablet and up when no conversation is open. */
export function ChatWelcome() {
  return (
    <Panel className="grid h-full place-items-center">
      <EmptyState icon={<MessageSquare />} title="Select a conversation">
        Choose an employee to read or send messages.
      </EmptyState>
    </Panel>
  );
}
