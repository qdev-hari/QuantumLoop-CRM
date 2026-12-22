// People: where they work, who they report to, their roles and how they sign in. Managers see everyone;
// others with "Add and manage people" see the people they look after (the server decides who).
import type { Role } from "@crm/shared/enums";
import { timeAgo } from "@crm/shared/time";
import { queryOptions, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  KeyRound,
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
import { useDeferredValue, useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { AnimatedList, ListItem } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Avatar, Badge, EmptyState, Panel } from "@/components/ui/display";
import { Field, Input, Select } from "@/components/ui/field";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { branchesQuery } from "@/features/branches/branches-page";
import { RolePicker } from "@/features/roles/roles-page";
import { api, call } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import { plural } from "@/lib/utils";
import { PersonDialog, TemporaryPassword, type TemporaryPasswordInfo, useRoleSet } from "./person-dialog";

const fetchUsers = () => call(api.users.$get());
export const usersQuery = queryOptions({ queryKey: ["users"], queryFn: fetchUsers });
export type User = Awaited<ReturnType<typeof fetchUsers>>["users"][number];

const ROLE_TONES: Record<Role, "accent" | "success" | "warning"> = {
  manager: "accent",
  telecaller: "success",
  field_sales: "warning",
};

function signInLabel(u: User) {
  if (u.linked) return "Google linked";
  if (u.passwordWaiting) return "Temporary password given";
  if (u.hasPassword) return "Signs in with a password";
  return "Not signed in yet";
}

export function UsersPage() {
  const { data } = useSuspenseQuery(usersQuery);
  const { data: places } = useQuery(branchesQuery);
  const me = useMe();
  const navigate = useNavigate();
  const [editing, setEditing] = useState<User | "new" | null>(null);
  const [rolesFor, setRolesFor] = useState<User | null>(null);
  const [leaving, setLeaving] = useState<User | null>(null);
  const [password, setPassword] = useState<TemporaryPasswordInfo | null>(null);
  const [text, setText] = useState("");
  const [branch, setBranch] = useState("");
  const [status, setStatus] = useState("active");
  const search = useDeferredValue(text.trim().toLowerCase());
  const branches = places?.branches ?? [];
  const branchName = (id: number | null) => branches.find((b) => b.id === id)?.name;
  const nameOf = new Map(data.users.map((u) => [u.id, u.name]));

  const shown = data.users.filter(
    (u) =>
      (status === "all" || (status === "active") === !u.deactivatedAt) &&
      (!branch || (branch === "none" ? !u.branchId : u.branchId === Number(branch))) &&
      (!search || [u.name, u.email, u.phone, u.employeeCode].some((x) => x?.toLowerCase().includes(search))),
  );

  const refresh = [["users"], ["directory"], ["branches"]];
  const remove = useOptimistic({
    mutationFn: (u: User) => call(api.users[":id"].$delete({ param: { id: String(u.id) } })),
    invalidate: refresh,
    success: (r) => r.message,
  });
  const reactivate = useOptimistic({
    mutationFn: (u: User) => call(api.profiles[":id"].reactivate.$post({ param: { id: String(u.id) } })),
    invalidate: refresh,
    success: (r) => r.message,
  });
  const givePassword = useOptimistic({
    mutationFn: (u: User) => call(api.users[":id"].password.$post({ param: { id: String(u.id) } })),
    invalidate: [["users"]],
    onSuccess: (r, u) =>
      setPassword({ name: u.name, password: r.temporaryPassword, days: r.days, signInWith: r.signInWith }),
  });
  const removePassword = useOptimistic({
    mutationFn: (u: User) => call(api.users[":id"].password.$delete({ param: { id: String(u.id) } })),
    invalidate: [["users"]],
    success: (r) => r.message,
  });

  return (
    <>
      <PageHeader
        title="Users"
        subtitle={
          me.role === "manager"
            ? "Everyone in the company, and how they sign in."
            : "The people you look after, and how they sign in."
        }
        actions={
          <Button onClick={() => setEditing("new")}>
            <Plus /> Add user
          </Button>
        }
      />
      <div className="mb-3 grid grid-cols-[minmax(0,1fr)] gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <Input
          type="search"
          aria-label="Search people"
          placeholder="Name, employee ID, phone or email"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        {branches.length > 0 ? (
          <Select
            aria-label="Branch"
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
            placeholder="All branches"
            options={[
              ...branches.map((b) => ({ value: String(b.id), label: b.name })),
              { value: "none", label: "No branch" },
            ]}
          />
        ) : null}
        <Select
          aria-label="Status"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          options={[
            { value: "active", label: "Active" },
            { value: "inactive", label: "Suspended or left" },
            { value: "all", label: "Everyone" },
          ]}
        />
      </div>
      <Panel>
        {shown.length === 0 && <EmptyState icon={<UserRound />} title="Nobody matches" />}
        <AnimatedList className="divide-y divide-line">
          {shown.map((u) => (
            <ListItem key={u.id} className="flex min-w-0 items-center gap-3 px-4 py-3">
              <Avatar name={u.name} id={u.id} />
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="truncate font-bold">{u.name}</span>
                  {u.employeeCode && <span className="tabular text-[13px] text-faint">{u.employeeCode}</span>}
                  {u.id === me.id && <Badge>You</Badge>}
                  {u.roles.map((r) => (
                    <Badge key={r.id} tone={ROLE_TONES[u.role as Role]}>
                      {r.name}
                    </Badge>
                  ))}
                  {u.deactivatedAt && (
                    <Badge tone="danger">
                      {u.inactiveKind === "suspended" ? "Suspended" : "Deactivated"}
                    </Badge>
                  )}
                </div>
                <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-[13px] text-soft">
                  {u.branchId && (
                    <span className="truncate">
                      {branchName(u.branchId)}
                      {u.alsoBranches.length > 0 &&
                        ` + ${plural(u.alsoBranches.length, "branch", "branches")}`}
                    </span>
                  )}
                  {u.reportsTo && nameOf.has(u.reportsTo) && (
                    <span className="truncate">Reports to {nameOf.get(u.reportsTo)}</span>
                  )}
                  <span className="truncate">{u.email ?? u.phone ?? "No email or phone"}</span>
                  <span className="inline-flex items-center gap-1 text-faint">
                    {u.linked ? (
                      <Link2 className="size-3.5" />
                    ) : u.hasPassword ? (
                      <KeyRound className="size-3.5" />
                    ) : (
                      <Link2Off className="size-3.5" />
                    )}
                    {signInLabel(u)}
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
                  {(me.role === "manager" || u.id !== me.id) && (
                    <>
                      <MenuItem onSelect={() => setEditing(u)}>
                        <Pencil /> Edit
                      </MenuItem>
                      <MenuItem onSelect={() => setRolesFor(u)}>
                        <ShieldCheck /> Change roles
                      </MenuItem>
                    </>
                  )}
                  {u.id !== me.id && (
                    <>
                      {!u.deactivatedAt && (
                        <MenuItem
                          onSelect={async () => {
                            const ok = await confirmAction({
                              title: `${u.hasPassword ? "Reset" : "Give"} ${u.name} a password?`,
                              description:
                                "You get a temporary password to pass on. They are signed out everywhere and choose their own password when they sign in with it.",
                              confirmLabel: "Make a password",
                            });
                            if (ok) givePassword.mutate(u);
                          }}
                        >
                          <KeyRound /> {u.hasPassword ? "Reset password" : "Give a password"}
                        </MenuItem>
                      )}
                      {u.hasPassword && u.email && (
                        <MenuItem onSelect={() => removePassword.mutate(u)}>
                          <Link2 /> Google sign-in only
                        </MenuItem>
                      )}
                      <MenuSeparator />
                      <MenuItem onSelect={() => (u.deactivatedAt ? reactivate.mutate(u) : setLeaving(u))}>
                        {u.deactivatedAt ? <UserCheck /> : <UserX />}
                        {u.deactivatedAt ? "Reactivate" : "Suspend or deactivate"}
                      </MenuItem>
                      {me.role === "manager" && (
                        <MenuItem
                          danger
                          onSelect={async () => {
                            const ok = await confirmAction({
                              title: `Remove ${u.name}?`,
                              description: me.modules.includes("cases")
                                ? "Their attendance and daily summaries are deleted too, and projects they manage move to you. Someone with cases, visits or payments in their name cannot be removed: deactivate them instead. This cannot be undone."
                                : "Their attendance and daily summaries are deleted too. Their leads are kept but become unassigned, and projects they manage move to you. This cannot be undone. To keep their history, deactivate them instead.",
                              confirmLabel: "Remove user",
                              danger: true,
                            });
                            if (ok) remove.mutate(u);
                          }}
                        >
                          <Trash2 /> Remove user
                        </MenuItem>
                      )}
                    </>
                  )}
                </MenuContent>
              </Menu>
            </ListItem>
          ))}
        </AnimatedList>
      </Panel>
      {editing && (
        <PersonDialog
          user={editing === "new" ? null : editing}
          people={data.users}
          branches={branches}
          onClose={() => setEditing(null)}
          onPassword={setPassword}
        />
      )}
      {rolesFor && <RolesDialog user={rolesFor} onClose={() => setRolesFor(null)} />}
      {leaving && <LeaveDialog user={leaving} refresh={refresh} onClose={() => setLeaving(null)} />}
      {password && <TemporaryPassword info={password} onClose={() => setPassword(null)} />}
    </>
  );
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

function LeaveDialog({ user, refresh, onClose }: { user: User; refresh: string[][]; onClose: () => void }) {
  const [kind, setKind] = useState("suspended");
  const [reason, setReason] = useState("");
  const save = useOptimistic({
    mutationFn: () =>
      call(
        api.profiles[":id"].deactivate.$post(
          { param: { id: String(user.id) } },
          {
            init: {
              body: JSON.stringify({ suspended: kind === "suspended", reason }),
              headers: { "content-type": "application/json" },
            },
          },
        ),
      ),
    invalidate: refresh,
    success: (r) => r.message,
    onSuccess: onClose,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={`Stop ${user.name} signing in?`}
        description="They are signed out everywhere at once. Everything they did is kept, and you can undo this."
        size="sm"
      >
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <Field label="Why">
            {(p) => (
              <Select
                {...p}
                value={kind}
                onChange={(e) => setKind(e.target.value)}
                options={[
                  { value: "suspended", label: "Suspended, may come back" },
                  { value: "left", label: "Has left the company" },
                ]}
              />
            )}
          </Field>
          <Field label="Reason" hint="Kept in the activity log.">
            {(p) => (
              <Input
                {...p}
                value={reason}
                maxLength={500}
                onChange={(e) => setReason(e.target.value)}
                placeholder="For example: lost phone"
              />
            )}
          </Field>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="danger" loading={save.isPending}>
              {kind === "suspended" ? "Suspend" : "Deactivate"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
