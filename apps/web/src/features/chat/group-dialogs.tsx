import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { LogOut, Pencil, Search, Trash2, UserMinus, UserPlus, Users } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Avatar, Badge } from "@/components/ui/display";
import { Checkbox, Field, Input } from "@/components/ui/field";
import { api, call } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import { cn } from "@/lib/utils";
import {
  CONTACTS_KEY,
  type Contact,
  contactsQuery,
  GROUP_NAME_MAX,
  type Group,
  groupKey,
  ROLE_NAMES,
} from "./queries";

/** The round badge that stands in for a group's picture. */
export function GroupAvatar({ size = "md", className }: { size?: "sm" | "md" | "lg"; className?: string }) {
  const sizes = { sm: "size-7", md: "size-9", lg: "size-12" };
  const icons = { sm: "size-3.5", md: "size-[18px]", lg: "size-6" };
  return (
    <span
      className={cn(
        "inline-grid shrink-0 place-items-center rounded-full bg-accent-soft text-accent",
        sizes[size],
        className,
      )}
      aria-hidden
    >
      <Users className={icons[size]} />
    </span>
  );
}

/** A searchable checklist of employees. */
function PeoplePicker({
  people,
  selected,
  onToggle,
  label,
}: {
  people: Array<Pick<Contact, "id" | "name" | "role">>;
  selected: ReadonlySet<number>;
  onToggle: (id: number) => void;
  label: string;
}) {
  const [query, setQuery] = useState("");
  const shown = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return [...people]
      .sort((a, b) => a.name.localeCompare(b.name))
      .filter((p) => !term || p.name.toLocaleLowerCase().includes(term));
  }, [people, query]);

  return (
    <div className="grid gap-2">
      {people.length > 6 && (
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
            aria-label="Find an employee"
            className="pl-9"
          />
        </div>
      )}
      <fieldset className="max-h-64 min-w-0 overflow-y-auto overscroll-contain rounded-control border border-line">
        <legend className="sr-only">{label}</legend>
        {shown.length === 0 ? (
          <p className="px-3 py-5 text-center text-[13.5px] text-soft">
            {people.length ? "No matching employees." : "There is nobody else to add."}
          </p>
        ) : (
          shown.map((p) => (
            <label
              key={p.id}
              className="flex min-h-12 min-w-0 cursor-pointer items-center gap-3 border-b border-line px-3 py-1.5 last:border-b-0 hover:bg-panel-tint"
            >
              <Checkbox checked={selected.has(p.id)} onChange={() => onToggle(p.id)} />
              <Avatar name={p.name} id={p.id} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] font-semibold">{p.name}</span>
                <span className="block truncate text-[12px] text-soft">{ROLE_NAMES[p.role] ?? p.role}</span>
              </span>
            </label>
          ))
        )}
      </fieldset>
    </div>
  );
}

function useToggleSet() {
  const [set, setSet] = useState<ReadonlySet<number>>(new Set());
  const toggle = (id: number) =>
    setSet((old) => {
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return [set, toggle, () => setSet(new Set())] as const;
}

export function NewGroupDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const { data } = useQuery(contactsQuery);
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [picked, toggle, clear] = useToggleSet();

  const create = useOptimistic({
    mutationFn: (v: { name: string; memberIds: number[] }) => call(api.chat.groups.$post({ json: v })),
    invalidate: [CONTACTS_KEY],
    onSuccess: (r) => {
      onOpenChange(false);
      setName("");
      clear();
      navigate({ to: "/chat/group/$groupId", params: { groupId: String(r.group.id) } });
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="New group" description="Everyone in the group sees every message and file.">
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return setError("Enter a group name.");
            if (!picked.size) return setError("Choose at least one person.");
            create.mutate({ name: name.trim(), memberIds: [...picked] });
          }}
        >
          <Field label="Group name" required error={error === "Enter a group name." ? error : null}>
            {(p) => (
              <Input
                {...p}
                value={name}
                maxLength={GROUP_NAME_MAX}
                onChange={(e) => {
                  setName(e.target.value);
                  setError(null);
                }}
                placeholder="For example: Field team"
                autoFocus
              />
            )}
          </Field>
          <div className="grid gap-1.5">
            <p className="text-[13px] font-semibold text-ink">
              People <span className="tabular font-normal text-soft">· {picked.size} chosen</span>
            </p>
            <PeoplePicker
              people={data?.contacts ?? []}
              selected={picked}
              onToggle={(id) => {
                toggle(id);
                setError(null);
              }}
              label="People in the group"
            />
            {error === "Choose at least one person." && (
              <p className="text-[12.5px] font-medium text-danger" role="alert">
                {error}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={create.isPending}>
              Create group
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Members, and for admins: rename, add, remove and delete. Anyone can leave. */
export function GroupInfoDialog({
  group,
  open,
  onOpenChange,
}: {
  group: Group;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const me = useMe();
  const navigate = useNavigate();
  const { data } = useQuery(contactsQuery);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(group.name);
  const [adding, setAdding] = useState(false);
  const [picked, toggle, clear] = useToggleSet();
  const param = { groupId: String(group.id) };
  const keys = [CONTACTS_KEY, groupKey(group.id)];
  const gone = () => {
    onOpenChange(false);
    navigate({ to: "/chat" });
  };

  const rename = useOptimistic({
    mutationFn: (value: string) => call(api.chat.groups[":groupId"].$patch({ param, json: { name: value } })),
    invalidate: keys,
    success: "Group renamed.",
    onSuccess: () => setRenaming(false),
  });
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
    success: (_r, userId) => (userId === me.id ? "You left the group." : "Removed from the group."),
    onSuccess: (_r, userId) => {
      if (userId === me.id) gone();
    },
  });
  const destroy = useOptimistic({
    mutationFn: () => call(api.chat.groups[":groupId"].$delete({ param })),
    invalidate: [CONTACTS_KEY],
    success: "Group deleted.",
    onSuccess: gone,
  });

  const memberIds = new Set(group.members.map((m) => m.id));
  const candidates = (data?.contacts ?? []).filter((c) => !memberIds.has(c.id));

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        onOpenChange(v);
        if (!v) {
          setRenaming(false);
          setAdding(false);
          clear();
        }
      }}
    >
      <DialogContent
        title={group.name}
        description={`${group.members.length} ${group.members.length === 1 ? "member" : "members"}`}
      >
        <div className="grid gap-4">
          {group.canManage &&
            (renaming ? (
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
                <Button type="submit" loading={rename.isPending} disabled={!name.trim()}>
                  Save
                </Button>
              </form>
            ) : (
              <div className="flex flex-wrap gap-2">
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
                <Button variant="secondary" size="sm" onClick={() => setAdding((v) => !v)}>
                  <UserPlus /> Add people
                </Button>
              </div>
            ))}

          {adding && group.canManage && (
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
          )}

          <ul className="grid min-w-0 rounded-control border border-line">
            {group.members.map((m) => (
              <li
                key={m.id}
                className="flex min-h-12 min-w-0 items-center gap-3 border-b border-line px-3 py-1.5 last:border-b-0"
              >
                <Avatar name={m.name} id={m.id} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] font-semibold">
                    {m.name}
                    {m.id === me.id && <span className="font-normal text-soft"> (you)</span>}
                  </span>
                  <span className="block truncate text-[12px] text-soft">{ROLE_NAMES[m.role] ?? m.role}</span>
                </span>
                {m.isAdmin && <Badge tone="blue">Admin</Badge>}
                {group.canManage && m.id !== me.id && (
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove ${m.name} from the group`}
                    onClick={async () => {
                      const ok = await confirmAction({
                        title: `Remove ${m.name}?`,
                        description: "They will no longer see this group or its files.",
                        confirmLabel: "Remove",
                        danger: true,
                      });
                      if (ok) remove.mutate(m.id);
                    }}
                  >
                    <UserMinus />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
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
            loading={remove.isPending && remove.variables === me.id}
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
              if (ok) remove.mutate(me.id);
            }}
          >
            <LogOut /> Leave group
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
