import {
  ACCESS_LEVELS,
  MODULE_REQUIRES,
  MODULES,
  type ModuleKey,
  PERMISSIONS,
  type PermissionKey,
  REACH_LABELS,
  REACHES,
  type Reach,
  ROLE_TEMPLATES,
  withRequiredModules,
} from "@crm/shared/access";
import type { Role } from "@crm/shared/enums";
import { queryOptions, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Check, Copy, Lock, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Badge, Panel } from "@/components/ui/display";
import { Checkbox, Field, Input, Select } from "@/components/ui/field";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { api, call } from "@/lib/api";
import { meQuery } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import { cn } from "@/lib/utils";

const fetchRoles = () => call(api.roles.$get());
export const ROLES_KEY = ["roles"] as const;
export const rolesQuery = queryOptions({ queryKey: ROLES_KEY, queryFn: fetchRoles, staleTime: 30_000 });
export type RoleItem = Awaited<ReturnType<typeof fetchRoles>>["roles"][number];

const levelLabel = (level: Role) => ACCESS_LEVELS.find((l) => l.key === level)?.label ?? level;
const LEVEL_TONES: Record<Role, "neutral" | "warning" | "accent"> = {
  telecaller: "neutral",
  field_sales: "warning",
  manager: "accent",
};

type Draft = {
  id: number | null;
  name: string;
  description: string;
  level: Role;
  modules: ModuleKey[];
  reach: Reach;
  permissions: PermissionKey[];
};

export function RolesPage() {
  const { data } = useSuspenseQuery(rolesQuery);
  const [draft, setDraft] = useState<Draft | null>(null);
  const presets = data.roles.filter((r) => r.preset);
  const custom = data.roles.filter((r) => !r.preset);

  const remove = useOptimistic({
    mutationFn: (r: RoleItem) => call(api.roles[":id"].$delete({ param: { id: String(r.id) } })),
    invalidate: [[...ROLES_KEY]],
    success: (r) => r.message,
  });

  const blank: Draft = {
    id: null,
    name: "",
    description: "",
    level: "telecaller",
    modules: ["dashboard", "chat"],
    reach: "own",
    permissions: [],
  };
  const copyOf = (r: RoleItem): Draft => ({
    id: null,
    name: `${r.name} (copy)`,
    description: r.description,
    level: r.level,
    modules: r.modules,
    reach: r.reach,
    permissions: r.permissions,
  });

  return (
    <>
      <PageHeader
        title="Roles"
        subtitle="A role switches on parts of the app. Give a person one or more roles on the Users page."
        actions={
          <Button onClick={() => setDraft(blank)}>
            <Plus /> New role
          </Button>
        }
      />
      <div className="grid gap-4">
        <RoleTable
          title="Custom roles"
          empty="No custom roles yet. Create one, or duplicate a preset and change it."
          roles={custom}
          onEdit={(r) => setDraft({ ...r, modules: r.modules })}
          onCopy={(r) => setDraft(copyOf(r))}
          onDelete={async (r) => {
            const ok = await confirmAction({
              title: `Delete the role "${r.name}"?`,
              description: "This cannot be undone.",
              confirmLabel: "Delete role",
              danger: true,
            });
            if (ok) remove.mutate(r);
          }}
        />
        <RoleTable
          title="Preset roles"
          description="Ready-made roles. They can't be changed; duplicate one to adjust it."
          roles={presets}
          onCopy={(r) => setDraft(copyOf(r))}
        />
      </div>
      {draft && <RoleDialog draft={draft} onClose={() => setDraft(null)} />}
    </>
  );
}

function RoleTable({
  title,
  description,
  empty,
  roles,
  onEdit,
  onCopy,
  onDelete,
}: {
  title: string;
  description?: string;
  empty?: string;
  roles: RoleItem[];
  onEdit?: (r: RoleItem) => void;
  onCopy: (r: RoleItem) => void;
  onDelete?: (r: RoleItem) => void;
}) {
  return (
    <Panel className="overflow-hidden">
      <div className="border-b border-line px-4 py-3">
        <h2 className="text-[15px] font-bold">{title}</h2>
        {description && <p className="text-[13px] text-soft">{description}</p>}
      </div>
      {roles.length === 0 ? (
        <p className="px-4 py-6 text-center text-[13.5px] text-soft">{empty}</p>
      ) : (
        <ul className="divide-y divide-line">
          {roles.map((r) => (
            <li key={r.id} className="flex min-w-0 items-start gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="min-w-0 truncate font-bold">{r.name}</span>
                  {r.preset && (
                    <Badge>
                      <Lock className="size-3" aria-hidden /> Preset
                    </Badge>
                  )}
                  {(r.level !== "telecaller" || r.reach === "own") && (
                    <Badge tone={LEVEL_TONES[r.level]}>{levelLabel(r.level)}</Badge>
                  )}
                  {r.level !== "manager" && r.reach !== "own" && (
                    <Badge tone="violet">Sees {REACH_LABELS[r.reach].toLowerCase()}</Badge>
                  )}
                  <span className="tabular text-[12.5px] text-faint">
                    {r.userCount} {r.userCount === 1 ? "person" : "people"}
                  </span>
                </div>
                {r.description && <p className="mt-0.5 text-[13px] text-soft">{r.description}</p>}
                <ul className="mt-2 flex min-w-0 flex-wrap gap-1.5" aria-label={`Modules in ${r.name}`}>
                  {MODULES.filter((m) => r.modules.includes(m.key)).map((m) => (
                    <li
                      key={m.key}
                      className="rounded-full border border-line bg-panel-tint px-2 py-0.5 text-[12px] text-soft"
                    >
                      {m.label}
                    </li>
                  ))}
                </ul>
              </div>
              <Menu>
                <MenuTrigger asChild>
                  <Button variant="ghost" size="icon" aria-label={`Actions for ${r.name}`}>
                    <MoreHorizontal />
                  </Button>
                </MenuTrigger>
                <MenuContent>
                  {onEdit && (
                    <MenuItem onSelect={() => onEdit(r)}>
                      <Pencil /> Edit
                    </MenuItem>
                  )}
                  <MenuItem onSelect={() => onCopy(r)}>
                    <Copy /> Duplicate
                  </MenuItem>
                  {onDelete && (
                    <>
                      <MenuSeparator />
                      <MenuItem danger onSelect={() => onDelete(r)}>
                        <Trash2 /> Delete
                      </MenuItem>
                    </>
                  )}
                </MenuContent>
              </Menu>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function RoleDialog({ draft, onClose }: { draft: Draft; onClose: () => void }) {
  const [form, setForm] = useState(draft);
  const [error, setError] = useState<string | null>(null);
  const chosen = new Set(form.modules);
  // Modules that are on because another chosen module needs them.
  const needed = new Set(
    form.modules.flatMap((m) => MODULE_REQUIRES[m] ?? []).flatMap((m) => [m, ...(MODULE_REQUIRES[m] ?? [])]),
  );
  const fieldBlocked = form.level === "telecaller";

  const toggle = (key: ModuleKey) => {
    const next = new Set(chosen);
    if (!next.delete(key)) next.add(key);
    setForm({ ...form, modules: withRequiredModules(next) });
    setError(null);
  };
  const { data: me } = useSuspenseQuery(meQuery);
  const available = MODULES.filter((m) => me.company.modules.includes(m.key));

  const save = useOptimistic({
    mutationFn: () => {
      const json = {
        name: form.name,
        description: form.description,
        level: form.level,
        modules: form.modules,
        reach: form.reach,
        permissions: form.permissions,
      };
      return form.id
        ? call(api.roles[":id"].$patch({ param: { id: String(form.id) }, json }))
        : call(api.roles.$post({ json }));
    },
    invalidate: [[...ROLES_KEY], ["users"], ["me"]],
    success: (r) => r.message,
    onSuccess: onClose,
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={form.id ? "Edit role" : "New role"} size="lg">
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (!form.name.trim()) return setError("Enter a role name.");
            if (!form.modules.length) return setError("Choose at least one module.");
            save.mutate(undefined);
          }}
        >
          {!form.id && (
            <Field label="Start from" hint="Fills in the rest; change anything you like.">
              {(p) => (
                <Select
                  {...p}
                  defaultValue=""
                  placeholder="An empty role"
                  onChange={(e) => {
                    const t = ROLE_TEMPLATES.find((x) => x.name === e.target.value);
                    if (!t) return;
                    setForm({
                      ...form,
                      ...t,
                      level: "telecaller",
                      modules: withRequiredModules(
                        t.modules.filter((m) => available.some((a) => a.key === m)),
                      ),
                    });
                    setError(null);
                  }}
                  options={ROLE_TEMPLATES.map((t) => ({
                    value: t.name,
                    label: `${t.name}: ${REACH_LABELS[t.reach].toLowerCase()}`,
                  }))}
                />
              )}
            </Field>
          )}
          <div className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-[repeat(2,minmax(0,1fr))]">
            <Field label="Role name" required error={error === "Enter a role name." ? error : null}>
              {(p) => (
                <Input
                  {...p}
                  value={form.name}
                  maxLength={60}
                  onChange={(e) => {
                    setForm({ ...form, name: e.target.value });
                    setError(null);
                  }}
                  placeholder="For example: Developer"
                  autoFocus
                />
              )}
            </Field>
            <Field label="Data access" hint={ACCESS_LEVELS.find((l) => l.key === form.level)?.description}>
              {(p) => (
                <Select
                  {...p}
                  value={form.level}
                  onChange={(e) => {
                    const level = e.target.value as Role;
                    setForm({
                      ...form,
                      level,
                      // Field Sales cannot stay on without a field level.
                      modules:
                        level === "telecaller"
                          ? form.modules.filter((m) => m !== "field_visits")
                          : form.modules,
                    });
                  }}
                  options={ACCESS_LEVELS.filter(
                    (l) =>
                      l.key !== "field_sales" ||
                      form.level === "field_sales" ||
                      available.some((m) => m.key === "field_visits"),
                  ).map((l) => ({ value: l.key, label: l.label }))}
                />
              )}
            </Field>
          </div>
          <Field label="Description">
            {(p) => (
              <Input
                {...p}
                value={form.description}
                maxLength={200}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                placeholder="What this role is for"
              />
            )}
          </Field>

          {form.level !== "manager" && (
            <fieldset className="grid min-w-0 gap-1">
              <legend className="mb-1 text-[13px] font-semibold text-ink">Other people</legend>
              <Field
                label="Whose records it opens"
                hint={
                  form.reach === "team"
                    ? "Everyone who reports to them, and everyone who reports to those."
                    : form.reach === "branch" || form.reach === "region"
                      ? "Uses the branch set on the Users page, and any others they look after."
                      : "Applies to attendance, team work, tasks, leads and the activity log."
                }
              >
                {(p) => (
                  <Select
                    {...p}
                    value={form.reach}
                    onChange={(e) => setForm({ ...form, reach: e.target.value as Reach })}
                    options={REACHES.map((r) => ({ value: r, label: REACH_LABELS[r] }))}
                  />
                )}
              </Field>
              {form.reach !== "own" && (
                <div className="mt-2 grid gap-1">
                  {PERMISSIONS.map((perm) => {
                    const missing = perm.module !== null && !chosen.has(perm.module);
                    return (
                      <div key={perm.key}>
                        <Checkbox
                          label={perm.label}
                          disabled={missing}
                          checked={!missing && form.permissions.includes(perm.key)}
                          onChange={(e) =>
                            setForm({
                              ...form,
                              permissions: e.target.checked
                                ? [...form.permissions, perm.key]
                                : form.permissions.filter((k) => k !== perm.key),
                            })
                          }
                        />
                        <p className="-mt-1 pl-7 text-[12px] text-soft">
                          {missing ? "Turn on Attendance first." : perm.hint}
                        </p>
                      </div>
                    );
                  })}
                </div>
              )}
            </fieldset>
          )}
          <fieldset className="grid min-w-0 gap-3">
            <legend className="mb-1 text-[13px] font-semibold text-ink">
              Modules <span className="tabular font-normal text-soft">· {form.modules.length} on</span>
            </legend>
            <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-[repeat(2,minmax(0,1fr))]">
              {[...new Set(available.map((m) => m.group))].map((group) => (
                <div key={group} className="min-w-0 rounded-control border border-line">
                  <p className="border-b border-line bg-panel-tint px-3 py-1.5 text-[12px] font-bold uppercase tracking-wide text-faint">
                    {group}
                  </p>
                  {available
                    .filter((m) => m.group === group)
                    .map((m) => {
                      const locked = needed.has(m.key);
                      const blocked = m.key === "field_visits" && fieldBlocked;
                      return (
                        <label
                          key={m.key}
                          className={cn(
                            "flex min-h-11 min-w-0 items-center gap-3 border-b border-line px-3 py-1.5 last:border-b-0",
                            locked || blocked ? "cursor-not-allowed" : "cursor-pointer hover:bg-panel-tint",
                          )}
                        >
                          <Checkbox
                            checked={chosen.has(m.key)}
                            disabled={locked || blocked}
                            onChange={() => toggle(m.key)}
                          />
                          <span className="min-w-0 flex-1">
                            <span className={cn("block text-[14px]", blocked && "text-faint")}>
                              {m.label}
                            </span>
                            {locked && (
                              <span className="block text-[12px] text-soft">
                                Needed by another module you chose
                              </span>
                            )}
                            {blocked && (
                              <span className="block text-[12px] text-soft">
                                Needs a field or manager data access
                              </span>
                            )}
                          </span>
                        </label>
                      );
                    })}
                </div>
              ))}
            </div>
            <p className="text-[12.5px] text-soft">
              Roles, branches and company settings always belong to the Manager data access.
            </p>
            {error === "Choose at least one module." && (
              <p className="text-[12.5px] font-medium text-danger" role="alert">
                {error}
              </p>
            )}
          </fieldset>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending}>
              {form.id ? "Save role" : "Create role"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A checklist of roles, for giving a person one or more. */
export function RolePicker({
  selected,
  onToggle,
}: {
  selected: ReadonlySet<number>;
  onToggle: (id: number) => void;
}) {
  const { data } = useQuery(rolesQuery);
  if (!data) return <p className="py-4 text-center text-[13.5px] text-soft">Loading roles…</p>;
  return (
    <fieldset className="max-h-72 min-w-0 overflow-y-auto overscroll-contain rounded-control border border-line">
      <legend className="sr-only">Roles</legend>
      {data.roles.map((r) => (
        <label
          key={r.id}
          className="flex min-h-12 min-w-0 cursor-pointer items-center gap-3 border-b border-line px-3 py-1.5 last:border-b-0 hover:bg-panel-tint"
        >
          <Checkbox checked={selected.has(r.id)} onChange={() => onToggle(r.id)} />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 flex-wrap items-center gap-x-2">
              <span className="truncate text-[14px] font-semibold">{r.name}</span>
              {r.level !== "telecaller" && <Badge tone={LEVEL_TONES[r.level]}>{levelLabel(r.level)}</Badge>}
              {r.level !== "manager" && r.reach !== "own" && (
                <Badge tone="violet">Sees {REACH_LABELS[r.reach].toLowerCase()}</Badge>
              )}
            </span>
            <span className="block truncate text-[12px] text-soft">
              {r.description || `${r.modules.length} modules`}
            </span>
          </span>
          {selected.has(r.id) && <Check className="size-4 shrink-0 text-accent" aria-hidden />}
        </label>
      ))}
    </fieldset>
  );
}
