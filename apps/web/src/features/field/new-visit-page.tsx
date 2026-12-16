import { nowTimeIst, todayIst } from "@crm/shared/time";
import { useSuspenseQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { ArrowLeft, Play, Search, Sun } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { FadeIn, Reveal } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/display";
import { Field, FormGrid, Input, Select, Textarea } from "@/components/ui/field";
import { ApiError, api, call } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import { type FieldOptions, optionsQuery } from "./api";

const route = getRouteApi("/_app/field-visits/new");

type Lead = FieldOptions["leads"][number];
type Company = FieldOptions["companies"][number];

function leadAddress(l: Lead) {
  return l.companyAddress || l.companyBillingAddress || "";
}

function companyAddress(c: Company) {
  return [c.address || c.billingAddress || "", c.city, c.state].filter(Boolean).join(", ");
}

/** A native select with a filter box above it: works with a thumb and a screen reader. */
function FilteredSelect<T extends { id: number }>({
  id,
  items,
  value,
  onChange,
  label,
  render,
  match,
  placeholder,
  ...aria
}: {
  id: string;
  items: T[];
  value: number | null;
  onChange: (id: number | null) => void;
  label: string;
  render: (item: T) => string;
  match: (item: T, term: string) => boolean;
  placeholder: string;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
}) {
  const [term, setTerm] = useState("");
  const shown = useMemo(() => {
    const t = term.trim().toLowerCase();
    const list = t ? items.filter((i) => match(i, t)) : items;
    const capped = list.slice(0, 300);
    const selected = items.find((i) => i.id === value);
    return selected && !capped.includes(selected) ? [selected, ...capped] : capped;
  }, [items, term, value, match]);
  return (
    <div className="grid gap-2">
      {items.length > 8 && (
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint"
            aria-hidden
          />
          <Input
            type="search"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            placeholder={`Search ${label.toLowerCase()}…`}
            aria-label={`Search ${label.toLowerCase()}`}
            className="pl-9"
          />
        </div>
      )}
      <Select
        id={id}
        {...aria}
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}
        placeholder={placeholder}
        options={shown.map((i) => ({ value: i.id, label: render(i) }))}
      />
    </div>
  );
}

export function NewVisitPage() {
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const me = useMe();
  const isManager = me.role === "manager";
  const { data } = useSuspenseQuery(optionsQuery);

  const initialLead = data.leads.find((l) => l.id === search.leadId) ?? null;
  const initialCompany =
    data.companies.find((c) => c.id === (initialLead?.companyId ?? search.companyId)) ?? null;
  const [form, setForm] = useState(() => ({
    assignedTo: null as number | null,
    leadId: initialLead?.id ?? null,
    companyId: initialCompany?.id ?? null,
    scheduledDate: todayIst(),
    scheduledTime: nowTimeIst(),
    locationAddress:
      (initialLead && leadAddress(initialLead)) || (initialCompany ? companyAddress(initialCompany) : ""),
    contactPerson: initialLead?.name ?? "",
    purpose: "",
  }));
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  // Flask applyLead/applyCompany: a lead selects its company and fills an empty address and contact.
  const chooseLead = (id: number | null) => {
    const lead = data.leads.find((l) => l.id === id);
    setForm((f) => {
      const next = { ...f, leadId: id };
      if (!lead) return next;
      if (lead.companyId) next.companyId = lead.companyId;
      if (!f.locationAddress) next.locationAddress = leadAddress(lead);
      if (!f.contactPerson) next.contactPerson = lead.name;
      return next;
    });
  };
  const chooseCompany = (id: number | null) => {
    const company = data.companies.find((c) => c.id === id);
    setForm((f) => ({
      ...f,
      companyId: id,
      locationAddress: f.locationAddress || (company ? companyAddress(company) : ""),
    }));
  };

  const create = useOptimistic({
    mutationFn: () => call(api.field.visits.$post({ json: form })),
    invalidate: [["field"]],
    success: (r) => r.message,
    onSuccess: (r) => navigate({ to: "/field-visits/$id", params: { id: String(r.id) } }),
  });
  const fieldErrors = create.error instanceof ApiError ? (create.error.fields ?? {}) : {};

  const needsSession = me.role === "field_sales" && !data.activeSession;
  const leadMatch = useRef((l: Lead, t: string) =>
    `${l.name} ${l.companyName ?? ""} ${l.phone}`.toLowerCase().includes(t),
  ).current;
  const companyMatch = useRef((c: Company, t: string) =>
    `${c.name} ${c.city ?? ""}`.toLowerCase().includes(t),
  ).current;

  return (
    <div className="mx-auto w-full max-w-3xl">
      <PageHeader
        back={
          <Button asChild variant="ghost" size="sm" className="-ml-2">
            <Link to="/field-visits">
              <ArrowLeft /> Field Sales
            </Link>
          </Button>
        }
        title={isManager ? "Assign a field visit" : "Independent field visit"}
        subtitle={
          isManager
            ? "Schedule a visit for a Field Sales Executive."
            : "Pick an existing lead or company. Can't find it? Add the lead first so duplicates are caught."
        }
      />

      {needsSession ? <StartDayPrompt /> : null}

      <FadeIn>
        <Panel as="div" className="p-4 sm:p-6">
          <form
            className="grid gap-6"
            onSubmit={(e) => {
              e.preventDefault();
              create.mutate();
            }}
          >
            <fieldset disabled={needsSession} className="grid gap-6 disabled:opacity-60">
              {isManager && (
                <Field label="Field Sales Executive" required error={fieldErrors.assignedTo}>
                  {(p) => (
                    <Select
                      {...p}
                      required
                      value={form.assignedTo ?? ""}
                      onChange={(e) => set("assignedTo", e.target.value ? Number(e.target.value) : null)}
                      placeholder={
                        data.executives.length ? "Choose executive…" : "No Field Sales Executives yet"
                      }
                      options={data.executives.map((x) => ({ value: x.id, label: x.name }))}
                    />
                  )}
                </Field>
              )}

              <section className="grid gap-4">
                <h2 className="text-[13px] font-bold uppercase tracking-wide text-faint">CRM record</h2>
                <FormGrid cols={2}>
                  <Field
                    label="Existing lead"
                    hint="Choosing a lead also selects its company."
                    error={fieldErrors.leadId}
                  >
                    {(p) => (
                      <FilteredSelect
                        {...p}
                        label="Leads"
                        items={data.leads}
                        value={form.leadId}
                        onChange={chooseLead}
                        placeholder="No lead selected"
                        match={leadMatch}
                        render={(l) => [l.name, l.companyName, l.phone].filter(Boolean).join(" · ")}
                      />
                    )}
                  </Field>
                  <Field label="Existing company">
                    {(p) => (
                      <FilteredSelect
                        {...p}
                        label="Companies"
                        items={data.companies}
                        value={form.companyId}
                        onChange={chooseCompany}
                        placeholder="No company selected"
                        match={companyMatch}
                        render={(c) => c.name}
                      />
                    )}
                  </Field>
                </FormGrid>
              </section>

              <section className="grid gap-4">
                <h2 className="text-[13px] font-bold uppercase tracking-wide text-faint">Visit</h2>
                <FormGrid cols={2}>
                  <Field label="Visit date" required error={fieldErrors.scheduledDate}>
                    {(p) => (
                      <Input
                        {...p}
                        type="date"
                        required
                        value={form.scheduledDate}
                        onChange={(e) => set("scheduledDate", e.target.value)}
                      />
                    )}
                  </Field>
                  <Field label="Visit time" required error={fieldErrors.scheduledTime}>
                    {(p) => (
                      <Input
                        {...p}
                        type="time"
                        required
                        value={form.scheduledTime}
                        onChange={(e) => set("scheduledTime", e.target.value)}
                      />
                    )}
                  </Field>
                </FormGrid>
                <Field label="Location / office address" required>
                  {(p) => (
                    <Textarea
                      {...p}
                      required
                      rows={2}
                      placeholder="Street address or landmark"
                      value={form.locationAddress}
                      onChange={(e) => set("locationAddress", e.target.value)}
                    />
                  )}
                </Field>
                <Field label="Contact person">
                  {(p) => (
                    <Input
                      {...p}
                      placeholder="Person expected at the office"
                      autoComplete="off"
                      value={form.contactPerson}
                      onChange={(e) => set("contactPerson", e.target.value)}
                    />
                  )}
                </Field>
                <Field label="Purpose" required>
                  {(p) => (
                    <Textarea
                      {...p}
                      required
                      placeholder="What should this visit accomplish?"
                      value={form.purpose}
                      onChange={(e) => set("purpose", e.target.value)}
                    />
                  )}
                </Field>
              </section>
            </fieldset>

            <div className="flex flex-col-reverse gap-2 border-t border-line pt-4 sm:flex-row sm:justify-end">
              <Button asChild variant="secondary" size="lg">
                <Link to="/field-visits">Cancel</Link>
              </Button>
              <Button type="submit" size="lg" loading={create.isPending} disabled={needsSession}>
                {isManager ? "Assign visit" : "Create visit"}
              </Button>
            </div>
          </form>
        </Panel>
      </FadeIn>
    </div>
  );
}

function StartDayPrompt() {
  const start = useOptimistic({
    mutationFn: () => call(api.field.sessions.$post()),
    invalidate: [["field"]],
    success: (r) => r.message,
  });
  return (
    <Reveal show>
      <Panel
        as="div"
        className="mb-4 flex min-w-0 flex-col gap-3 border-transparent bg-warning-soft p-4 sm:flex-row sm:items-center"
      >
        <span
          className="grid size-10 shrink-0 place-items-center rounded-full bg-panel text-warning"
          aria-hidden
        >
          <Sun className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-bold">Start your day first</p>
          <p className="text-[13.5px] text-soft">
            An independent visit needs an active field-work session. Start it here, then fill in the visit.
          </p>
        </div>
        <Button size="lg" onClick={() => start.mutate()} loading={start.isPending} className="max-sm:w-full">
          <Play /> Start my day
        </Button>
      </Panel>
    </Reveal>
  );
}
