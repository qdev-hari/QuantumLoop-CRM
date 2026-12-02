import type { Role } from "@crm/shared/enums";
import { timeAgo } from "@crm/shared/time";
import { queryOptions, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import {
  Link2,
  Link2Off,
  MoreHorizontal,
  Pencil,
  Plus,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserRound,
  UserX,
} from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { AnimatedList, ListItem } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Avatar, Badge, Panel } from "@/components/ui/display";
import { Field, Input } from "@/components/ui/field";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { RolePicker } from "@/features/roles/roles-page";
import { api, call } from "@/lib/api";
import { meQuery, useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";

const fetchUsers = () => call(api.users.$get());
const usersQuery = queryOptions({ queryKey: ["users"], queryFn: fetchUsers });
type User = Awaited<ReturnType<typeof fetchUsers>>["users"][number];

export const Route = createFileRoute("/_app/users")({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (me.user?.role !== "manager") throw redirect({ to: "/" });
  },
  loader: ({ context }) => context.queryClient.ensureQueryData(usersQuery),
  component: UsersPage,
});

const ROLE_TONES: Record<Role, "accent" | "success" | "warning"> = {
  manager: "accent",
  telecaller: "success",
  field_sales: "warning",
};

function UsersPage() {
  const { data } = useSuspenseQuery(usersQuery);
  const me = useMe();
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<User | null>(null);
  const [rolesFor, setRolesFor] = useState<User | null>(null);

  const remove = useOptimistic({
    mutationFn: (u: User) => call(api.users[":id"].$delete({ param: { id: String(u.id) } })),
    apply: (u) => [[["users"], (old: typeof data) => ({ users: old.users.filter((x) => x.id !== u.id) })]],
    invalidate: [["users"], ["directory"]],
    success: (r) => r.message,
  });

  const setActive = useOptimistic({
    mutationFn: ({ user, active }: { user: User; active: boolean }) =>
      call(
        active
          ? api.profiles[":id"].reactivate.$post({ param: { id: String(user.id) } })
          : api.profiles[":id"].deactivate.$post({ param: { id: String(user.id) } }),
      ),
    invalidate: [["users"], ["directory"]],
    success: (r) => r.message,
  });

  return (
    <>
      <PageHeader
        title="Users"
        subtitle="Everyone signs in with the Google account you assign here."
        actions={
          <Button onClick={() => setAdding(true)}>
            <Plus /> Add user
          </Button>
        }
      />
      <Panel>
        <AnimatedList className="divide-y divide-line">
          {data.users.map((u) => (
            <ListItem key={u.id} className="flex min-w-0 items-center gap-3 px-4 py-3">
              <Avatar name={u.name} id={u.id} />
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="truncate font-bold">{u.name}</span>
                  {u.id === me.id && <Badge>You</Badge>}
                  {u.roles.map((r) => (
                    <Badge key={r.id} tone={ROLE_TONES[u.role as Role]}>
                      {r.name}
                    </Badge>
                  ))}
                  {u.deactivatedAt && <Badge tone="danger">Deactivated</Badge>}
                </div>
                <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-[13px] text-soft">
                  <span className="truncate">{u.email ?? "No Google email yet"}</span>
                  <span className="inline-flex items-center gap-1 text-faint">
                    {u.linked ? <Link2 className="size-3.5" /> : <Link2Off className="size-3.5" />}
                    {u.linked ? "Google linked" : "Not signed in yet"}
                  </span>
                  {u.lastLoginAt && <span className="text-faint">Last sign-in {timeAgo(u.lastLoginAt)}</span>}
                </div>
              </div>
              <Menu>
                <MenuTrigger asChild>
                  <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${u.name}`}>
                    <MoreHorizontal />
                  </Button>
                </MenuTrigger>
                <MenuContent>
                  <MenuItem onSelect={() => navigate({ to: "/profile/$id", params: { id: String(u.id) } })}>
                    <UserRound /> View profile
                  </MenuItem>
                  <MenuItem onSelect={() => setRolesFor(u)}>
                    <ShieldCheck /> Change roles
                  </MenuItem>
                  <MenuItem onSelect={() => setEditing(u)}>
                    <Pencil /> Change Google email
                  </MenuItem>
                  {u.id !== me.id && (
                    <>
                      <MenuSeparator />
                      <MenuItem
                        onSelect={async () => {
                          if (u.deactivatedAt) return setActive.mutate({ user: u, active: true });
                          const ok = await confirmAction({
                            title: `Deactivate ${u.name}?`,
                            description:
                              "They are signed out everywhere and cannot sign in. Their leads, tasks and messages are kept, and you can reactivate them later.",
                            confirmLabel: "Deactivate",
                            danger: true,
                          });
                          if (ok) setActive.mutate({ user: u, active: false });
                        }}
                      >
                        {u.deactivatedAt ? <UserCheck /> : <UserX />}
                        {u.deactivatedAt ? "Reactivate" : "Deactivate"}
                      </MenuItem>
                      <MenuItem
                        danger
                        onSelect={async () => {
                          const ok = await confirmAction({
                            title: `Remove ${u.name}?`,
                            description:
                              "Their leads are kept but become unassigned. Projects they manage move to you. This cannot be undone.",
                            confirmLabel: "Remove user",
                            danger: true,
                          });
                          if (ok) remove.mutate(u);
                        }}
                      >
                        <Trash2 /> Remove user
                      </MenuItem>
                    </>
                  )}
                </MenuContent>
              </Menu>
            </ListItem>
          ))}
        </AnimatedList>
      </Panel>
      <AddUserDialog open={adding} onOpenChange={setAdding} />
      <EmailDialog user={editing} onClose={() => setEditing(null)} />
      {rolesFor && <RolesDialog user={rolesFor} onClose={() => setRolesFor(null)} />}
    </>
  );
}

function useRoleSet(initial: number[] = []) {
  const [set, setSet] = useState<ReadonlySet<number>>(new Set(initial));
  const toggle = (id: number) =>
    setSet((old) => {
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return [set, toggle, setSet] as const;
}

/** Give a person one or more roles; what they can open is the roles added together. */
function RolesDialog({ user, onClose }: { user: User; onClose: () => void }) {
  const [picked, toggle] = useRoleSet(user.roles.map((r) => r.id));
  const save = useOptimistic({
    mutationFn: () =>
      call(api.roles.users[":id"].$put({ param: { id: String(user.id) }, json: { roleIds: [...picked] } })),
    invalidate: [["users"], ["directory"], ["roles"], ["me"], ["profile", String(user.id)]],
    success: (r) => r.message,
    onSuccess: onClose,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={`Roles for ${user.name}`}
        description="They can open everything any of their roles includes."
      >
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <RolePicker selected={picked} onToggle={toggle} />
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending} disabled={!picked.size}>
              Save roles
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AddUserDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const [form, setForm] = useState({ name: "", email: "" });
  const [picked, toggle, setPicked] = useRoleSet();
  const add = useOptimistic({
    mutationFn: () => call(api.users.$post({ json: { ...form, roleIds: [...picked] } })),
    invalidate: [["users"], ["directory"], ["roles"]],
    success: (r) => r.message,
    onSuccess: () => {
      onOpenChange(false);
      setForm({ name: "", email: "" });
      setPicked(new Set());
    },
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Add user" description="They can sign in once Google confirms this email.">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate();
          }}
        >
          <Field label="Name" required>
            {(p) => (
              <Input
                {...p}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                required
              />
            )}
          </Field>
          <Field label="Google account email" required>
            {(p) => (
              <Input
                {...p}
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                required
              />
            )}
          </Field>
          <div className="grid gap-1.5">
            <p className="text-[13px] font-semibold text-ink">
              Roles <span className="tabular font-normal text-soft">· {picked.size} chosen</span>
            </p>
            <RolePicker selected={picked} onToggle={toggle} />
          </div>
          <DialogFooter>
            <Button variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={add.isPending} disabled={!picked.size}>
              Add user
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EmailDialog({ user, onClose }: { user: User | null; onClose: () => void }) {
  const [email, setEmail] = useState("");
  const save = useOptimistic({
    mutationFn: () => call(api.users[":id"].$patch({ param: { id: String(user!.id) }, json: { email } })),
    invalidate: [["users"]],
    success: (r) => r.message,
    onSuccess: onClose,
  });
  return (
    <Dialog open={!!user} onOpenChange={(o) => !o && onClose()}>
      {user && (
        <DialogContent
          title={`Google email for ${user.name}`}
          description="Changing it unlinks their current Google account; they link the new one at next sign-in."
          onOpenAutoFocus={() => setEmail(user.email ?? "")}
        >
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate();
            }}
          >
            <Field label="Google account email" required>
              {(p) => (
                <Input
                  {...p}
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  autoFocus
                />
              )}
            </Field>
            <DialogFooter>
              <Button variant="secondary" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" loading={save.isPending}>
                Save email
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      )}
    </Dialog>
  );
}
