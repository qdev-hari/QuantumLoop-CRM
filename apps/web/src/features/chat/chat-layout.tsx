import { timeAgo } from "@crm/shared/time";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, Outlet, useNavigate, useParams } from "@tanstack/react-router";
import { MessageSquare, Search, Users, UsersRound } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { AnimatedList, ListItem } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Avatar, EmptyState, Panel } from "@/components/ui/display";
import { Input } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { useMe } from "@/lib/auth";
import { onLive } from "@/lib/realtime";
import { cn } from "@/lib/utils";
import { GroupAvatar, NewGroupDialog } from "./group-dialogs";
import {
  type ChatTarget,
  CONTACTS_KEY,
  type Contact,
  contactsQuery,
  type GroupSummary,
  ROLE_NAMES,
} from "./queries";

export type ChatView = "recent" | "people";

type Row = { kind: "user"; contact: Contact } | { kind: "group"; group: GroupSummary };

/** Contacts on the left, the open conversation (or a welcome) on the right; stacked on phones. */
export function ChatLayout({ view }: { view?: ChatView }) {
  const params = useParams({ strict: false }) as { peerId?: string; groupId?: string };
  const open: ChatTarget | null = params.groupId
    ? { kind: "group", id: Number(params.groupId) }
    : params.peerId
      ? { kind: "user", id: Number(params.peerId) }
      : null;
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
      <ContactsPane view={view} open={open} className={cn(open !== null && "max-sm:hidden")} />
      <div className={cn("min-h-0 min-w-0", open === null && "max-sm:hidden")}>
        <Outlet />
      </div>
    </div>
  );
}

function ContactsPane({
  view,
  open,
  className,
}: {
  view?: ChatView;
  open: ChatTarget | null;
  className?: string;
}) {
  const { data } = useSuspenseQuery(contactsQuery);
  const me = useMe();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const hasConversations = data.groups.length > 0 || data.contacts.some((c) => c.sentAt);
  // With no conversations yet, show the people directory (Flask's chat()).
  const directory = view === "people" || (view !== "recent" && !hasConversations);
  const unreadTotal =
    data.contacts.reduce((n, c) => n + c.unread, 0) + data.groups.reduce((n, g) => n + g.unread, 0);

  // Recent: my groups and the people I have talked to, newest activity first. People: everyone.
  const listed = useMemo<Row[]>(() => {
    if (directory) return data.contacts.map((contact) => ({ kind: "user", contact }));
    const rows: Array<Row & { at: string }> = [
      ...data.groups.map((group) => ({ kind: "group" as const, group, at: group.sentAt ?? group.createdAt })),
      ...data.contacts
        .filter((c) => c.sentAt)
        .map((contact) => ({ kind: "user" as const, contact, at: contact.sentAt! })),
    ];
    return rows.sort((a, b) => b.at.localeCompare(a.at));
  }, [data, directory]);
  const shown = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    if (!term) return listed;
    return listed.filter((r) =>
      (r.kind === "group" ? r.group.name : r.contact.name).toLocaleLowerCase().includes(term),
    );
  }, [listed, query]);

  const setView = (v: ChatView) => {
    if (open?.kind === "group")
      navigate({
        to: "/chat/group/$groupId",
        params: { groupId: String(open.id) },
        search: { view: v },
        replace: true,
      });
    else if (open)
      navigate({
        to: "/chat/$peerId",
        params: { peerId: String(open.id) },
        search: { view: v },
        replace: true,
      });
    else navigate({ to: "/chat", search: { view: v }, replace: true });
  };

  return (
    <Panel
      as="aside"
      className={cn("flex min-h-0 flex-col overflow-hidden", className)}
      aria-label="Conversations and employees"
    >
      <div className="grid gap-2.5 border-b border-line p-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <h1 className="min-w-0 flex-1 truncate text-[20px] font-bold tracking-tight">Chat</h1>
          <Button
            variant="ghost"
            size="icon"
            aria-label="New group"
            title="New group"
            onClick={() => setCreating(true)}
          >
            <UsersRound />
          </Button>
          <Segmented
            size="sm"
            label="Employee chat lists"
            value={directory ? "people" : "recent"}
            onChange={setView}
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
            placeholder={directory ? "Find an employee" : "Find a conversation"}
            aria-label={directory ? "Find an employee in this list" : "Find a conversation in this list"}
            className="pl-9"
          />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {shown.length === 0 ? (
          query.trim() && listed.length ? (
            <p className="px-4 py-6 text-center text-[13.5px] text-soft">
              {directory ? "No matching employees." : "No matching conversations."}
            </p>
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
            {shown.map((r) =>
              r.kind === "group" ? (
                <ListItem key={`g${r.group.id}`}>
                  <GroupRow
                    group={r.group}
                    meId={me.id}
                    active={open?.kind === "group" && open.id === r.group.id}
                    view={view}
                  />
                </ListItem>
              ) : (
                <ListItem key={`u${r.contact.id}`}>
                  <ContactRow
                    contact={r.contact}
                    meId={me.id}
                    active={open?.kind === "user" && open.id === r.contact.id}
                    view={view}
                  />
                </ListItem>
              ),
            )}
          </AnimatedList>
        )}
      </div>
      <NewGroupDialog open={creating} onOpenChange={setCreating} />
    </Panel>
  );
}

const ROW = "flex min-h-14 min-w-0 items-center gap-3 rounded-md px-2.5 py-2 transition-colors duration-150";

function RowText({
  name,
  active,
  sentAt,
  unread,
  children,
}: {
  name: string;
  active: boolean;
  sentAt: string | null;
  unread: number;
  children: React.ReactNode;
}) {
  return (
    <>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-baseline gap-2">
          <strong className={cn("min-w-0 flex-1 truncate text-[14px]", active && "text-accent")}>
            {name}
          </strong>
          {sentAt && <span className="shrink-0 text-[11.5px] text-faint">{timeAgo(sentAt)}</span>}
        </span>
        <span className={cn("block truncate text-[12.5px]", unread ? "font-semibold text-ink" : "text-soft")}>
          {children}
        </span>
      </span>
      {unread > 0 && (
        <span className="tabular grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-primary px-1.5 text-[11px] font-bold text-primary-ink">
          <span aria-hidden>{unread > 99 ? "99+" : unread}</span>
          <span className="sr-only">{`${unread} unread ${unread === 1 ? "message" : "messages"}`}</span>
        </span>
      )}
    </>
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
      className={cn(ROW, active ? "bg-accent-soft" : "hover:bg-panel-tint")}
    >
      <Avatar name={c.name} id={c.id} presence />
      <RowText name={c.name} active={active} sentAt={c.sentAt} unread={c.unread}>
        {c.sentAt
          ? `${c.lastSenderId === meId ? "You: " : ""}${c.preview ?? ""}`
          : (ROLE_NAMES[c.role] ?? c.role)}
      </RowText>
    </Link>
  );
}

function GroupRow({
  group: g,
  meId,
  active,
  view,
}: {
  group: GroupSummary;
  meId: number;
  active: boolean;
  view?: ChatView;
}) {
  const sender = g.lastSenderId === meId ? "You" : (g.lastSenderName ?? "").split(" ")[0];
  return (
    <Link
      to="/chat/group/$groupId"
      params={{ groupId: String(g.id) }}
      search={view ? { view } : {}}
      aria-current={active ? "page" : undefined}
      className={cn(ROW, active ? "bg-accent-soft" : "hover:bg-panel-tint")}
    >
      <GroupAvatar />
      <RowText name={g.name} active={active} sentAt={g.sentAt} unread={g.unread}>
        {g.sentAt
          ? `${sender ? `${sender}: ` : ""}${g.preview ?? ""}`
          : `${g.memberCount} ${g.memberCount === 1 ? "member" : "members"}`}
      </RowText>
    </Link>
  );
}

/** Shown beside the list on tablet and up when no conversation is open. */
export function ChatWelcome() {
  return (
    <Panel className="grid h-full place-items-center">
      <EmptyState icon={<MessageSquare />} title="Select a conversation">
        Choose an employee or a group to read or send messages.
      </EmptyState>
    </Panel>
  );
}
