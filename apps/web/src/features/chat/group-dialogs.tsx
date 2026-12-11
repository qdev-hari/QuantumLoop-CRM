import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Search, Users } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Avatar } from "@/components/ui/display";
import { Checkbox, Field, Input } from "@/components/ui/field";
import { api, call } from "@/lib/api";
import { useOptimistic } from "@/lib/query";
import { cn } from "@/lib/utils";
import { CONTACTS_KEY, type Contact, contactsQuery, GROUP_NAME_MAX, ROLE_NAMES } from "./queries";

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
export function PeoplePicker({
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

export function useToggleSet() {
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
