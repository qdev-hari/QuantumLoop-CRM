// Plans: what a company pays for. Changing one can update every company on it.
import { MODULE_REQUIRES, MODULES, type ModuleKey, withRequiredModules } from "@crm/shared/access";
import { useQuery } from "@tanstack/react-query";
import { Archive, ArchiveRestore, Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Badge, Panel, Skeleton } from "@/components/ui/display";
import { Checkbox, Field, FormGrid, Input, Select, Textarea } from "@/components/ui/field";
import { ApiError, call, errorMessage } from "@/lib/api";
import { useOptimistic } from "@/lib/query";
import { PLATFORM, type PlanRow, perPeriod, plansQuery, platform } from "./api";

export function Plans() {
  const { data, error } = useQuery(plansQuery);
  const [editing, setEditing] = useState<PlanRow | "new" | null>(null);
  const archive = useOptimistic({
    mutationFn: (p: PlanRow) =>
      call(
        platform.plans[":id"].archive.$post({
          param: { id: String(p.id) },
          json: { archived: !p.archivedAt },
        }),
      ),
    invalidate: PLATFORM,
    success: (r) => r.message,
  });
  return (
    <>
      <PageHeader
        title="Plans"
        subtitle="What a company pays for: modules, a user limit, a price and a free trial. Prices are written down here; nobody is charged by card."
        actions={
          <Button onClick={() => setEditing("new")}>
            <Plus /> New plan
          </Button>
        }
      />
      <Panel className="overflow-hidden">
        {error && <p className="px-4 py-6 text-center text-danger">{errorMessage(error)}</p>}
        {!data && !error && (
          <div className="p-4">
            <Skeleton />
          </div>
        )}
        {data && !data.plans.length && (
          <p className="px-4 py-6 text-center text-soft">
            No plans yet. Companies can still be made without one.
          </p>
        )}
        <ul className="divide-y divide-line">
          {data?.plans.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1 basis-72">
                <p className="flex flex-wrap items-center gap-2">
                  <span className="font-bold">{p.name}</span>
                  {p.archivedAt && <Badge tone="neutral">No longer offered</Badge>}
                </p>
                <p className="tabular text-[13px] text-soft">
                  {[
                    perPeriod(p.price, p.period),
                    p.maxUsers ? `up to ${p.maxUsers} users` : "any number of users",
                    `${p.modules.length} modules`,
                    p.trialDays ? `${p.trialDays}-day trial` : "no trial",
                    `${p.companies} ${p.companies === 1 ? "company" : "companies"}`,
                  ].join(" · ")}
                </p>
                {p.notes && <p className="text-[13px] text-soft">{p.notes}</p>}
              </div>
              <Button variant="ghost" onClick={() => archive.mutate(p)}>
                {p.archivedAt ? <ArchiveRestore /> : <Archive />}{" "}
                {p.archivedAt ? "Offer again" : "Stop offering"}
              </Button>
              <Button variant="secondary" onClick={() => setEditing(p)}>
                <Pencil /> Edit
              </Button>
            </li>
          ))}
        </ul>
      </Panel>
      {editing && <PlanDialog plan={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

const GROUPS = [...new Set(MODULES.map((m) => m.group))];

function PlanDialog({ plan, onClose }: { plan: PlanRow | null; onClose: () => void }) {
  const [form, setForm] = useState({
    name: plan?.name ?? "",
    modules:
      (plan?.modules as ModuleKey[] | undefined) ?? withRequiredModules(["dashboard", "tasks", "chat"]),
    maxUsers: plan?.maxUsers ? String(plan.maxUsers) : "",
    price: plan ? String(plan.price) : "",
    period: (plan?.period ?? "month") as "month" | "year",
    trialDays: plan ? String(plan.trialDays) : "14",
    notes: plan?.notes ?? "",
    apply: false,
  });
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const save = useOptimistic({
    mutationFn: () => {
      const json = {
        name: form.name,
        modules: form.modules,
        maxUsers: form.maxUsers ? Number(form.maxUsers) : null,
        price: Number(form.price || 0),
        period: form.period,
        trialDays: Number(form.trialDays || 0),
        notes: form.notes,
      };
      return plan
        ? call(
            platform.plans[":id"].$put({
              param: { id: String(plan.id) },
              json: { ...json, apply: form.apply },
            }),
          )
        : call(platform.plans.$post({ json }));
    },
    invalidate: PLATFORM,
    success: (r) => r.message,
    onSuccess: onClose,
    silent: true,
  });
  const fields = save.error instanceof ApiError ? (save.error.fields ?? {}) : {};
  const chosen = new Set(form.modules);
  const needed = new Set(form.modules.flatMap((m) => MODULE_REQUIRES[m] ?? []));
  const toggle = (key: ModuleKey) =>
    set({
      modules: withRequiredModules(
        chosen.has(key) ? form.modules.filter((k) => k !== key) : [...form.modules, key],
      ),
    });
  const digits = (s: string) => s.replace(/\D/g, "");
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={plan ? `Edit ${plan.name}` : "New plan"} size="lg">
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(undefined);
          }}
        >
          <FormGrid className="items-start">
            <Field label="Name" error={fields.name} required>
              {(p) => (
                <Input
                  {...p}
                  value={form.name}
                  maxLength={60}
                  onChange={(e) => set({ name: e.target.value })}
                  autoFocus
                />
              )}
            </Field>
            <Field label="Price, in ₹" hint="0 for a free plan." error={fields.price}>
              {(p) => (
                <div className="flex gap-2">
                  <Input
                    {...p}
                    inputMode="numeric"
                    value={form.price}
                    onChange={(e) => set({ price: digits(e.target.value) })}
                  />
                  <Select
                    aria-label="Each"
                    value={form.period}
                    onChange={(e) => set({ period: e.target.value as "month" | "year" })}
                    options={[
                      { value: "month", label: "a month" },
                      { value: "year", label: "a year" },
                    ]}
                    className="w-36 shrink-0"
                  />
                </div>
              )}
            </Field>
            <Field label="User limit" hint="Blank means no limit." error={fields.maxUsers}>
              {(p) => (
                <Input
                  {...p}
                  inputMode="numeric"
                  value={form.maxUsers}
                  onChange={(e) => set({ maxUsers: digits(e.target.value) })}
                />
              )}
            </Field>
            <Field
              label="Free trial, in days"
              hint="0: no trial. New companies on it start one."
              error={fields.trialDays}
            >
              {(p) => (
                <Input
                  {...p}
                  inputMode="numeric"
                  value={form.trialDays}
                  onChange={(e) => set({ trialDays: digits(e.target.value) })}
                />
              )}
            </Field>
          </FormGrid>
          <fieldset className="grid min-w-0 gap-3">
            <legend className="mb-1 text-[13px] font-semibold">
              Modules <span className="tabular font-normal text-soft">· {form.modules.length} on</span>
            </legend>
            <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-3 sm:grid-cols-[repeat(2,minmax(0,1fr))]">
              {GROUPS.map((group) => (
                <div key={group} className="min-w-0 rounded-control border border-line px-3 py-1.5">
                  <p className="py-1 text-[12px] font-bold uppercase tracking-wide text-faint">{group}</p>
                  {MODULES.filter((m) => m.group === group).map((m) => (
                    <Checkbox
                      key={m.key}
                      checked={chosen.has(m.key)}
                      disabled={needed.has(m.key)}
                      label={needed.has(m.key) ? `${m.label} (needed by another module)` : m.label}
                      onChange={() => toggle(m.key)}
                    />
                  ))}
                </div>
              ))}
            </div>
            {fields.modules && <p className="text-[13px] text-danger">{fields.modules}</p>}
          </fieldset>
          <Field label="Notes" hint="Only super admins see this.">
            {(p) => (
              <Textarea
                {...p}
                value={form.notes}
                maxLength={1000}
                onChange={(e) => set({ notes: e.target.value })}
              />
            )}
          </Field>
          {plan && plan.companies > 0 && (
            <Checkbox
              checked={form.apply}
              onChange={(e) => set({ apply: e.target.checked })}
              label={`Also give these modules and this user limit to the ${plan.companies} ${plan.companies === 1 ? "company" : "companies"} on it now`}
            />
          )}
          {save.isError && !Object.keys(fields).length && (
            <p className="text-[13px] font-semibold text-danger">{errorMessage(save.error)}</p>
          )}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending}>
              {plan ? "Save plan" : "Create plan"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
