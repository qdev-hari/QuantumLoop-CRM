import { stateOfGstin } from "@crm/shared/enums";
import { istParts } from "@crm/shared/time";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Building2, FileText, Landmark, Save } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { FadeIn } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader } from "@/components/ui/display";
import { Field, FormGrid, Input, Textarea } from "@/components/ui/field";
import { api, call } from "@/lib/api";
import { isManager, useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import { type CompanySettings, settingsQuery } from "./queries";

/** "26-27": the Indian financial year (from 1 April) of today in IST, as invoice numbers use it. */
function financialYear() {
  const { year, month } = istParts();
  const start = month >= 4 ? year : year - 1;
  return `${String(start).slice(-2)}-${String(start + 1).slice(-2)}`;
}

export function CompanySettingsPage() {
  const manager = isManager(useMe());
  const { data } = useSuspenseQuery(settingsQuery);
  const [form, setForm] = useState<CompanySettings>(data.settings);
  const set = (key: keyof CompanySettings, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const dirty = JSON.stringify(form) !== JSON.stringify(data.settings);

  const save = useOptimistic({
    mutationFn: () => call(api.settings.company.$put({ json: form })),
    apply: () => [[["settings", "company"], () => ({ settings: form })]],
    invalidate: [
      ["settings", "company"],
      ["invoices", "next-number"],
    ],
    success: (r) => r.message,
    onSuccess: (r) => setForm(r.settings),
  });

  const text = (
    key: keyof CompanySettings,
    label: string,
    placeholder: string,
    extra: { upper?: boolean; required?: boolean; hint?: string; locked?: boolean } = {},
  ) => (
    <Field label={label} required={extra.required} hint={extra.hint}>
      {(p) => (
        <Input
          {...p}
          value={form[key]}
          onChange={(e) => set(key, extra.upper ? e.target.value.toUpperCase() : e.target.value)}
          placeholder={placeholder}
          required={extra.required}
          readOnly={extra.locked}
          autoCapitalize={extra.upper ? "characters" : undefined}
        />
      )}
    </Field>
  );

  return (
    <>
      <PageHeader
        title="Invoice settings"
        subtitle="Your default seller, bank and invoice details. These can be changed anytime."
        actions={
          <Button variant="secondary" asChild>
            <Link to="/invoices">
              <FileText /> Invoices
            </Link>
          </Button>
        }
      />
      <form
        className="grid max-w-4xl gap-4 lg:gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(undefined);
        }}
      >
        <FadeIn>
          <Panel>
            <PanelHeader
              title={
                <span className="inline-flex items-center gap-2">
                  <Building2 className="size-4 text-soft" /> Your company
                </span>
              }
              description="Printed at the top of every invoice."
            />
            <div className="grid gap-4 p-4">
              <FormGrid cols={2}>
                {text("name", "Company name", "Registered company name", {
                  required: true,
                  locked: !manager,
                  hint: manager ? undefined : "Only a manager can change this.",
                })}
                {text("invoicePrefix", "Invoice prefix", "e.g. QL", {
                  upper: true,
                  hint: `New numbers look like ${form.invoicePrefix.trim() || data.settings.invoicePrefix}/${financialYear()}/00001.`,
                })}
              </FormGrid>
              <Field label="Registered address">
                {(p) => (
                  <Textarea
                    {...p}
                    value={form.addressLines}
                    onChange={(e) => set("addressLines", e.target.value)}
                    placeholder="Street, city and postal code"
                  />
                )}
              </Field>
              <FormGrid cols={3}>
                {text("gstin", "GSTIN", "15-character GSTIN", {
                  upper: true,
                  // Its first two digits name the state, which decides the tax on every invoice.
                  hint: stateOfGstin(form.gstin)
                    ? `You sell from ${stateOfGstin(form.gstin)}: invoices shipped to another state carry IGST.`
                    : "Its first two digits say which state you sell from. Until it is entered, every invoice carries CGST + SGST.",
                })}
                {text("pan", "PAN", "10-character PAN", { upper: true })}
                {text("website", "Website", "company.com")}
              </FormGrid>
            </div>
          </Panel>
        </FadeIn>

        <FadeIn delay={0.04}>
          <Panel>
            <PanelHeader
              title={
                <span className="inline-flex items-center gap-2">
                  <Landmark className="size-4 text-soft" /> Bank details
                </span>
              }
              description="Printed in the footer for payment."
            />
            <div className="grid gap-4 p-4">
              <FormGrid cols={2}>
                {text("bankName", "Account name", "Account holder name")}
                {text("ifsc", "IFSC", "11-character IFSC", { upper: true })}
                {text("accountNo", "Account number", "Bank account number")}
                {text("bankBranch", "Bank / branch", "Bank and branch")}
                {text("upiId", "UPI ID", "name@bank")}
              </FormGrid>
            </div>
          </Panel>
        </FadeIn>

        <FadeIn delay={0.08}>
          <Panel>
            <PanelHeader
              title={
                <span className="inline-flex items-center gap-2">
                  <FileText className="size-4 text-soft" /> Defaults for new invoices
                </span>
              }
              description="Existing invoices keep their own notes and terms."
            />
            <div className="grid gap-4 p-4">
              <Field label="Default notes">
                {(p) => (
                  <Textarea
                    {...p}
                    value={form.defaultNotes}
                    onChange={(e) => set("defaultNotes", e.target.value)}
                    placeholder="Notes to include on new invoices"
                  />
                )}
              </Field>
              <Field label="Default terms" hint="One per line.">
                {(p) => (
                  <Textarea
                    {...p}
                    rows={8}
                    value={form.defaultTerms}
                    onChange={(e) => set("defaultTerms", e.target.value)}
                    placeholder="Enter one term per line"
                  />
                )}
              </Field>
            </div>
          </Panel>
        </FadeIn>

        <div className="sticky bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-20 -mx-3 flex items-center justify-end gap-2 border-t border-line bg-[color-mix(in_srgb,var(--panel)_94%,transparent)] px-3 py-2.5 backdrop-blur-md sm:static sm:mx-0 sm:border-0 sm:bg-transparent sm:p-0 sm:backdrop-blur-none">
          {dirty && (
            <Button variant="ghost" onClick={() => setForm(data.settings)}>
              Discard changes
            </Button>
          )}
          <Button type="submit" loading={save.isPending} disabled={!dirty && !save.isPending}>
            <Save /> Save settings
          </Button>
        </div>
      </form>
    </>
  );
}
