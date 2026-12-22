import { DOCUMENTS, EMPLOYMENT_TYPES } from "@crm/shared/people";
import { todayIst } from "@crm/shared/time";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { Copy } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/display";
import { Checkbox, Field, FormGrid, Input, Select, Textarea } from "@/components/ui/field";
import type { Branch } from "@/features/branches/branches-page";
import { type Profile, profileQuery } from "@/features/profile/profile-page";
import { RolePicker } from "@/features/roles/roles-page";
import { ApiError, api, call, errorMessage } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import { formatDateTime } from "@/lib/utils";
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

export const staffListsQuery = queryOptions({
  queryKey: ["staff-lists"],
  queryFn: () => call(api.users.lists.$get()),
  staleTime: 60_000,
});

/** The company's list, plus the value already saved if it has since been taken off the list. */
const choices = (list: string[], current: string) =>
  [...list, ...(current && !list.includes(current) ? [current] : [])].map((v) => ({ value: v, label: v }));

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <fieldset className="grid min-w-0 gap-3 border-t border-line pt-4 first:border-t-0 first:pt-0">
      <legend className="contents">
        <span className="text-[12px] font-bold uppercase tracking-wide text-faint">{title}</span>
      </legend>
      {hint && <p className="-mt-2 text-[12.5px] text-faint">{hint}</p>}
      {children}
    </fieldset>
  );
}

/** Add someone, with what is recorded when they join, or change their details. */
export function PersonDialog(props: {
  user: User | null;
  people: User[];
  branches: Branch[];
  onClose: () => void;
  onPassword: (info: TemporaryPasswordInfo) => void;
}) {
  // Their private details come with their profile, which only people who manage them can read.
  const { data, error } = useQuery({ ...profileQuery(props.user?.id ?? 0), enabled: !!props.user });
  const loading = !!props.user && !data && !error;
  return (
    <Dialog open onOpenChange={(o) => !o && props.onClose()}>
      <DialogContent title={props.user ? `Edit ${props.user.name}` : "Add user"} size="lg">
        {loading ? <Skeleton className="h-96" /> : <PersonForm {...props} profile={data?.profile ?? null} />}
      </DialogContent>
    </Dialog>
  );
}

function PersonForm({
  user,
  people,
  branches,
  onClose,
  onPassword,
  profile,
}: {
  user: User | null;
  people: User[];
  branches: Branch[];
  onClose: () => void;
  onPassword: (info: TemporaryPasswordInfo) => void;
  profile: Profile | null;
}) {
  const me = useMe();
  const manager = me.role === "manager";
  const { data: lists } = useQuery(staffListsQuery);
  const own = profile?.private ?? null;
  const [form, setForm] = useState({
    name: user?.name ?? "",
    email: user?.email ?? "",
    phone: user?.phone ?? "",
    employeeCode: user?.employeeCode ?? "",
    // Someone who looks after one branch adds people to it.
    branchId: String(user ? (user.branchId ?? "") : manager ? "" : (me.branchIds[0] ?? "")),
    reportsTo: String(user ? (user.reportsTo ?? "") : manager ? "" : me.id),
    territory: user?.territory ?? "",
    department: user?.department ?? "",
    designation: user?.designation ?? "",
    joinedOn: profile?.joinedOn ?? (user ? "" : todayIst()),
    altPhone: own?.altPhone ?? "",
    homeAddress: own?.homeAddress ?? "",
    employmentType: own?.employmentType ?? "",
    emergencyName: own?.emergencyName ?? "",
    emergencyPhone: own?.emergencyPhone ?? "",
    docsOther: own?.docsOther ?? "",
    password: false,
  });
  const [docs, setDocs] = useState<string[]>(own?.docsChecked ?? []);
  const [also, setAlso] = useState<number[]>(user?.alsoBranches ?? []);
  const [picked, toggle] = useRoleSet();
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const id = (s: string) => (s ? Number(s) : null);
  // Without their private details (someone they may not manage), those fields are left alone.
  const privateShown = !user || !!own;

  const save = useOptimistic({
    mutationFn: async () => {
      const {
        password,
        branchId,
        reportsTo,
        altPhone,
        homeAddress,
        employmentType,
        emergencyName,
        emergencyPhone,
        docsOther,
        ...rest
      } = form;
      const json = {
        ...rest,
        branchId: id(branchId),
        reportsTo: id(reportsTo),
        ...(privateShown
          ? {
              altPhone,
              homeAddress,
              employmentType,
              emergencyName,
              emergencyPhone,
              docsChecked: docs,
              docsOther: docs.includes("other") ? docsOther : "",
            }
          : {}),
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
  const text = (key: keyof typeof form, label: string, more: Record<string, unknown> = {}) => (
    <Field label={label} error={fields[key]} required={!!more.required}>
      {(p) => (
        <Input
          {...p}
          {...more}
          value={String(form[key])}
          onChange={(e) => set({ [key]: e.target.value } as Partial<typeof form>)}
        />
      )}
    </Field>
  );
  const listHint = manager ? "Add names in Customise, Company." : "Your manager keeps this list.";

  return (
    <form
      className="grid gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <Section title="Who they are">
        <FormGrid className="items-start">
          {text("name", "Full name", { maxLength: 120, autoFocus: true, required: true })}
          {text("employeeCode", "Employee ID", { maxLength: 40 })}
          {text("phone", "Mobile number", { type: "tel", maxLength: 30 })}
          {privateShown && text("altPhone", "Alternate number", { type: "tel", maxLength: 30 })}
          <Field
            label="Email address"
            hint={
              user?.linked
                ? "Changing it unlinks their current Google account."
                : "Their Google account, to sign in with Google. Leave blank if they will use a password."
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
        </FormGrid>
        {privateShown && (
          <Field label="Residential address" error={fields.homeAddress}>
            {(p) => (
              <Textarea
                {...p}
                rows={2}
                maxLength={500}
                value={form.homeAddress}
                onChange={(e) => set({ homeAddress: e.target.value })}
              />
            )}
          </Field>
        )}
      </Section>

      <Section title="Their job">
        <FormGrid className="items-start">
          <Field
            label="Department"
            hint={lists?.departments.length ? undefined : listHint}
            error={fields.department}
          >
            {(p) => (
              <Select
                {...p}
                value={form.department}
                onChange={(e) => set({ department: e.target.value })}
                placeholder="Not set"
                options={choices(lists?.departments ?? [], form.department)}
              />
            )}
          </Field>
          <Field
            label="Designation"
            hint={lists?.designations.length ? undefined : listHint}
            error={fields.designation}
          >
            {(p) => (
              <Select
                {...p}
                value={form.designation}
                onChange={(e) => set({ designation: e.target.value })}
                placeholder="Not set"
                options={choices(lists?.designations ?? [], form.designation)}
              />
            )}
          </Field>
          {privateShown && (
            <Field label="Employment type" error={fields.employmentType}>
              {(p) => (
                <Select
                  {...p}
                  value={form.employmentType}
                  onChange={(e) => set({ employmentType: e.target.value })}
                  placeholder="Not set"
                  options={EMPLOYMENT_TYPES.map((t) => ({ value: t.value, label: t.label }))}
                />
              )}
            </Field>
          )}
          {text("joinedOn", "Date of joining", { type: "date", max: todayIst() })}
          {branches.length > 0 && (
            <Field label="Branch or office" error={fields.branchId}>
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
          <Field label="Reporting manager" error={fields.reportsTo}>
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
        </FormGrid>
        {text("territory", "Assigned work area or territory", { maxLength: 200 })}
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
      </Section>

      {privateShown && (
        <>
          <Section title="Emergency contact">
            <FormGrid className="items-start">
              {text("emergencyName", "Name", { maxLength: 120 })}
              {text("emergencyPhone", "Phone number", { type: "tel", maxLength: 30 })}
            </FormGrid>
          </Section>
          <Section
            title="Documents verified"
            hint="Tick what you checked. Only that it was checked is kept, never a number or a copy."
          >
            <div className="flex flex-wrap gap-x-6 gap-y-1">
              {DOCUMENTS.map((d) => (
                <Checkbox
                  key={d.value}
                  label={d.label}
                  checked={docs.includes(d.value)}
                  onChange={(e) =>
                    setDocs(e.target.checked ? [...docs, d.value] : docs.filter((x) => x !== d.value))
                  }
                />
              ))}
            </div>
            {docs.includes("other") && (
              <Field label="Which other document" error={fields.docsOther} required>
                {(p) => (
                  <Input
                    {...p}
                    value={form.docsOther}
                    maxLength={120}
                    onChange={(e) => set({ docsOther: e.target.value })}
                    required
                  />
                )}
              </Field>
            )}
            {own?.documents?.by && (
              <p className="text-[12.5px] text-faint">
                Last checked by {own.documents.by}
                {own.documents.at ? `, ${formatDateTime(own.documents.at)}` : ""}.
              </p>
            )}
          </Section>
        </>
      )}

      {!user && (
        <Section title="Signing in and system role">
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
        </Section>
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
