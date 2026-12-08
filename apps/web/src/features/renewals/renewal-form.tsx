import {
  RENEWAL_CYCLES,
  RENEWAL_TYPES,
  RENEWAL_VENDORS,
  renewalTypeLabel,
  SERVICE_STATUSES,
} from "@crm/shared/renewals";
import { useQuery } from "@tanstack/react-query";
import { Command } from "cmdk";
import { Building2, Check, ChevronsUpDown, Search } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Checkbox, Field, FormGrid, Input, Select, Textarea } from "@/components/ui/field";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/menu";
import { ApiError, api, call } from "@/lib/api";
import { isManager, useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import { cn } from "@/lib/utils";
import { formPayload, RENEWALS_KEY, type Renewal, type RenewalForm, renewalOptionsQuery } from "./queries";

const blank = (ownerId: number, companyId: number | null): RenewalForm => ({
  companyId,
  type: "domain",
  name: "",
  vendor: "",
  quantity: "1",
  cycleMonths: 12,
  startDate: "",
  nextDue: "",
  clientPrice: "",
  vendorCost: "",
  vendorAutoRenew: false,
  ownerId,
  notes: "",
  status: "active",
});

const fromRenewal = (r: Renewal): RenewalForm => ({
  companyId: r.companyId,
  type: r.type,
  name: r.name,
  vendor: r.vendor,
  quantity: String(r.quantity),
  cycleMonths: r.cycleMonths,
  startDate: r.startDate ?? "",
  nextDue: r.nextDue,
  clientPrice: String(r.clientPrice),
  vendorCost: r.vendorCost === null ? "" : String(r.vendorCost),
  vendorAutoRenew: r.vendorAutoRenew,
  ownerId: r.ownerId,
  notes: r.notes,
  status: r.status,
});

const NAME_HINTS: Record<string, string> = {
  domain: "The domain name, e.g. acme.in",
  hosting: "The site and plan, e.g. acme.in · Business hosting",
  email: "The plan and domain, e.g. Google Workspace · acme.in",
  amc: "What is maintained, e.g. Ecommerce site AMC",
  ssl: "The site the certificate is for",
  other: "What is being renewed",
};

/** Add a recurring service, or edit one. */
export function RenewalFormDialog({
  renewal,
  companyId = null,
  onClose,
  onSaved,
}: {
  renewal?: Renewal;
  /** Preselect the client when adding from a company page. */
  companyId?: number | null;
  onClose: () => void;
  onSaved?: (r: Renewal) => void;
}) {
  const me = useMe();
  const manager = isManager(me);
  const { data: options } = useQuery(renewalOptionsQuery);
  const [form, setForm] = useState<RenewalForm>(() =>
    renewal ? fromRenewal(renewal) : blank(me.id, companyId),
  );
  const upd = (patch: Partial<RenewalForm>) => setForm((f) => ({ ...f, ...patch }));
  const vendorList = useId();

  const save = useOptimistic({
    mutationFn: () => {
      const json = formPayload(form, manager);
      return renewal
        ? call(
            api.renewals[":id"].$patch({
              param: { id: String(renewal.id) },
              json: { ...json, status: form.status } as never,
            }),
          )
        : call(api.renewals.$post({ json: json as never }));
    },
    invalidate: [[...RENEWALS_KEY]],
    success: (r) => r.message,
    onSuccess: (r) => {
      onSaved?.(r.renewal);
      onClose();
    },
  });
  const errors = save.error instanceof ApiError ? (save.error.fields ?? {}) : {};

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={renewal ? "Edit renewal" : "Add a renewal"} size="lg">
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(undefined);
          }}
        >
          <FormGrid cols={2}>
            <Field label="Client" required error={errors.companyId}>
              {(p) => (
                <CompanySelect
                  id={p.id}
                  value={form.companyId}
                  companies={options?.companies ?? []}
                  onChange={(id) => upd({ companyId: id })}
                />
              )}
            </Field>
            <Field label="Type" required error={errors.type}>
              {(p) => (
                <Select
                  {...p}
                  value={form.type}
                  onChange={(e) => upd({ type: e.target.value })}
                  options={RENEWAL_TYPES.map((t) => ({ value: t.key, label: t.label }))}
                />
              )}
            </Field>
            <Field label="What is renewed" required error={errors.name} className="sm:col-span-2">
              {(p) => (
                <Input
                  {...p}
                  value={form.name}
                  maxLength={200}
                  onChange={(e) => upd({ name: e.target.value })}
                  placeholder={NAME_HINTS[form.type]}
                />
              )}
            </Field>
            <Field label="Bought from" hint="The vendor, or In-house for your own services.">
              {(p) => (
                <>
                  <Input
                    {...p}
                    list={vendorList}
                    value={form.vendor}
                    maxLength={80}
                    onChange={(e) => upd({ vendor: e.target.value })}
                    placeholder="Hostinger, ResellerClub…"
                  />
                  <datalist id={vendorList}>
                    {RENEWAL_VENDORS.map((v) => (
                      <option key={v} value={v} />
                    ))}
                  </datalist>
                </>
              )}
            </Field>
            <Field label="Quantity" hint="For example the number of mailboxes." error={errors.quantity}>
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  min={1}
                  step={1}
                  inputMode="numeric"
                  value={form.quantity}
                  onChange={(e) => upd({ quantity: e.target.value })}
                />
              )}
            </Field>
            <Field label="Renews" required error={errors.cycleMonths}>
              {(p) => (
                <Select
                  {...p}
                  value={form.cycleMonths}
                  onChange={(e) => upd({ cycleMonths: Number(e.target.value) })}
                  options={RENEWAL_CYCLES.map((c) => ({ value: c.months, label: c.label }))}
                />
              )}
            </Field>
            <Field label="Next renewal date" required error={errors.nextDue}>
              {(p) => (
                <Input
                  {...p}
                  type="date"
                  value={form.nextDue}
                  onChange={(e) => upd({ nextDue: e.target.value })}
                />
              )}
            </Field>
            <Field label="Client pays (₹)" hint="Per renewal." error={errors.clientPrice}>
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  min={0}
                  step="0.01"
                  inputMode="decimal"
                  value={form.clientPrice}
                  onChange={(e) => upd({ clientPrice: e.target.value })}
                />
              )}
            </Field>
            {manager && (
              <Field
                label="Our cost (₹)"
                hint="What the vendor charges us. Managers only."
                error={errors.vendorCost}
              >
                {(p) => (
                  <Input
                    {...p}
                    type="number"
                    min={0}
                    step="0.01"
                    inputMode="decimal"
                    value={form.vendorCost}
                    onChange={(e) => upd({ vendorCost: e.target.value })}
                  />
                )}
              </Field>
            )}
            <Field label="Owner" hint="Who follows this up." error={errors.ownerId}>
              {(p) => (
                <Select
                  {...p}
                  value={form.ownerId ?? ""}
                  onChange={(e) => upd({ ownerId: e.target.value ? Number(e.target.value) : null })}
                  options={(options?.users ?? []).map((u) => ({ value: u.id, label: u.name }))}
                />
              )}
            </Field>
            <Field label="Service started">
              {(p) => (
                <Input
                  {...p}
                  type="date"
                  value={form.startDate}
                  onChange={(e) => upd({ startDate: e.target.value })}
                />
              )}
            </Field>
            {renewal && (
              <Field label="Status">
                {(p) => (
                  <Select
                    {...p}
                    value={form.status}
                    onChange={(e) => upd({ status: e.target.value })}
                    options={SERVICE_STATUSES.map((s) => ({
                      value: s,
                      label: s[0]!.toUpperCase() + s.slice(1),
                    }))}
                  />
                )}
              </Field>
            )}
          </FormGrid>
          <Checkbox
            checked={form.vendorAutoRenew}
            onChange={(e) => upd({ vendorAutoRenew: e.target.checked })}
            label={`The vendor renews this ${renewalTypeLabel(form.type).toLowerCase()} automatically, whether or not the client has paid`}
          />
          <Field label="Notes">
            {(p) => (
              <Textarea
                {...p}
                rows={3}
                value={form.notes}
                maxLength={5000}
                onChange={(e) => upd({ notes: e.target.value })}
                placeholder="Login location, who to contact at the client, special terms."
              />
            )}
          </Field>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending}>
              {renewal ? "Save" : "Add renewal"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Type-to-search client picker; the company list is too long for a plain dropdown. */
function CompanySelect({
  id,
  value,
  companies,
  onChange,
}: {
  id?: string;
  value: number | null;
  companies: Array<{ id: number; name: string }>;
  onChange: (id: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = companies.find((c) => c.id === value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          role="combobox"
          aria-expanded={open}
          className="flex h-10 w-full min-w-0 items-center gap-2 rounded-control border border-line-strong bg-panel px-3 text-left text-[14px] transition-[border-color,box-shadow] duration-150 hover:border-soft focus:border-focus focus:outline-none focus:ring-3 focus:ring-focus/20"
        >
          <Building2 className="size-4 shrink-0 text-soft" aria-hidden />
          <span className={cn("min-w-0 flex-1 truncate", !current && "text-faint")}>
            {current ? current.name : "Choose the client…"}
          </span>
          <ChevronsUpDown className="size-4 shrink-0 text-soft" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(28rem,calc(100vw-1.5rem))] p-0" align="start">
        <Command loop className="flex max-h-[min(22rem,60dvh)] flex-col">
          <div className="flex items-center gap-2 border-b border-line px-3">
            <Search className="size-4 shrink-0 text-faint" aria-hidden />
            <Command.Input
              autoFocus
              placeholder="Type a company name…"
              aria-label="Find the client company"
              className="h-11 min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-faint"
            />
          </div>
          <Command.List className="min-h-0 flex-1 overflow-y-auto p-1.5">
            <Command.Empty className="px-3 py-6 text-center text-[13.5px] text-soft">
              No company matches. Add it on the Companies page first.
            </Command.Empty>
            {companies.map((c) => (
              <Command.Item
                key={c.id}
                value={`${c.name} #${c.id}`}
                onSelect={() => {
                  onChange(c.id);
                  setOpen(false);
                }}
                className="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-[14px] data-[selected=true]:bg-panel-tint"
              >
                <Check
                  className={cn("size-4 shrink-0 text-soft", c.id === value ? "opacity-100" : "opacity-0")}
                />
                <span className="min-w-0 flex-1 truncate">{c.name}</span>
              </Command.Item>
            ))}
          </Command.List>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
