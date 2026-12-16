import { Copy } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Checkbox, Field, FormGrid, Input, Select } from "@/components/ui/field";
import type { Branch } from "@/features/branches/branches-page";
import { RolePicker } from "@/features/roles/roles-page";
import { ApiError, api, call, errorMessage } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import type { User } from "./users-page";

export type TemporaryPasswordInfo = { name: string; password: string; days: number; signInWith: string[] };

export function useRoleSet(initial: number[] = []) {
  const [set, setSet] = useState<ReadonlySet<number>>(new Set(initial));
  const toggle = (id: number) =>
    setSet((old) => {
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return [set, toggle] as const;
}

/** Add someone, or change where they work and what they sign in with. */
export function PersonDialog({
  user,
  people,
  branches,
  onClose,
  onPassword,
}: {
  user: User | null;
  people: User[];
  branches: Branch[];
  onClose: () => void;
  onPassword: (info: TemporaryPasswordInfo) => void;
}) {
  const me = useMe();
  const manager = me.role === "manager";
  const [form, setForm] = useState({
    name: user?.name ?? "",
    email: user?.email ?? "",
    phone: user?.phone ?? "",
    employeeCode: user?.employeeCode ?? "",
    // Someone who looks after one branch adds people to it.
    branchId: String(user ? (user.branchId ?? "") : manager ? "" : (me.branchIds[0] ?? "")),
    reportsTo: String(user ? (user.reportsTo ?? "") : manager ? "" : me.id),
    territory: user?.territory ?? "",
    password: false,
  });
  const [also, setAlso] = useState<number[]>(user?.alsoBranches ?? []);
  const [picked, toggle] = useRoleSet();
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const id = (s: string) => (s ? Number(s) : null);

  const save = useOptimistic({
    mutationFn: async () => {
      const { password, branchId, reportsTo, ...rest } = form;
      const json = {
        ...rest,
        branchId: id(branchId),
        reportsTo: id(reportsTo),
        ...(manager ? { alsoBranches: also } : {}),
      };
      if (user) {
        // An email that was and stays empty is left out: it can be added, never cleared.
        const { email, ...others } = json;
        const sent = email || user.email ? json : others;
        return call(api.users[":id"].$patch({ param: { id: String(user.id) }, json: sent }));
      }
      const r = await call(api.users.$post({ json: { ...json, password, roleIds: [...picked] } }));
      if (r.temporaryPassword)
        onPassword({
          name: form.name,
          password: r.temporaryPassword,
          days: 7,
          signInWith: [form.employeeCode, form.phone, form.email].filter(Boolean),
        });
      return r;
    },
    invalidate: [
      ["users"],
      ["directory"],
      ["roles"],
      ["branches"],
      ...(user ? [["profile", String(user.id)]] : []),
    ],
    success: (r) => r.message,
    onSuccess: onClose,
    silent: true,
  });
  const fields = save.error instanceof ApiError ? (save.error.fields ?? {}) : {};
  const open = branches.filter((b) => !b.closed || b.id === user?.branchId);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={user ? `Edit ${user.name}` : "Add user"} size="lg">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <FormGrid className="items-start">
            <Field label="Name" error={fields.name} required>
              {(p) => (
                <Input
                  {...p}
                  value={form.name}
                  maxLength={120}
                  onChange={(e) => set({ name: e.target.value })}
                  autoFocus
                  required
                />
              )}
            </Field>
            <Field label="Employee ID" error={fields.employeeCode}>
              {(p) => (
                <Input
                  {...p}
                  value={form.employeeCode}
                  maxLength={40}
                  onChange={(e) => set({ employeeCode: e.target.value })}
                />
              )}
            </Field>
            <Field label="Phone" error={fields.phone}>
              {(p) => (
                <Input
                  {...p}
                  type="tel"
                  value={form.phone}
                  maxLength={30}
                  onChange={(e) => set({ phone: e.target.value })}
                />
              )}
            </Field>
            <Field
              label="Google account email"
              hint={
                user?.linked
                  ? "Changing it unlinks their current Google account."
                  : "Leave blank if they will use a password."
              }
              error={fields.email}
              required={!form.password && !user?.hasPassword}
            >
              {(p) => (
                <Input
                  {...p}
                  type="email"
                  value={form.email}
                  onChange={(e) => set({ email: e.target.value })}
                  required={!form.password && !user?.hasPassword}
                />
              )}
            </Field>
            {branches.length > 0 && (
              <Field label="Branch" error={fields.branchId}>
                {(p) => (
                  <Select
                    {...p}
                    value={form.branchId}
                    onChange={(e) => set({ branchId: e.target.value })}
                    placeholder="No branch"
                    options={open.map((b) => ({
                      value: String(b.id),
                      label: b.region ? `${b.name} (${b.region})` : b.name,
                    }))}
                  />
                )}
              </Field>
            )}
            <Field label="Reports to" error={fields.reportsTo}>
              {(p) => (
                <Select
                  {...p}
                  value={form.reportsTo}
                  onChange={(e) => set({ reportsTo: e.target.value })}
                  placeholder="Nobody"
                  options={people
                    .filter((x) => x.id !== user?.id && (!x.deactivatedAt || x.id === user?.reportsTo))
                    .map((x) => ({ value: String(x.id), label: x.name }))}
                />
              )}
            </Field>
            <Field label="Territory" hint="The area they cover.">
              {(p) => (
                <Input
                  {...p}
                  value={form.territory}
                  maxLength={200}
                  onChange={(e) => set({ territory: e.target.value })}
                />
              )}
            </Field>
          </FormGrid>

          {manager && branches.length > 1 && (
            <fieldset className="min-w-0">
              <legend className="text-[13px] font-semibold text-soft">Also looks after</legend>
              <p className="text-[12.5px] text-faint">
                For someone whose role reaches “their branch” or “their region”, these branches count too.
              </p>
              <div className="mt-1 flex flex-wrap gap-x-5">
                {open
                  .filter((b) => String(b.id) !== form.branchId)
                  .map((b) => (
                    <Checkbox
                      key={b.id}
                      label={b.name}
                      checked={also.includes(b.id)}
                      onChange={(e) =>
                        setAlso(e.target.checked ? [...also, b.id] : also.filter((x) => x !== b.id))
                      }
                    />
                  ))}
              </div>
            </fieldset>
          )}

          {!user && (
            <>
              <Checkbox
                label="Give them a password, to sign in with their employee ID or phone"
                checked={form.password}
                onChange={(e) => set({ password: e.target.checked })}
              />
              <div className="grid gap-1.5">
                <p className="text-[13px] font-semibold text-ink">
                  Roles <span className="tabular font-normal text-soft">· {picked.size} chosen</span>
                </p>
                <RolePicker selected={picked} onToggle={toggle} />
              </div>
            </>
          )}
          {save.isError && (
            <p className="text-[13px] font-semibold text-danger" role="alert">
              {errorMessage(save.error)}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending} disabled={!user && !picked.size}>
              {user ? "Save" : "Add user"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Shown once, to pass on to the person. */
export function TemporaryPassword({ info, onClose }: { info: TemporaryPasswordInfo; onClose: () => void }) {
  const text = `Sign in at ${window.location.origin}\nID: ${info.signInWith[0]}\nPassword: ${info.password}`;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={`Password for ${info.name}`}
        description={`Shown only now. It works for ${info.days} days, and they choose their own when they first sign in.`}
        size="sm"
      >
        <dl className="grid gap-3 rounded-control border border-line bg-panel-tint p-3.5 text-[14px]">
          <div>
            <dt className="text-[12px] font-semibold text-faint">Sign in with</dt>
            <dd className="break-words">{info.signInWith.join(" or ")}</dd>
          </div>
          <div>
            <dt className="text-[12px] font-semibold text-faint">Temporary password</dt>
            <dd className="select-all font-mono text-[18px] font-bold tracking-wide">{info.password}</dd>
          </div>
        </dl>
        <DialogFooter>
          <Button
            variant="secondary"
            onClick={() =>
              navigator.clipboard.writeText(text).then(
                () => toast.success("Copied, with the sign-in address."),
                () => toast.error("Select the password and copy it."),
              )
            }
          >
            <Copy /> Copy to send
          </Button>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
