import { COMPANY_STATUSES, INVOICE_STATES } from "@crm/shared/enums";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FormGrid, Input, Select, Textarea } from "@/components/ui/field";
import { ApiError, api, call } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import { type Company, type CompanyDetail, directoryQuery } from "./queries";

/** Options for a select: the list, plus a stored value that is no longer listed (SPEC 1.3). */
function withCurrent(list: readonly string[], current: string | null | undefined) {
  return current && !list.includes(current) ? [...list, current] : [...list];
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset className="min-w-0">
      <legend className="mb-3 text-[12px] font-bold uppercase tracking-wide text-faint">{title}</legend>
      {children}
    </fieldset>
  );
}

type Form = {
  name: string;
  industry: string;
  phone: string;
  alternatePhone: string;
  email: string;
  website: string;
  gbpLink: string;
  notes: string;
  billingAddress: string;
  address: string;
  city: string;
  state: string;
  pincode: string;
  country: string;
  gstin: string;
  pan: string;
  cin: string;
  status: string;
  accountOwnerId: number | null;
};

function fromCompany(c: Company | null, meId: number): Form {
  const s = (v: string | null | undefined) => v ?? "";
  return {
    name: s(c?.name),
    industry: s(c?.industry),
    phone: s(c?.phone),
    alternatePhone: s(c?.alternatePhone),
    email: s(c?.email),
    website: s(c?.website),
    gbpLink: s(c?.gbpLink),
    notes: s(c?.notes),
    billingAddress: s(c?.billingAddress),
    address: s(c?.address),
    city: s(c?.city),
    state: s(c?.state),
    pincode: s(c?.pincode),
    country: c ? s(c.country) || "India" : "India",
    gstin: s(c?.gstin),
    pan: s(c?.pan),
    cin: s(c?.cin),
    status: c?.status || "Prospect",
    accountOwnerId: c ? c.accountOwnerId : meId,
  };
}

/** Add a company (company = null) or edit one: every company field (Flask contacts_list / company_detail). */
export function CompanyFormDialog({
  company,
  open,
  onOpenChange,
}: {
  company: Company | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const me = useMe();
  const navigate = useNavigate();
  const [form, setForm] = useState<Form>(() => fromCompany(company, me.id));
  const [nameError, setNameError] = useState<string | null>(null);
  const directory = useQuery({ ...directoryQuery, enabled: open });
  useEffect(() => {
    if (open) {
      setForm(fromCompany(company, me.id));
      setNameError(null);
    }
  }, [open]);
  const upd = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));

  const create = useOptimistic({
    mutationFn: (f: Form) => call(api.companies.$post({ json: f })),
    invalidate: [["companies"]],
    success: (r) => r.message,
    onSuccess: (r) => {
      onOpenChange(false);
      navigate({ to: "/contacts/companies/$id", params: { id: String(r.id) } });
    },
  });
  const save = useOptimistic({
    mutationFn: (f: Form) =>
      call(api.companies[":id"].$patch({ param: { id: String(company!.id) }, json: f })),
    apply: (f) => [
      [
        ["company", company?.id],
        (old: CompanyDetail) => ({
          ...old,
          company: {
            ...old.company,
            ...f,
            gstin: f.gstin.toUpperCase(),
            pan: f.pan.toUpperCase(),
            cin: f.cin.toUpperCase(),
            ownerName:
              directory.data?.users.find((u) => u.id === f.accountOwnerId)?.name ?? old.company.ownerName,
          },
        }),
      ],
    ],
    invalidate: [["company", company?.id], ["companies"], ["lead"]],
    success: (r) => r.message,
  });
  const pending = create.isPending || save.isPending;
  const err = create.error ?? save.error;
  const serverName = err instanceof ApiError ? err.fields?.name : undefined;

  const text = (k: keyof Form, label: string, placeholder?: string, type = "text", wide = false) => (
    <Field label={label} className={wide ? "sm:col-span-2" : undefined}>
      {(p) => (
        <Input
          {...p}
          type={type}
          value={String(form[k] ?? "")}
          placeholder={placeholder}
          onChange={(e) => upd({ [k]: e.target.value } as Partial<Form>)}
        />
      )}
    </Field>
  );
  const area = (k: keyof Form, label: string, placeholder: string) => (
    <Field label={label} className="sm:col-span-2">
      {(p) => (
        <Textarea
          {...p}
          rows={2}
          value={String(form[k] ?? "")}
          placeholder={placeholder}
          onChange={(e) => upd({ [k]: e.target.value } as Partial<Form>)}
        />
      )}
    </Field>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={company ? "Edit company" : "Add a company"} description={company?.name} size="lg">
        <form
          className="grid gap-6"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (!form.name.trim()) {
              setNameError("Company name is required.");
              return;
            }
            if (company) {
              save.mutate(form);
              onOpenChange(false);
            } else create.mutate(form);
          }}
        >
          <Section title="Basics">
            <FormGrid cols={2}>
              <Field
                label="Company name"
                required
                error={nameError ?? serverName ?? null}
                className="sm:col-span-2"
              >
                {(p) => (
                  <Input
                    {...p}
                    value={form.name}
                    onChange={(e) => {
                      upd({ name: e.target.value });
                      setNameError(null);
                    }}
                    placeholder="Company name"
                    autoFocus={!company}
                  />
                )}
              </Field>
              {text("industry", "Industry", "e.g. Manufacturing")}
              <Field label="Status">
                {(p) => (
                  <Select
                    {...p}
                    value={form.status}
                    onChange={(e) => upd({ status: e.target.value })}
                    options={withCurrent(COMPANY_STATUSES, form.status)}
                  />
                )}
              </Field>
              <Field label="Account owner" className="sm:col-span-2">
                {(p) => (
                  <Select
                    {...p}
                    value={form.accountOwnerId ? String(form.accountOwnerId) : ""}
                    onChange={(e) => upd({ accountOwnerId: e.target.value ? Number(e.target.value) : null })}
                    placeholder="Unassigned"
                    options={(directory.data?.users ?? []).map((u) => ({
                      value: String(u.id),
                      label: u.id === me.id ? `${u.name} (you)` : u.name,
                    }))}
                  />
                )}
              </Field>
            </FormGrid>
          </Section>
          <Section title="Contact details">
            <FormGrid cols={2}>
              {text("email", "Company email", "name@company.com", "email")}
              {text("phone", "Company phone", "Phone number", "tel")}
              {text("alternatePhone", "Alternate phone", "Second phone number", "tel")}
              {text("website", "Website", "company.com")}
              {text("gbpLink", "Google Business Profile link", "https://g.page/…", "text", true)}
            </FormGrid>
          </Section>
          <Section title="Address">
            <FormGrid cols={2}>
              {area("address", "Address", "Street and building")}
              {text("city", "City", "City or town")}
              <Field label="State">
                {(p) => (
                  <Select
                    {...p}
                    value={form.state}
                    onChange={(e) => upd({ state: e.target.value })}
                    placeholder="Select a state"
                    options={withCurrent(INVOICE_STATES, form.state)}
                  />
                )}
              </Field>
              {text("pincode", "Pincode", "Postal code")}
              {text("country", "Country", "Country name")}
            </FormGrid>
          </Section>
          <Section title="Billing and tax">
            <FormGrid cols={3}>
              <div className="sm:col-span-2 lg:col-span-3">
                {area("billingAddress", "Billing address", "Address used on invoices")}
              </div>
              {text("gstin", "GSTIN", "15-character GSTIN")}
              {text("pan", "PAN", "10-character PAN")}
              {text("cin", "CIN", "Corporate identification number")}
            </FormGrid>
          </Section>
          <Section title="Notes">
            <Field label="Notes">
              {(p) => (
                <Textarea
                  {...p}
                  rows={3}
                  value={form.notes}
                  onChange={(e) => upd({ notes: e.target.value })}
                  placeholder="Add a note"
                />
              )}
            </Field>
          </Section>
          <DialogFooter>
            <Button variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={pending}>
              {company ? "Save changes" : "Add company"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
