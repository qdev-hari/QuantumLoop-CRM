import { INVOICE_STATES, isInterState, matchOption } from "@crm/shared/enums";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Plus, Save, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { AnimatedList, ListItem, Reveal } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Badge, Panel, PanelHeader } from "@/components/ui/display";
import { Checkbox, Field, FormGrid, Input, Select, Textarea } from "@/components/ui/field";
import { api, call } from "@/lib/api";
import { useOptimistic } from "@/lib/query";
import { cn } from "@/lib/utils";
import { CompanyPicker } from "./company-picker";
import { defaultInvoiceDate, lineAmount, liveSummary, money, pct } from "./money";
import {
  type CompanyOption,
  type CompanySettings,
  fetchCompanyContacts,
  type InvoiceDetail,
} from "./queries";

type ItemRow = { key: string; name: string; code: string; qty: string; rate: string; taxPct: string };

type FormState = {
  invoiceNo: string;
  invoiceDate: string;
  companyId: number | null;
  companyLabel: string;
  billName: string;
  billAddress: string;
  billGstin: string;
  billPan: string;
  billWebsite: string;
  billContactName: string;
  billContactEmail: string;
  billContactPhone: string;
  sameShip: boolean;
  shipName: string;
  shipAddress: string;
  shipGstin: string;
  shipPan: string;
  shipWebsite: string;
  shipState: string;
  cgstPct: string;
  sgstPct: string;
  igstPct: string;
  receivedAmount: string;
  notes: string;
  terms: string;
  items: ItemRow[];
};

let rowSeq = 0;
const rowKey = () => `row-${++rowSeq}`;
const blankRow = (): ItemRow => ({ key: rowKey(), name: "", code: "", qty: "1", rate: "", taxPct: "18" });
const numText = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(n));

export function newInvoiceState(nextNo: string, settings: CompanySettings): FormState {
  return {
    invoiceNo: nextNo,
    invoiceDate: defaultInvoiceDate(),
    companyId: null,
    companyLabel: "",
    billName: "",
    billAddress: "",
    billGstin: "",
    billPan: "",
    billWebsite: "",
    billContactName: "",
    billContactEmail: "",
    billContactPhone: "",
    sameShip: true,
    shipName: "",
    shipAddress: "",
    shipGstin: "",
    shipPan: "",
    shipWebsite: "",
    shipState: "",
    cgstPct: "9",
    sgstPct: "9",
    igstPct: "18",
    receivedAmount: "0",
    notes: settings.defaultNotes,
    terms: settings.defaultTerms,
    items: [blankRow()],
  };
}

export function editInvoiceState(d: InvoiceDetail): FormState {
  const inv = d.invoice;
  const t = (v: string | null) => v ?? "";
  const inter = inv.taxMode === "INTER";
  // As the Flask form: "Same as Bill To" starts ticked when every ship field is blank or equals its bill field.
  const same = (s: string | null, b: string | null) => t(s) === "" || t(s) === t(b);
  const sameShip =
    same(inv.shipName, inv.billName) &&
    same(inv.shipAddress, inv.billAddress) &&
    same(inv.shipGstin, inv.billGstin) &&
    same(inv.shipPan, inv.billPan) &&
    same(inv.shipWebsite, inv.billWebsite);
  return {
    invoiceNo: inv.invoiceNo,
    invoiceDate: inv.invoiceDate,
    companyId: inv.companyId,
    companyLabel: inv.companyName ?? "",
    billName: inv.billName,
    billAddress: t(inv.billAddress),
    billGstin: t(inv.billGstin),
    billPan: t(inv.billPan),
    billWebsite: t(inv.billWebsite),
    billContactName: t(inv.billContactName),
    billContactEmail: t(inv.billContactEmail),
    billContactPhone: t(inv.billContactPhone),
    sameShip,
    shipName: t(inv.shipName),
    shipAddress: t(inv.shipAddress),
    shipGstin: t(inv.shipGstin),
    shipPan: t(inv.shipPan),
    shipWebsite: t(inv.shipWebsite),
    shipState: t(inv.shipState),
    cgstPct: inter ? "9" : numText(inv.cgstPct),
    sgstPct: inter ? "9" : numText(inv.sgstPct),
    igstPct: inter ? numText(inv.igstPct) : "18",
    receivedAmount: numText(inv.receivedAmount),
    notes: t(inv.notes),
    terms: t(inv.terms),
    items: d.items.length
      ? d.items.map((x) => ({
          key: rowKey(),
          name: x.itemName,
          code: x.code ?? "",
          qty: numText(x.qty),
          rate: numText(x.rate),
          taxPct: numText(x.taxPct),
        }))
      : [blankRow()],
  };
}

function toBody(f: FormState) {
  const ship = f.sameShip
    ? {
        shipName: f.billName,
        shipAddress: f.billAddress,
        shipGstin: f.billGstin,
        shipPan: f.billPan,
        shipWebsite: f.billWebsite,
      }
    : {
        shipName: f.shipName,
        shipAddress: f.shipAddress,
        shipGstin: f.shipGstin,
        shipPan: f.shipPan,
        shipWebsite: f.shipWebsite,
      };
  return {
    invoiceNo: f.invoiceNo,
    invoiceDate: f.invoiceDate,
    companyId: f.companyId,
    billName: f.billName,
    billAddress: f.billAddress,
    billGstin: f.billGstin,
    billPan: f.billPan,
    billWebsite: f.billWebsite,
    billContactName: f.billContactName,
    billContactEmail: f.billContactEmail,
    billContactPhone: f.billContactPhone,
    ...ship,
    shipState: f.shipState,
    cgstPct: f.cgstPct,
    sgstPct: f.sgstPct,
    igstPct: f.igstPct,
    receivedAmount: f.receivedAmount,
    notes: f.notes,
    terms: f.terms,
    items: f.items.map((x) => ({ name: x.name, code: x.code, qty: x.qty, rate: x.rate, taxPct: x.taxPct })),
  };
}

export function InvoiceForm({
  initial,
  homeState,
  invoiceId,
  renewalId,
}: {
  initial: FormState;
  /** The state the company sells from, by its GSTIN; "" until one is entered. */
  homeState: string;
  invoiceId?: number;
  /** The renewal this new invoice is for; saving links the two. */
  renewalId?: number;
}) {
  const editing = invoiceId !== undefined;
  const [form, setForm] = useState(initial);
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((f) => ({ ...f, [key]: value }));
  const navigate = useNavigate();
  const qc = useQueryClient();
  const pickedCompany = useRef<number | null>(initial.companyId);

  const save = useOptimistic({
    mutationFn: () =>
      editing
        ? call(api.invoices[":id"].$patch({ param: { id: String(invoiceId) }, json: toBody(form) }))
        : call(api.invoices.$post({ json: { ...toBody(form), ...(renewalId ? { renewalId } : {}) } })),
    invalidate: [["invoices"], ["companies"], ["renewals"]],
    success: (r) => r.message,
    onSuccess: (r) => {
      qc.removeQueries({ queryKey: ["invoices", "detail", r.id] });
      navigate({ to: "/invoices/$id", params: { id: String(r.id) } });
    },
  });

  const chooseCompany = (c: CompanyOption) => {
    pickedCompany.current = c.id;
    setForm((f) => ({
      ...f,
      companyId: c.id,
      companyLabel: c.name,
      billName: c.name,
      billAddress: c.billingAddress || c.address || "",
      billGstin: c.gstin ?? "",
      billPan: c.pan ?? "",
      billWebsite: c.website ?? "",
      billContactName: "",
      billContactEmail: "",
      billContactPhone: "",
      // As in Flask: with "Same as Bill To" on, the company's state picks the shipping state.
      shipState: f.sameShip ? matchOption(INVOICE_STATES, c.state) : f.shipState,
    }));
    fetchCompanyContacts(c.id)
      .then(({ contacts }) => {
        if (pickedCompany.current !== c.id) return;
        const primary = contacts.find((x) => x.isPrimary) ?? contacts[0];
        if (primary)
          setForm((f) => ({
            ...f,
            billContactName: primary.name ?? "",
            billContactEmail: primary.email ?? "",
            billContactPhone: primary.phone ?? "",
          }));
      })
      .catch(() => {});
  };

  const setItem = (key: string, patch: Partial<ItemRow>) =>
    setForm((f) => ({ ...f, items: f.items.map((x) => (x.key === key ? { ...x, ...patch } : x)) }));
  const addItem = () => setForm((f) => ({ ...f, items: [...f.items, blankRow()] }));
  const removeItem = (key: string) =>
    setForm((f) => (f.items.length > 1 ? { ...f, items: f.items.filter((x) => x.key !== key) } : f));

  const summary = liveSummary(form, homeState);
  const inter = isInterState(form.shipState, homeState);
  const stateListed = form.shipState === "" || (INVOICE_STATES as readonly string[]).includes(form.shipState);
  const cancelLink = editing ? (
    <Link to="/invoices/$id" params={{ id: String(invoiceId) }}>
      Cancel
    </Link>
  ) : (
    <Link to="/invoices">Cancel</Link>
  );
  const submitLabel = editing ? "Save changes" : "Create invoice";

  return (
    <>
      <PageHeader
        back={
          editing ? (
            <Link
              to="/invoices/$id"
              params={{ id: String(invoiceId) }}
              className="inline-flex min-h-8 items-center gap-1 text-[13px] font-semibold text-soft hover:text-ink"
            >
              <ArrowLeft className="size-4" /> {initial.invoiceNo}
            </Link>
          ) : (
            <Link
              to="/invoices"
              className="inline-flex min-h-8 items-center gap-1 text-[13px] font-semibold text-soft hover:text-ink"
            >
              <ArrowLeft className="size-4" /> Invoices
            </Link>
          )
        }
        title={editing ? "Edit invoice" : "Create invoice"}
        subtitle={
          editing
            ? `Changes are saved to ${initial.invoiceNo} and appear on its PDF the next time it is downloaded.`
            : "Select a saved company to prefill billing details, then edit any field if their GST or contact details have changed."
        }
      />

      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(undefined);
        }}
      >
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,21rem)] lg:gap-5 2xl:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
          <div className="grid min-w-0 content-start gap-4 lg:gap-5">
            <Panel>
              <PanelHeader title="Invoice" />
              <div className="p-4">
                <FormGrid cols={2}>
                  <Field
                    label="Invoice no."
                    required
                    hint={editing ? undefined : "Suggested next number. Leave blank to number it on save."}
                  >
                    {(p) => (
                      <Input
                        {...p}
                        value={form.invoiceNo}
                        onChange={(e) => set("invoiceNo", e.target.value)}
                        placeholder="e.g. QL/26-27/00001"
                        required={editing}
                      />
                    )}
                  </Field>
                  <Field label="Invoice date" required>
                    {(p) => (
                      <Input
                        {...p}
                        value={form.invoiceDate}
                        onChange={(e) => set("invoiceDate", e.target.value)}
                        placeholder="DD/MM/YYYY h:mm AM"
                        required
                      />
                    )}
                  </Field>
                </FormGrid>
              </div>
            </Panel>

            <Panel>
              <PanelHeader title="Bill to" />
              <div className="grid gap-4 p-4">
                <Field
                  label="Saved company"
                  hint="Prefilled fields stay editable. Edits affect this invoice only, not the saved company or contact."
                >
                  {(p) => (
                    <CompanyPicker
                      id={p.id}
                      value={form.companyId}
                      label={form.companyLabel}
                      onSelect={chooseCompany}
                      onClear={() => {
                        pickedCompany.current = null;
                        setForm((f) => ({ ...f, companyId: null, companyLabel: "" }));
                      }}
                    />
                  )}
                </Field>
                <FormGrid cols={2}>
                  <Field label="Billing company" required>
                    {(p) => (
                      <Input
                        {...p}
                        value={form.billName}
                        onChange={(e) => set("billName", e.target.value)}
                        placeholder="Registered company name"
                        required
                      />
                    )}
                  </Field>
                  <Field label="Website">
                    {(p) => (
                      <Input
                        {...p}
                        value={form.billWebsite}
                        onChange={(e) => set("billWebsite", e.target.value)}
                        placeholder="company.com"
                      />
                    )}
                  </Field>
                </FormGrid>
                <Field label="Billing address">
                  {(p) => (
                    <Textarea
                      {...p}
                      value={form.billAddress}
                      onChange={(e) => set("billAddress", e.target.value)}
                      placeholder="Billing street, city and postal code"
                    />
                  )}
                </Field>
                <FormGrid cols={2}>
                  <Field label="GSTIN">
                    {(p) => (
                      <Input
                        {...p}
                        value={form.billGstin}
                        onChange={(e) => set("billGstin", e.target.value.toUpperCase())}
                        placeholder="Billing GSTIN"
                        autoCapitalize="characters"
                      />
                    )}
                  </Field>
                  <Field label="PAN">
                    {(p) => (
                      <Input
                        {...p}
                        value={form.billPan}
                        onChange={(e) => set("billPan", e.target.value.toUpperCase())}
                        placeholder="Billing PAN"
                        autoCapitalize="characters"
                      />
                    )}
                  </Field>
                </FormGrid>
                <FormGrid cols={3}>
                  <Field label="Contact person">
                    {(p) => (
                      <Input
                        {...p}
                        value={form.billContactName}
                        onChange={(e) => set("billContactName", e.target.value)}
                        placeholder="Full name"
                        autoComplete="off"
                      />
                    )}
                  </Field>
                  <Field label="Contact email">
                    {(p) => (
                      <Input
                        {...p}
                        type="email"
                        value={form.billContactEmail}
                        onChange={(e) => set("billContactEmail", e.target.value)}
                        placeholder="name@company.com"
                        autoComplete="off"
                      />
                    )}
                  </Field>
                  <Field label="Contact phone">
                    {(p) => (
                      <Input
                        {...p}
                        type="tel"
                        value={form.billContactPhone}
                        onChange={(e) => set("billContactPhone", e.target.value)}
                        placeholder="Phone number"
                        autoComplete="off"
                      />
                    )}
                  </Field>
                </FormGrid>
              </div>
            </Panel>

            <Panel>
              <PanelHeader
                title="Ship to"
                actions={
                  <Checkbox
                    label="Same as Bill To"
                    checked={form.sameShip}
                    onChange={(e) => {
                      const on = e.target.checked;
                      setForm((f) =>
                        on
                          ? {
                              ...f,
                              sameShip: true,
                              shipName: f.billName,
                              shipAddress: f.billAddress,
                              shipGstin: f.billGstin,
                              shipPan: f.billPan,
                              shipWebsite: f.billWebsite,
                            }
                          : { ...f, sameShip: false },
                      );
                    }}
                  />
                }
              />
              <div className="grid gap-4 p-4">
                <Field
                  label="Shipping state"
                  hint={
                    homeState === ""
                      ? "Enter your GSTIN under Invoice settings: it says which state you sell from, and so when IGST applies. Until then CGST + SGST applies."
                      : form.shipState === ""
                        ? "Select a shipping state to determine CGST + SGST or IGST. With no state, CGST + SGST applies."
                        : inter
                          ? `Inter-state (${homeState} to ${form.shipState}): IGST applies.`
                          : `Intra-state (${homeState}): CGST + SGST applies.`
                  }
                >
                  {(p) => (
                    <Select
                      {...p}
                      value={form.shipState}
                      onChange={(e) => set("shipState", e.target.value)}
                      placeholder="Select a state"
                      options={INVOICE_STATES}
                    >
                      {!stateListed && (
                        <option value={form.shipState}>{form.shipState} (saved earlier)</option>
                      )}
                    </Select>
                  )}
                </Field>
                <Reveal show={!form.sameShip}>
                  <div className="grid gap-4">
                    <FormGrid cols={2}>
                      <Field label="Company">
                        {(p) => (
                          <Input
                            {...p}
                            value={form.shipName}
                            onChange={(e) => set("shipName", e.target.value)}
                            placeholder="Recipient or company name"
                          />
                        )}
                      </Field>
                      <Field label="Website">
                        {(p) => (
                          <Input
                            {...p}
                            value={form.shipWebsite}
                            onChange={(e) => set("shipWebsite", e.target.value)}
                            placeholder="company.com"
                          />
                        )}
                      </Field>
                    </FormGrid>
                    <Field label="Address">
                      {(p) => (
                        <Textarea
                          {...p}
                          value={form.shipAddress}
                          onChange={(e) => set("shipAddress", e.target.value)}
                          placeholder="Delivery street, city and postal code"
                        />
                      )}
                    </Field>
                    <FormGrid cols={2}>
                      <Field label="GSTIN">
                        {(p) => (
                          <Input
                            {...p}
                            value={form.shipGstin}
                            onChange={(e) => set("shipGstin", e.target.value.toUpperCase())}
                            placeholder="Recipient GSTIN"
                          />
                        )}
                      </Field>
                      <Field label="PAN">
                        {(p) => (
                          <Input
                            {...p}
                            value={form.shipPan}
                            onChange={(e) => set("shipPan", e.target.value.toUpperCase())}
                            placeholder="Recipient PAN"
                          />
                        )}
                      </Field>
                    </FormGrid>
                    <p className="text-[12.5px] text-faint">
                      Empty fields print the Bill To value on the PDF.
                    </p>
                  </div>
                </Reveal>
              </div>
            </Panel>

            <ItemsEditor
              items={form.items}
              onChange={setItem}
              onAdd={addItem}
              onRemove={removeItem}
              mixedRates={summary.mixedRates}
              headerPct={summary.headerPct}
            />

            <Panel>
              <PanelHeader title="Tax and payment" />
              <div className="grid gap-4 p-4">
                <FormGrid cols={3}>
                  <Field label="CGST %" hint={inter ? "Not used for inter-state" : undefined}>
                    {(p) => (
                      <Input
                        {...p}
                        type="number"
                        inputMode="decimal"
                        step="0.01"
                        value={form.cgstPct}
                        onChange={(e) => set("cgstPct", e.target.value)}
                        disabled={inter}
                        placeholder="9"
                      />
                    )}
                  </Field>
                  <Field label="SGST %" hint={inter ? "Not used for inter-state" : undefined}>
                    {(p) => (
                      <Input
                        {...p}
                        type="number"
                        inputMode="decimal"
                        step="0.01"
                        value={form.sgstPct}
                        onChange={(e) => set("sgstPct", e.target.value)}
                        disabled={inter}
                        placeholder="9"
                      />
                    )}
                  </Field>
                  <Field label="IGST %" hint={inter ? undefined : "Only for inter-state"}>
                    {(p) => (
                      <Input
                        {...p}
                        type="number"
                        inputMode="decimal"
                        step="0.01"
                        value={form.igstPct}
                        onChange={(e) => set("igstPct", e.target.value)}
                        disabled={!inter}
                        placeholder="18"
                      />
                    )}
                  </Field>
                </FormGrid>
                <FormGrid cols={3}>
                  <Field label="Amount already received">
                    {(p) => (
                      <Input
                        {...p}
                        type="number"
                        inputMode="decimal"
                        step="0.01"
                        value={form.receivedAmount}
                        onChange={(e) => set("receivedAmount", e.target.value)}
                        placeholder="0"
                      />
                    )}
                  </Field>
                </FormGrid>
              </div>
            </Panel>

            <Panel>
              <PanelHeader title="Notes and terms" />
              <div className="grid gap-4 p-4">
                <Field label="Notes">
                  {(p) => (
                    <Textarea
                      {...p}
                      value={form.notes}
                      onChange={(e) => set("notes", e.target.value)}
                      placeholder="Notes for the recipient"
                    />
                  )}
                </Field>
                <Field label="Terms" hint="One per line. Each line prints as a bullet on the PDF.">
                  {(p) => (
                    <Textarea
                      {...p}
                      rows={7}
                      value={form.terms}
                      onChange={(e) => set("terms", e.target.value)}
                      placeholder="Enter one term per line"
                    />
                  )}
                </Field>
              </div>
            </Panel>
          </div>

          <aside className="min-w-0 lg:sticky lg:top-20 lg:self-start">
            <LiveSummary summary={summary} />
            <div className="mt-4 hidden gap-2 lg:grid">
              <Button type="submit" size="lg" loading={save.isPending}>
                <Save /> {submitLabel}
              </Button>
              <Button variant="ghost" asChild>
                {cancelLink}
              </Button>
            </div>
          </aside>
        </div>

        {/* Phones and tablets: actions stay in reach above the tab bar. */}
        <div className="sticky bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-20 -mx-3 mt-4 flex items-center gap-2 border-t border-line bg-[color-mix(in_srgb,var(--panel)_94%,transparent)] px-3 py-2.5 backdrop-blur-md sm:bottom-0 sm:-mx-6 sm:px-6 lg:hidden">
          <div className="min-w-0 flex-1">
            <p className="text-[11.5px] font-semibold text-faint">Balance</p>
            <p className="tabular truncate text-[15px] font-bold">{money(summary.balance)}</p>
          </div>
          <Button variant="ghost" asChild>
            {cancelLink}
          </Button>
          <Button type="submit" loading={save.isPending}>
            <Save /> {submitLabel}
          </Button>
        </div>
      </form>
    </>
  );
}

function ItemsEditor({
  items,
  onChange,
  onAdd,
  onRemove,
  mixedRates,
  headerPct,
}: {
  items: ItemRow[];
  onChange: (key: string, patch: Partial<ItemRow>) => void;
  onAdd: () => void;
  onRemove: (key: string) => void;
  mixedRates: boolean;
  headerPct: number;
}) {
  // Container queries: a one-line grid only when the panel itself is wide enough.
  const label = "text-[12px] font-semibold text-soft @3xl:sr-only";
  return (
    <Panel className="@container">
      <PanelHeader
        title="Items"
        actions={
          <Button variant="secondary" size="sm" onClick={onAdd}>
            <Plus /> Add item
          </Button>
        }
      />
      <div className="hidden grid-cols-[minmax(0,1fr)_minmax(0,6.5rem)_minmax(0,5rem)_minmax(0,7rem)_minmax(0,4.75rem)_minmax(0,7.5rem)_2.5rem] gap-2 border-b border-line bg-panel-tint px-4 py-2 text-[12px] font-bold uppercase tracking-wide text-faint @3xl:grid">
        <span>Item / service</span>
        <span>SAC / code</span>
        <span className="text-right">Qty</span>
        <span className="text-right">Rate</span>
        <span className="text-right">Tax %</span>
        <span className="text-right">Amount</span>
        <span className="sr-only">Remove</span>
      </div>
      <AnimatedList as="ol" className="divide-y divide-line">
        {items.map((it, i) => {
          const n = i + 1;
          return (
            <ListItem
              key={it.key}
              className="grid grid-cols-[repeat(6,minmax(0,1fr))] items-end gap-x-2 gap-y-3 px-4 py-3.5 @3xl:grid-cols-[minmax(0,1fr)_minmax(0,6.5rem)_minmax(0,5rem)_minmax(0,7rem)_minmax(0,4.75rem)_minmax(0,7.5rem)_2.5rem] @3xl:items-center @3xl:py-2.5"
            >
              <label className="col-span-6 grid min-w-0 gap-1 @md:col-span-4 @3xl:col-span-1">
                <span className={label}>Item {n}</span>
                <Input
                  value={it.name}
                  onChange={(e) => onChange(it.key, { name: e.target.value })}
                  placeholder="Item / service"
                  required
                  aria-label={`Item ${n} name`}
                />
              </label>
              <label className="col-span-6 grid min-w-0 gap-1 @md:col-span-2 @3xl:col-span-1">
                <span className={label}>SAC / code</span>
                <Input
                  value={it.code}
                  onChange={(e) => onChange(it.key, { code: e.target.value })}
                  placeholder="SAC / code"
                  aria-label={`Item ${n} SAC or code`}
                />
              </label>
              <label className="col-span-2 grid min-w-0 gap-1 @3xl:col-span-1">
                <span className={label}>Qty</span>
                <Input
                  type="number"
                  inputMode="decimal"
                  min="0.01"
                  step="0.01"
                  className="text-right"
                  value={it.qty}
                  onChange={(e) => onChange(it.key, { qty: e.target.value })}
                  placeholder="Qty"
                  aria-label={`Item ${n} quantity`}
                />
              </label>
              <label className="col-span-2 grid min-w-0 gap-1 @3xl:col-span-1">
                <span className={label}>Rate (₹)</span>
                <Input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="0.01"
                  className="text-right"
                  value={it.rate}
                  onChange={(e) => onChange(it.key, { rate: e.target.value })}
                  placeholder="Rate"
                  aria-label={`Item ${n} rate`}
                />
              </label>
              <label className="col-span-2 grid min-w-0 gap-1 @3xl:col-span-1">
                <span className={label}>Tax %</span>
                <Input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="0.01"
                  className="text-right"
                  value={it.taxPct}
                  onChange={(e) => onChange(it.key, { taxPct: e.target.value })}
                  placeholder="Tax %"
                  aria-label={`Item ${n} tax percent`}
                />
              </label>
              <div className="col-span-5 flex min-h-10 items-center justify-between gap-2 @3xl:col-span-1 @3xl:justify-end">
                <span className="text-[12px] font-semibold text-soft @3xl:sr-only">Amount</span>
                <span className="tabular truncate text-[14px] font-semibold">{money(lineAmount(it))}</span>
              </div>
              <div className="col-span-1 flex justify-end">
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => onRemove(it.key)}
                  disabled={items.length <= 1}
                  aria-label={`Remove item ${n}`}
                  className="text-soft hover:text-danger"
                >
                  <Trash2 />
                </Button>
              </div>
            </ListItem>
          );
        })}
      </AnimatedList>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2.5">
        <Button variant="ghost" size="sm" onClick={onAdd}>
          <Plus /> Add another item
        </Button>
        {mixedRates && (
          <p className="max-w-md text-[12.5px] text-faint">
            Line amounts use each line's own tax %. Totals use the invoice's {pct(headerPct)}, as on the PDF.
          </p>
        )}
      </div>
    </Panel>
  );
}

function LiveSummary({ summary: s }: { summary: ReturnType<typeof liveSummary> }) {
  const row = (label: React.ReactNode, value: number) => (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-soft">{label}</dt>
      <dd className="tabular">{money(value)}</dd>
    </div>
  );
  return (
    <Panel>
      <PanelHeader
        title="Summary"
        actions={<Badge tone={s.inter ? "blue" : "accent"}>{s.inter ? "IGST" : "CGST + SGST"}</Badge>}
      />
      <dl className="grid gap-2.5 px-4 py-4 text-[14px]" aria-live="polite">
        {row("Taxable amount", s.taxable)}
        {s.inter ? (
          row(`IGST @ ${pct(s.igstPct)}`, s.igst)
        ) : (
          <>
            {row(`CGST @ ${pct(s.cgstPct)}`, s.cgst)}
            {row(`SGST @ ${pct(s.sgstPct)}`, s.sgst)}
          </>
        )}
        <div className="flex items-baseline justify-between gap-3 border-t border-line pt-2.5 font-bold">
          <dt>Total amount</dt>
          <dd className="tabular">{money(s.total)}</dd>
        </div>
        {row("Received", s.received)}
        <div className="flex items-baseline justify-between gap-3 border-t border-line pt-2.5 text-[16px] font-bold">
          <dt>Balance</dt>
          <dd className={cn("tabular", s.balance > 0.004 ? "text-warning" : "text-success")}>
            {money(s.balance)}
          </dd>
        </div>
      </dl>
    </Panel>
  );
}
