import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { Building2, ChevronLeft, Star, UserRound, X } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { motion, Reveal, Stagger, StaggerItem } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/display";
import { Field, FormGrid, Input } from "@/components/ui/field";
import { CompanyCombobox } from "@/features/companies/company-suggest";
import { companyContactsQuery } from "@/features/companies/queries";
import { ApiError, api, call } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import {
  CommercialFields,
  NotesFields,
  OnlinePresenceFields,
  QualificationFields,
  Section,
  ServicesFields,
  type SetField,
} from "./lead-fields";
import { EMPTY_LEAD_FIELDS } from "./queries";

const EMPTY = {
  ...EMPTY_LEAD_FIELDS,
  companyId: null as number | null,
  companyName: "",
  contactId: null as number | null,
  contactName: "",
  phone: "",
  email: "",
  source: "",
  gbpLink: "",
};
type Form = typeof EMPTY;

export function AddLeadPage() {
  const { next } = useSearch({ from: "/_app/leads/add" });
  const me = useMe();
  const navigate = useNavigate();
  const [form, setForm] = useState<Form>(EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const upd = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const set: SetField = (k, v) => upd({ [k]: v } as Partial<Form>);

  const contacts = useQuery({ ...companyContactsQuery(form.companyId ?? 0), enabled: !!form.companyId });

  const add = useOptimistic({
    mutationFn: (f: Form) => call(api.leads.$post({ json: f })),
    invalidate: [["leads"], ["dashboard"], ["companies"]],
    success: (r) => r.message,
    onSuccess: (r) => {
      if (next === "field_visit" && me.role === "field_sales")
        navigate({ to: "/field-visits/new", search: { leadId: r.id } });
      else navigate({ to: "/leads/$id", params: { id: String(r.id) } });
    },
  });
  const serverFields = add.error instanceof ApiError ? (add.error.fields ?? {}) : {};
  const err = (k: string) => errors[k] ?? serverFields[k] ?? null;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const found: Record<string, string> = {};
    if (!form.companyId && !form.companyName.trim()) found.companyName = "Company name is required.";
    if (!form.contactId && !form.contactName.trim()) found.contactName = "Contact name is required.";
    setErrors(found);
    if (Object.keys(found).length) {
      window.setTimeout(() => document.querySelector<HTMLElement>('form [aria-invalid="true"]')?.focus(), 0);
      return;
    }
    add.mutate(form);
  };

  const contactList = contacts.data?.contacts ?? [];

  return (
    <>
      <PageHeader
        title="Add a lead"
        subtitle="Find or create the company, then add the contact and lead details. One save does it all."
        back={
          <Link
            to="/leads"
            className="inline-flex items-center gap-1 text-[13px] font-semibold text-soft hover:text-ink"
          >
            <ChevronLeft className="size-4" /> Leads
          </Link>
        }
      />
      <form onSubmit={submit} noValidate>
        <Stagger className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[repeat(2,minmax(0,1fr))]">
          <StaggerItem className="grid content-start gap-4">
            <Panel className="grid gap-5 p-4 sm:p-5">
              <Section title="Step 1 · Company">
                <div className="grid gap-4">
                  <Field label="Company name" required error={err("companyName")}>
                    {(p) => (
                      <CompanyCombobox
                        inputProps={p}
                        value={form.companyName}
                        companyId={form.companyId}
                        onType={(name) => upd({ companyName: name, companyId: null, contactId: null })}
                        onPick={(m) => upd({ companyName: m.name, companyId: m.id, contactId: null })}
                      />
                    )}
                  </Field>
                  <Reveal show={!!form.companyId}>
                    <div className="flex items-center gap-2 rounded-lg bg-accent-soft px-3 py-2 text-[13px] text-accent">
                      <Building2 className="size-4 shrink-0" aria-hidden />
                      <span className="min-w-0 flex-1">
                        Using existing company <strong>{form.companyName}</strong>
                      </span>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          upd({ companyId: null, companyName: "", contactId: null });
                          window.setTimeout(
                            () => document.querySelector<HTMLElement>('form [role="combobox"]')?.focus(),
                            0,
                          );
                        }}
                      >
                        Change
                      </Button>
                    </div>
                  </Reveal>
                  <FormGrid cols={2}>
                    {!form.companyId && (
                      <Field label="Industry">
                        {(p) => (
                          <Input
                            {...p}
                            value={form.industry}
                            onChange={(e) => set("industry", e.target.value)}
                            placeholder="e.g. Pharma, Manufacturing"
                          />
                        )}
                      </Field>
                    )}
                    <Field
                      label="GBP link"
                      hint="Google Business Profile"
                      className={form.companyId ? "sm:col-span-2" : undefined}
                    >
                      {(p) => (
                        <Input
                          {...p}
                          value={form.gbpLink}
                          onChange={(e) => upd({ gbpLink: e.target.value })}
                          placeholder="https://g.page/…"
                        />
                      )}
                    </Field>
                  </FormGrid>
                </div>
              </Section>

              <Section title="Step 2 · Contact">
                <div className="grid gap-4">
                  <Field label="Contact name" required error={err("contactName")}>
                    {(p) => (
                      <Input
                        {...p}
                        value={form.contactName}
                        onChange={(e) => upd({ contactName: e.target.value, contactId: null })}
                        placeholder="Full name"
                        autoComplete="off"
                      />
                    )}
                  </Field>
                  <Reveal show={!!form.companyId && contactList.length > 0}>
                    <div className="rounded-lg border border-line bg-panel-tint p-2">
                      <p className="px-1.5 pb-1.5 text-[12px] font-semibold text-faint">
                        Existing contacts at this company
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {contactList.map((c) => {
                          const on = form.contactId === c.id;
                          return (
                            <motion.button
                              key={c.id}
                              type="button"
                              whileTap={{ scale: 0.96 }}
                              aria-pressed={on}
                              onClick={() =>
                                on
                                  ? upd({ contactId: null })
                                  : upd({
                                      contactId: c.id,
                                      contactName: c.name,
                                      phone: c.phone ?? "",
                                      email: c.email ?? "",
                                    })
                              }
                              className={
                                on
                                  ? "inline-flex min-h-9 items-center gap-1.5 rounded-full bg-primary px-3 text-[13px] font-semibold text-primary-ink"
                                  : "inline-flex min-h-9 items-center gap-1.5 rounded-full border border-line bg-panel px-3 text-[13px] font-semibold text-ink hover:border-line-strong"
                              }
                            >
                              <UserRound className="size-3.5" aria-hidden />
                              {c.name}
                              {c.designation && (
                                <span className="font-normal opacity-75">· {c.designation}</span>
                              )}
                              {c.isPrimary && (
                                <Star className="size-3.5 fill-current" aria-label="Primary contact" />
                              )}
                              {on && <X className="size-3.5" aria-hidden />}
                            </motion.button>
                          );
                        })}
                      </div>
                    </div>
                  </Reveal>
                  <FormGrid cols={2}>
                    <Field label="Designation">
                      {(p) => (
                        <Input
                          {...p}
                          value={form.designation}
                          onChange={(e) => set("designation", e.target.value)}
                          placeholder="e.g. Procurement Manager"
                        />
                      )}
                    </Field>
                    <Field label="Phone">
                      {(p) => (
                        <Input
                          {...p}
                          type="tel"
                          value={form.phone}
                          onChange={(e) => upd({ phone: e.target.value })}
                          placeholder="Phone number"
                        />
                      )}
                    </Field>
                    <Field label="Alternate phone">
                      {(p) => (
                        <Input
                          {...p}
                          type="tel"
                          value={form.alternatePhone}
                          onChange={(e) => set("alternatePhone", e.target.value)}
                          placeholder="Second phone number"
                        />
                      )}
                    </Field>
                    <Field label="Email">
                      {(p) => (
                        <Input
                          {...p}
                          type="email"
                          value={form.email}
                          onChange={(e) => upd({ email: e.target.value })}
                          placeholder="name@company.com"
                        />
                      )}
                    </Field>
                  </FormGrid>
                </div>
              </Section>

              <Section title="Other">
                <FormGrid cols={2}>
                  <Field label="Source">
                    {(p) => (
                      <Input
                        {...p}
                        value={form.source}
                        onChange={(e) => upd({ source: e.target.value })}
                        placeholder="e.g. Facebook, referral, walk-in"
                      />
                    )}
                  </Field>
                  <Field label="Follow-up date">
                    {(p) => (
                      <Input
                        {...p}
                        type="date"
                        value={form.followUpDate}
                        onChange={(e) => set("followUpDate", e.target.value)}
                      />
                    )}
                  </Field>
                  <Field label="Tags" className="sm:col-span-2">
                    {(p) => (
                      <Input
                        {...p}
                        value={form.tags}
                        onChange={(e) => set("tags", e.target.value)}
                        placeholder="comma separated, e.g. hot, budget"
                      />
                    )}
                  </Field>
                </FormGrid>
              </Section>
            </Panel>
          </StaggerItem>

          <StaggerItem className="grid content-start gap-4">
            <Panel className="grid gap-5 p-4 sm:p-5">
              <Section title="Website qualification">
                <OnlinePresenceFields value={form} set={set} />
              </Section>
              <Section title="Services required">
                <ServicesFields value={form} set={set} />
              </Section>
              <Section title="Qualification">
                <QualificationFields value={form} set={set} />
              </Section>
              <Section title="Commercial">
                <CommercialFields value={form} set={set} />
              </Section>
              <Section title="Notes">
                <NotesFields value={form} set={set} />
              </Section>
            </Panel>
          </StaggerItem>
        </Stagger>

        <div className="sticky bottom-16 z-20 mt-4 flex flex-col-reverse gap-2 rounded-panel border border-line bg-[color-mix(in_srgb,var(--panel)_92%,transparent)] p-3 shadow-card backdrop-blur-md sm:bottom-4 sm:flex-row sm:justify-end">
          <Button asChild variant="secondary">
            <Link to="/leads">Cancel</Link>
          </Button>
          <Button type="submit" loading={add.isPending}>
            {next === "field_visit" && me.role === "field_sales" ? "Add lead and start visit" : "Add lead"}
          </Button>
        </div>
      </form>
    </>
  );
}
