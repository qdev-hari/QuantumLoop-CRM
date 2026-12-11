// The chat info panel, opened from a conversation's header: who is in it, the group controls,
// and every file in the conversation (sort by date, size or type; delete).
import { type InfiniteData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Download,
  FileText,
  LogOut,
  MessageSquare,
  MoreVertical,
  Paperclip,
  Pencil,
  ShieldCheck,
  ShieldOff,
  Trash2,
  UserMinus,
  UserPlus,
  UserRound,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Avatar, Badge, Skeleton } from "@/components/ui/display";
import { Field, Input } from "@/components/ui/field";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { Segmented } from "@/components/ui/segmented";
import { api, call, errorMessage } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { presenceLabel, usePerson } from "@/lib/people";
import { useOptimistic } from "@/lib/query";
import { formatDateTime, plural } from "@/lib/utils";
import { GroupAvatar, PeoplePicker, useToggleSet } from "./group-dialogs";
import {
  attachmentUrl,
  type ChatFile,
  type ChatTarget,
  CONTACTS_KEY,
  contactsQuery,
  deleteFile,
  FILE_SORT_START,
  type FileSort,
  fileSize,
  filesKey,
  filesQuery,
  fileType,
  GROUP_NAME_MAX,
  type Group,
  groupKey,
  type MessagesPage,
  messagesKey,
  type Peer,
  ROLE_NAMES,
  sortFiles,
} from "./queries";

type Tab = "people" | "files";

export function ChatInfoDialog({
  target,
  peer,
  group,
  open,
  onOpenChange,
}: {
  target: ChatTarget;
  peer: Peer | null;
  group: Group | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const [tab, setTab] = useState<Tab>("people");
  const files = useQuery({ ...filesQuery(target), enabled: open });
  const close = () => onOpenChange(false);

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        onOpenChange(v);
        if (!v) setTab("people");
      }}
    >
      <DialogContent
        title={group ? "Group info" : "Chat info"}
        description={
          group ? "Members, controls and files of this group." : "This person and the files you share."
        }
      >
        <div className="grid gap-4">
          {group ? <GroupSummary group={group} /> : peer && <PeerSummary peer={peer} onNavigate={close} />}
          <Segmented<Tab>
            label="Chat info sections"
            value={tab}
            onChange={setTab}
            className="justify-self-start"
            options={[
              group
                ? { value: "people", label: "Members", count: group.members.length }
                : { value: "people", label: "Details" },
              { value: "files", label: "Files", count: files.data?.length },
            ]}
          />
          {tab === "files" ? (
            <FilesSection target={target} files={files.data} error={files.error} isGroup={!!group} />
          ) : group ? (
            <MembersSection group={group} onNavigate={close} />
          ) : (
            peer && <PeerDetails peer={peer} />
          )}
        </div>
        {group && tab === "people" && <GroupFooter group={group} onGone={close} />}
      </DialogContent>
    </Dialog>
  );
}

// ---------- a direct conversation ----------

function PeerSummary({ peer, onNavigate }: { peer: Peer; onNavigate: () => void }) {
  const status = presenceLabel(usePerson(peer.id));
  return (
    <div className="flex min-w-0 items-center gap-3.5">
      <Avatar name={peer.name} id={peer.id} size="lg" presence />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[16px] font-bold leading-tight">{peer.name}</p>
        <p className="truncate text-[13px] text-soft">
          {ROLE_NAMES[peer.role] ?? peer.role}
          {status && <span> · {status}</span>}
        </p>
      </div>
      <Button asChild variant="secondary" size="sm">
        <Link to="/profile/$id" params={{ id: String(peer.id) }} onClick={onNavigate}>
          <UserRound /> Profile
        </Link>
      </Button>
    </div>
  );
}

function PeerDetails({ peer }: { peer: Peer }) {
  const status = presenceLabel(usePerson(peer.id));
  const rows: Array<[string, React.ReactNode]> = [
    ["Name", peer.name],
    ["Role", ROLE_NAMES[peer.role] ?? peer.role],
    [
      "Email",
      peer.email ? (
        <a key="email" href={`mailto:${peer.email}`} className="font-semibold text-accent hover:underline">
          {peer.email}
        </a>
      ) : (
        "Not set"
      ),
    ],
    ["Status", status ?? "Offline"],
  ];
  return (
    <div className="grid gap-3">
      <dl className="grid min-w-0 rounded-control border border-line">
        {rows.map(([label, value]) => (
          <div
            key={label}
            className="flex min-h-11 min-w-0 items-center gap-3 border-b border-line px-3 py-2 last:border-b-0"
          >
            <dt className="w-20 shrink-0 text-[12.5px] font-semibold text-soft">{label}</dt>
            <dd className="min-w-0 flex-1 truncate text-[14px]">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-[12.5px] text-soft">Messages and files here are private between the two of you.</p>
    </div>
  );
}

// ---------- a group ----------

function GroupSummary({ group }: { group: Group }) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(group.name);
  const rename = useOptimistic({
    mutationFn: (value: string) =>
      call(
        api.chat.groups[":groupId"].$patch({ param: { groupId: String(group.id) }, json: { name: value } }),
      ),
    invalidate: [CONTACTS_KEY, groupKey(group.id)],
    success: "Group renamed.",
    onSuccess: () => setRenaming(false),
  });

  if (renaming)
    return (
      <form
        className="flex min-w-0 items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) rename.mutate(name.trim());
        }}
      >
        <div className="min-w-0 flex-1">
          <Field label="Group name">
            {(p) => (
              <Input
                {...p}
                value={name}
                maxLength={GROUP_NAME_MAX}
                onChange={(e) => setName(e.target.value)}
                autoFocus
              />
            )}
          </Field>
        </div>
        <Button type="button" variant="ghost" onClick={() => setRenaming(false)}>
          Cancel
        </Button>
        <Button type="submit" loading={rename.isPending} disabled={!name.trim()}>
          Save
        </Button>
      </form>
    );

  return (
    <div className="flex min-w-0 items-center gap-3.5">
      <GroupAvatar size="lg" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[16px] font-bold leading-tight">{group.name}</p>
        <p className="truncate text-[13px] text-soft">
          Group · {plural(group.members.length, "member")} · created {formatDateTime(group.createdAt)}
        </p>
      </div>
      {group.canManage && (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            setName(group.name);
            setRenaming(true);
          }}
        >
          <Pencil /> Rename
        </Button>
      )}
    </div>
  );
}

function MembersSection({ group, onNavigate }: { group: Group; onNavigate: () => void }) {
  const me = useMe();
  const navigate = useNavigate();
  const { data } = useQuery(contactsQuery);
  const [adding, setAdding] = useState(false);
  const [picked, toggle, clear] = useToggleSet();
  const param = { groupId: String(group.id) };
  const keys = [CONTACTS_KEY, groupKey(group.id)];

  const add = useOptimistic({
    mutationFn: (userIds: number[]) =>
      call(api.chat.groups[":groupId"].members.$post({ param, json: { userIds } })),
    invalidate: keys,
    success: (_r, ids) => (ids.length === 1 ? "1 person added." : `${ids.length} people added.`),
    onSuccess: () => {
      setAdding(false);
      clear();
    },
  });
  const remove = useOptimistic({
    mutationFn: (userId: number) =>
      call(
        api.chat.groups[":groupId"].members[":userId"].$delete({
          param: { ...param, userId: String(userId) },
        }),
      ),
    invalidate: keys,
    success: "Removed from the group.",
  });
  const setAdmin = useOptimistic({
    mutationFn: (v: { userId: number; isAdmin: boolean }) =>
      call(
        api.chat.groups[":groupId"].members[":userId"].$patch({
          param: { ...param, userId: String(v.userId) },
          json: { isAdmin: v.isAdmin },
        }),
      ),
    apply: (v) => [
      [
        groupKey(group.id),
        (old: Group) => ({
          ...old,
          members: old.members.map((m) => (m.id === v.userId ? { ...m, isAdmin: v.isAdmin } : m)),
        }),
      ],
    ],
    invalidate: keys,
    success: (_r, v) => (v.isAdmin ? "Made a group admin." : "No longer a group admin."),
  });

  const memberIds = new Set(group.members.map((m) => m.id));
  const candidates = (data?.contacts ?? []).filter((c) => !memberIds.has(c.id));
  const adminCount = group.members.filter((m) => m.isAdmin).length;

  return (
    <div className="grid gap-3">
      {group.canManage &&
        (adding ? (
          <div className="grid gap-2 rounded-control border border-line bg-panel-tint p-3">
            <PeoplePicker people={candidates} selected={picked} onToggle={toggle} label="People to add" />
            <div className="flex justify-end gap-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setAdding(false);
                  clear();
                }}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={!picked.size}
                loading={add.isPending}
                onClick={() => add.mutate([...picked])}
              >
                Add {picked.size || ""}
              </Button>
            </div>
          </div>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            className="justify-self-start"
            onClick={() => setAdding(true)}
          >
            <UserPlus /> Add people
          </Button>
        ))}

      <ul className="grid min-w-0 rounded-control border border-line" aria-label="Group members">
        {group.members.map((m) => {
          const isMe = m.id === me.id;
          // Admins manage everyone else, and may step down themselves while another admin remains.
          const canDismiss = group.canManage && m.isAdmin && adminCount > 1;
          const canPromote = group.canManage && !m.isAdmin;
          return (
            <li
              key={m.id}
              className="flex min-h-12 min-w-0 items-center gap-3 border-b border-line px-3 py-1.5 last:border-b-0"
            >
              <Avatar name={m.name} id={m.id} size="sm" presence />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] font-semibold">
                  {m.name}
                  {isMe && <span className="font-normal text-soft"> (you)</span>}
                </span>
                <span className="block truncate text-[12px] text-soft">{ROLE_NAMES[m.role] ?? m.role}</span>
              </span>
              {m.isAdmin && <Badge tone="blue">Admin</Badge>}
              {(!isMe || canDismiss) && (
                <Menu>
                  <MenuTrigger asChild>
                    <Button variant="ghost" size="icon" aria-label={`Actions for ${m.name}`}>
                      <MoreVertical />
                    </Button>
                  </MenuTrigger>
                  <MenuContent>
                    {!isMe && (
                      <MenuItem
                        onSelect={() => {
                          onNavigate();
                          navigate({ to: "/chat/$peerId", params: { peerId: String(m.id) } });
                        }}
                      >
                        <MessageSquare /> Message {m.name.split(" ")[0]}
                      </MenuItem>
                    )}
                    {!isMe && (
                      <MenuItem
                        onSelect={() => {
                          onNavigate();
                          navigate({ to: "/profile/$id", params: { id: String(m.id) } });
                        }}
                      >
                        <UserRound /> View profile
                      </MenuItem>
                    )}
                    {!isMe && (canPromote || canDismiss) && <MenuSeparator />}
                    {canPromote && (
                      <MenuItem onSelect={() => setAdmin.mutate({ userId: m.id, isAdmin: true })}>
                        <ShieldCheck /> Make group admin
                      </MenuItem>
                    )}
                    {canDismiss && (
                      <MenuItem onSelect={() => setAdmin.mutate({ userId: m.id, isAdmin: false })}>
                        <ShieldOff /> {isMe ? "Stop being an admin" : "Dismiss as admin"}
                      </MenuItem>
                    )}
                    {group.canManage && !isMe && (
                      <MenuItem
                        danger
                        onSelect={async () => {
                          const ok = await confirmAction({
                            title: `Remove ${m.name}?`,
                            description: "They will no longer see this group or its files.",
                            confirmLabel: "Remove",
                            danger: true,
                          });
                          if (ok) remove.mutate(m.id);
                        }}
                      >
                        <UserMinus /> Remove from group
                      </MenuItem>
                    )}
                  </MenuContent>
                </Menu>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function GroupFooter({ group, onGone }: { group: Group; onGone: () => void }) {
  const me = useMe();
  const navigate = useNavigate();
  const param = { groupId: String(group.id) };
  const gone = () => {
    onGone();
    navigate({ to: "/chat" });
  };
  const leave = useOptimistic({
    mutationFn: () =>
      call(
        api.chat.groups[":groupId"].members[":userId"].$delete({
          param: { ...param, userId: String(me.id) },
        }),
      ),
    invalidate: [CONTACTS_KEY],
    success: "You left the group.",
    onSuccess: gone,
  });
  const destroy = useOptimistic({
    mutationFn: () => call(api.chat.groups[":groupId"].$delete({ param })),
    invalidate: [CONTACTS_KEY],
    success: "Group deleted.",
    onSuccess: gone,
  });
  return (
    <DialogFooter className="sm:justify-between">
      {group.canManage ? (
        <Button
          variant="ghost"
          className="text-danger"
          loading={destroy.isPending}
          onClick={async () => {
            const ok = await confirmAction({
              title: `Delete ${group.name}?`,
              description: "Every message and file in this group is deleted for everyone.",
              confirmLabel: "Delete group",
              danger: true,
            });
            if (ok) destroy.mutate(undefined);
          }}
        >
          <Trash2 /> Delete group
        </Button>
      ) : (
        <span />
      )}
      <Button
        variant="secondary"
        loading={leave.isPending}
        onClick={async () => {
          const ok = await confirmAction({
            title: `Leave ${group.name}?`,
            description:
              group.members.length === 1
                ? "You are the last member, so the group and its messages will be deleted."
                : "You will stop receiving its messages. An admin can add you back.",
            confirmLabel: "Leave group",
            danger: true,
          });
          if (ok) leave.mutate(undefined);
        }}
      >
        <LogOut /> Leave group
      </Button>
    </DialogFooter>
  );
}

// ---------- files ----------

const SORTS: ReadonlyArray<{ value: FileSort; label: string }> = [
  { value: "date", label: "Date" },
  { value: "size", label: "Size" },
  { value: "type", label: "Type" },
];
const ORDER_LABEL: Record<FileSort, Record<"asc" | "desc", string>> = {
  date: { desc: "Newest first", asc: "Oldest first" },
  size: { desc: "Largest first", asc: "Smallest first" },
  type: { asc: "A to Z", desc: "Z to A" },
};

function FilesSection({
  target,
  files,
  error,
  isGroup,
}: {
  target: ChatTarget;
  files: ChatFile[] | undefined;
  error: unknown;
  isGroup: boolean;
}) {
  const qc = useQueryClient();
  const [by, setBy] = useState<FileSort>("date");
  const [dir, setDir] = useState<"asc" | "desc">(FILE_SORT_START.date);
  const sorted = useMemo(() => sortFiles(files ?? [], by, dir), [files, by, dir]);

  const remove = useOptimistic({
    mutationFn: (file: ChatFile) => deleteFile(file.id),
    apply: (file) => [[filesKey(target), (old: ChatFile[]) => old.filter((f) => f.id !== file.id)]],
    invalidate: [filesKey(target)],
    success: "File deleted.",
    // The message in the open conversation shows the file as removed straight away.
    onSuccess: (r) =>
      qc.setQueryData<InfiniteData<MessagesPage>>(messagesKey(target), (old) =>
        old
          ? {
              ...old,
              pages: old.pages.map((p) => ({
                ...p,
                messages: p.messages.map((m) =>
                  m.id === r.message.id ? { ...r.message, isRead: m.isRead } : m,
                ),
              })),
            }
          : old,
      ),
  });

  if (!files)
    return error ? (
      <p className="py-6 text-center text-[13.5px] text-danger" role="alert">
        {errorMessage(error)}
      </p>
    ) : (
      <div className="grid gap-2" aria-busy>
        <Skeleton className="h-12" />
        <Skeleton className="h-12" />
        <Skeleton className="h-12" />
      </div>
    );

  if (!files.length)
    return (
      <div className="grid place-items-center gap-1.5 py-8 text-center">
        <Paperclip className="size-6 text-faint" aria-hidden />
        <p className="text-[14px] font-semibold">No files yet</p>
        <p className="text-[13px] text-soft">Photos and files sent in this conversation appear here.</p>
      </div>
    );

  const total = files.reduce((n, f) => n + f.size, 0);
  return (
    <div className="grid gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="text-[12.5px] font-semibold text-soft">Sort by</span>
        <Segmented<FileSort>
          label="Sort files by"
          size="sm"
          value={by}
          options={SORTS}
          onChange={(v) => {
            setBy(v);
            setDir(FILE_SORT_START[v]);
          }}
        />
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setDir((d) => (d === "asc" ? "desc" : "asc"))}
          aria-label={`Order: ${ORDER_LABEL[by][dir]}. Reverse the order`}
        >
          {dir === "asc" ? <ArrowUpNarrowWide /> : <ArrowDownWideNarrow />}
          {ORDER_LABEL[by][dir]}
        </Button>
        <span className="tabular ml-auto text-[12.5px] text-soft">
          {plural(files.length, "file")} · {fileSize(total)}
        </span>
      </div>

      <ul className="grid min-w-0 rounded-control border border-line" aria-label="Files in this conversation">
        {sorted.map((f) => (
          <li
            key={f.id}
            className="flex min-h-14 min-w-0 items-center gap-3 border-b border-line px-3 py-1.5 last:border-b-0"
          >
            {f.image ? (
              <img
                src={attachmentUrl(f.id)}
                alt=""
                loading="lazy"
                className="size-10 shrink-0 rounded-md border border-line bg-panel-tint object-cover"
              />
            ) : (
              <span className="grid size-10 shrink-0 place-items-center rounded-md border border-line bg-panel-tint text-soft">
                <FileText className="size-5" aria-hidden />
              </span>
            )}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14px] font-semibold" title={f.name}>
                {f.name}
              </span>
              <span className="tabular block truncate text-[12px] text-soft">
                {fileType(f.name)} · {fileSize(f.size)} · {f.senderName} · {formatDateTime(f.sentAt)}
              </span>
            </span>
            <Button asChild variant="ghost" size="icon">
              <a
                href={attachmentUrl(f.id)}
                {...(f.image ? { target: "_blank", rel: "noreferrer" } : { download: f.name })}
                aria-label={f.image ? `Open ${f.name}` : `Download ${f.name}`}
              >
                <Download />
              </a>
            </Button>
            {f.canDelete && (
              <Button
                variant="ghost"
                size="icon"
                className="text-danger"
                aria-label={`Delete ${f.name}`}
                onClick={async () => {
                  const ok = await confirmAction({
                    title: `Delete ${f.name}?`,
                    description: isGroup
                      ? "The file is deleted for everyone in the group. Its message will show that a file was removed. This cannot be undone."
                      : "The file is deleted for both of you. Its message will show that a file was removed. This cannot be undone.",
                    confirmLabel: "Delete file",
                    danger: true,
                  });
                  if (ok) remove.mutate(f);
                }}
              >
                <Trash2 />
              </Button>
            )}
          </li>
        ))}
      </ul>
      <p className="text-[12.5px] text-soft">
        {isGroup
          ? "You can delete files you sent; group admins can delete any file."
          : "You can delete the files you sent."}
      </p>
    </div>
  );
}
