import { MODULE_REQUIRES, MODULES, type ModuleKey, withRequiredModules } from "@crm/shared/access";
import { COMPANY_TEMPLATES, type CompanyTemplate, TEMPLATE_KEYS } from "@crm/shared/templates";
import { useQuery } from "@tanstack/react-query";
import {
  Building2,
  ExternalLink,
  Eye,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { PageHeader } from "@/components/layout/shell-frame";
import { AnimatedList, ListItem } from "@/components/motion";
import { type Ask, AskDialog } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Badge, EmptyState, Panel, type Tone } from "@/components/ui/display";
import { Checkbox, Field, FormGrid, Input, Select, Textarea } from "@/components/ui/field";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { Segmented } from "@/components/ui/segmented";
import { ApiError, call, errorMessage } from "@/lib/api";
import { queryClient, useOptimistic } from "@/lib/query";
import { cn, formatDateTime, plural } from "@/lib/utils";
import {
  BILLING,
  type Company,
  day,
  megabytes,
  PLATFORM,
  perPeriod,
  plansQuery,
  platform,
  tenantsQuery,
} from "./api";
import { CompanyPicture, HEADS, LoadingRows, SearchBox, ShownOnce } from "./bits";

const STATUS: Record<Company["status"], { label: string; tone: Tone }> = {
  active: { label: "Active", tone: "success" },
  suspended: { label: "Paused", tone: "warning" },
  creating: { label: "Being created", tone: "neutral" },
  failed: { label: "Not finished", tone: "danger" },
};
const GROUPS = [...new Set(MODULES.map((m) => m.group))];
const CHANGED = PLATFORM;
type Show = "all" | "active" | "suspended" | "due" | "trial" | "help";
const SHOWS: Array<{ value: Show; label: string }> = [
  { value: "all", label: "All" },
  { value: "active", label: "Active" },
  { value: "suspended", label: "Paused" },
  { value: "due", label: "Payment due" },
  { value: "trial", label: "On trial" },
  { value: "help", label: "Asking for help" },
];
function shows(t: Company, show: Show) {
  if (show === "active" || show === "suspended") return t.status === show;
  if (show === "due") return ["due_soon", "overdue", "unpaid"].includes(t.billing.state);
  if (show === "trial") return t.billing.onTrial;
  if (show === "help") return t.openHelp > 0;
  return true;
}
const address = (t: Pick<Company, "url">) => t.url.replace(/^https?:\/\//, "");

/** Everything that can be done to a company, in one menu, with the dialogs it opens. */
export function useCompanyActions() {
  const [editing, setEditing] = useState<Company | "new" | null>(null);
  const [pausing, setPausing] = useState<Company | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const act = useOptimistic({
    mutationFn: ({ id, what }: { id: number; what: "resume" | "retry" | "keep" }) =>
      call(platform.tenants[":id"][what].$post({ param: { id: String(id) } })),
    invalidate: CHANGED,
    success: (r) => r.message,
  });
  const resume = async (t: Company) => {
    const ok = await confirmAction({
      title: `Resume ${t.name}?`,
      description: "Everyone there can sign in and work again.",
      confirmLabel: "Resume",
    });
    if (ok) act.mutate({ id: t.id, what: "resume" });
  };
  const menu = (t: Company, inList = true) => (
    <Menu>
      <MenuTrigger asChild>
        <Button
          variant={inList ? "ghost" : "secondary"}
          size={inList ? "icon-sm" : "icon"}
          aria-label={`Actions for ${t.name}`}
          loading={act.isPending && act.variables?.id === t.id}
        >
          <MoreHorizontal />
        </Button>
      </MenuTrigger>
      <MenuContent>
        {inList && (
          <MenuItem onSelect={() => setEditing(t)}>
            <Pencil /> Edit
          </MenuItem>
        )}
        <MenuItem onSelect={() => window.open(t.url, "_blank", "noreferrer")}>
          <ExternalLink /> Open its CRM
        </MenuItem>
        {t.status === "active" && t.usage?.supportUntil && (
          <MenuItem onSelect={() => setAsk(visitAsk(t))}>
            <Eye /> Look in
          </MenuItem>
        )}
        {(t.status === "failed" || t.status === "creating") && (
          <MenuItem onSelect={() => act.mutate({ id: t.id, what: "retry" })}>
            <RotateCcw /> Try creating it again
          </MenuItem>
        )}
        {!t.isPrimary && <MenuSeparator />}
        {t.status === "active" && !t.isPrimary && (
          <MenuItem onSelect={() => setPausing(t)}>
            <Pause /> Pause
          </MenuItem>
        )}
        {t.status === "suspended" && !t.deleteAfter && (
          <MenuItem onSelect={() => void resume(t)}>
            <Play /> Resume
          </MenuItem>
        )}
        {t.deleteAfter ? (
          <MenuItem onSelect={() => act.mutate({ id: t.id, what: "keep" })}>
            <RotateCcw /> Keep it
          </MenuItem>
        ) : (
          (t.status === "suspended" || t.status === "failed") &&
          !t.isPrimary && (
            <MenuItem danger onSelect={() => setAsk(deleteAsk(t))}>
              <Trash2 /> Delete
            </MenuItem>
          )
        )}
      </MenuContent>
    </Menu>
  );
  const dialogs = (
    <>
      {editing && (
        <CompanyDialog company={editing === "new" ? null : editing} onClose={() => setEditing(null)} />
      )}
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
      {pausing && <PauseDialog company={pausing} onClose={() => setPausing(null)} />}
    </>
  );
  return { menu, dialogs, edit: setEditing };
}

/** Why a company is not simply working: paused, waiting to be deleted, or not finished. */
export function CompanyNotes({ t }: { t: Company }) {
  return (
    <>
      {t.status === "suspended" && (
        <p className="break-words text-[12.5px] text-warning">Paused: {t.suspendReason}</p>
      )}
      {t.deleteAfter && (
        <p className="text-[12.5px] font-semibold text-danger">
          Will be deleted for good on {formatDateTime(t.deleteAfter)}
        </p>
      )}
      {t.lastError && (
        <p className="break-words text-[12.5px] text-danger" role="alert">
          {t.lastError}
        </p>
      )}
    </>
  );
}

const GRID =
  "lg:grid lg:grid-cols-[minmax(0,2.2fr)_minmax(0,1.3fr)_minmax(0,0.8fr)_minmax(0,1.8fr)_minmax(0,0.7fr)_minmax(0,0.9fr)_2rem] lg:items-center lg:gap-4";

export function Companies() {
  const { data, error } = useQuery(tenantsQuery);
  const { data: planData } = useQuery(plansQuery);
  const [q, setQ] = useState("");
  const [show, setShow] = useState<Show>("all");
  const [plan, setPlan] = useState("");
  const all = data?.tenants ?? [];
  const list = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (data?.tenants ?? []).filter(
      (t) =>
        shows(t, show) &&
        (!plan || String(t.billing.planId ?? "") === plan) &&
        (!term || `${t.name} ${t.slug} ${t.adminEmail ?? ""} ${t.notes}`.toLowerCase().includes(term)),
    );
  }, [data, q, show, plan]);
  const { menu, dialogs, edit } = useCompanyActions();
  const filtered = q || plan || show !== "all";
  const clear = () => {
    setQ("");
    setPlan("");
    setShow("all");
  };

  return (
    <>
      <PageHeader
        title="Companies"
        subtitle="Each has its own database, files and address. You see their records only if a manager there lets support in."
        actions={
          <Button onClick={() => edit("new")}>
            <Plus /> New company
          </Button>
        }
      />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
        <Segmented
          label="Which companies"
          value={show}
          onChange={setShow}
          className="justify-self-start"
          options={SHOWS.map((s) => ({ ...s, count: all.filter((t) => shows(t, s.value)).length }))}
        />
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <SearchBox
            label="Search companies"
            placeholder="Search name, address, email or note"
            value={q}
            onChange={setQ}
          />
          <Select
            aria-label="Filter by plan"
            value={plan}
            onChange={(e) => setPlan(e.target.value)}
            placeholder="Plan: all"
            options={(planData?.plans ?? []).map((p) => ({ value: String(p.id), label: p.name }))}
            className="w-48"
          />
          {filtered && (
            <Button variant="ghost" onClick={clear}>
              <X /> Clear
            </Button>
          )}
        </div>
      </div>
      <Panel className="mt-4 overflow-hidden">
        <div className={cn(HEADS, GRID)} aria-hidden>
          <span>Company</span>
          <span>Status</span>
          <span>Users</span>
          <span>Plan</span>
          <span className="text-right">Data</span>
          <span>Since</span>
          <span />
        </div>
        {error ? (
          <EmptyState title="The companies could not be loaded">{errorMessage(error)}</EmptyState>
        ) : !data ? (
          <LoadingRows />
        ) : !list.length ? (
          <EmptyState
            icon={<Building2 />}
            title="No companies match"
            action={
              <Button variant="secondary" onClick={clear}>
                Clear filters
              </Button>
            }
          />
        ) : (
          <AnimatedList className="divide-y divide-line">
            {list.map((t) => (
              <ListItem key={t.id} className="relative transition-colors hover:bg-panel-tint">
                <CompanyRow t={t} menu={menu(t)} />
              </ListItem>
            ))}
          </AnimatedList>
        )}
      </Panel>
      {dialogs}
    </>
  );
}

function CompanyRow({ t, menu }: { t: Company; menu: React.ReactNode }) {
  const link = (
    <a
      href={`#company/${t.id}`}
      className="truncate font-bold after:absolute after:inset-0 after:content-[''] hover:text-link focus-visible:outline-none"
    >
      {t.name}
    </a>
  );
  const badges = (
    <>
      {t.isPrimary && <Badge tone="accent">Runs this platform</Badge>}
      {t.openHelp > 0 && <Badge tone="warning">{plural(t.openHelp, "help request")}</Badge>}
    </>
  );
  const users = t.usage
    ? t.maxUsers
      ? `${t.usage.activeUsers} of ${t.maxUsers}`
      : t.usage.activeUsers
    : "—";
  const b = t.billing;
  const plan =
    b.state === "none" ? (
      <span className="text-faint">—</span>
    ) : (
      <span className="min-w-0">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate">{b.planName ?? perPeriod(b.price, b.period)}</span>
          <Badge tone={BILLING[b.state].tone}>{BILLING[b.state].label}</Badge>
        </span>
        {b.dueOn && (
          <span className="block truncate text-[12.5px] text-soft">
            {b.onTrial ? "Trial" : "Paid"} until {day(b.dueOn)}
          </span>
        )}
      </span>
    );
  const status = <Badge tone={STATUS[t.status].tone}>{STATUS[t.status].label}</Badge>;
  const actions = <div className="relative z-10">{menu}</div>;
  return (
    <>
      <div className={cn("hidden px-4 py-2.5 text-[13.5px]", GRID)}>
        <div className="flex min-w-0 items-center gap-3">
          <CompanyPicture id={t.id} name={t.name} />
          <div className="min-w-0">
            <div className="flex min-w-0">{link}</div>
            <p className="truncate text-[12.5px] text-soft">{address(t)}</p>
            <CompanyNotes t={t} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {status}
          {badges}
        </div>
        <span className="tabular">{users}</span>
        {plan}
        <span className="tabular text-right text-soft">{t.usage ? megabytes(t.usage.bytes) : "—"}</span>
        <span className="tabular text-soft">{day(t.createdAt)}</span>
        {actions}
      </div>
      <div className="flex min-w-0 gap-3 px-4 py-3 text-[13.5px] lg:hidden">
        <CompanyPicture id={t.id} name={t.name} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0">{link}</div>
          <p className="truncate text-[13px] text-soft">{address(t)}</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {status}
            {badges}
          </div>
          <div className="mt-1.5 grid gap-1 text-[12.5px] text-soft">
            <span className="tabular">{users} active users</span>
            {b.state !== "none" && plan}
          </div>
          <CompanyNotes t={t} />
        </div>
        {actions}
      </div>
    </>
  );
}

export { STATUS };

const refreshCompanies = () => {
  for (const queryKey of CHANGED) queryClient.invalidateQueries({ queryKey });
};

const deleteAsk = (t: Company): Ask => ({
  title: `Delete ${t.name}?`,
  description:
    "After 7 days its database, files and sign-ins are deleted for good. Until then you can keep it.",
  submit: "Delete in 7 days",
  danger: true,
  fields: [
    { key: "name", label: "Type the company's name", hint: t.name, required: true },
    { key: "reason", label: "Reason", hint: "Only super admins see this.", required: true },
  ],
  send: (v) =>
    call(
      platform.tenants[":id"].delete.$post({
        param: { id: String(t.id) },
        json: { name: v.name!, reason: v.reason! },
      }),
    ),
  onDone: refreshCompanies,
});

const visitAsk = (t: Company): Ask => ({
  title: `Look in at ${t.name}`,
  description: "View only. The company sees who looked in, when and why.",
  submit: "Open",
  fields: [
    { key: "reason", label: "Why", hint: "For example: their report shows no visits.", required: true },
  ],
  send: async (v) => {
    const { url } = await call(
      platform.tenants[":id"].support.$post({ param: { id: String(t.id) }, json: { reason: v.reason! } }),
    );
    window.location.href = url;
    return {};
  },
  onDone: refreshCompanies,
});

function PauseDialog({ company, onClose }: { company: Company; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const pause = useOptimistic({
    mutationFn: () =>
      call(platform.tenants[":id"].suspend.$post({ param: { id: String(company.id) }, json: { reason } })),
    invalidate: CHANGED,
    success: (r) => r.message,
    onSuccess: onClose,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={`Pause ${company.name}?`}
        description="Nobody there can open the CRM until you resume it. Their data is kept."
        size="sm"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            pause.mutate(undefined);
          }}
        >
          <Field label="Reason" hint="Only super admins see this." required>
            {(p) => (
              <Input
                {...p}
                value={reason}
                maxLength={300}
                onChange={(e) => setReason(e.target.value)}
                autoFocus
                required
              />
            )}
          </Field>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="danger" loading={pause.isPending} disabled={!reason.trim()}>
              Pause company
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** "Ratnam Services Pvt. Ltd." → "ratnam-services-pvt-ltd". */
const slugFrom = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .slice(0, 30)
    .replace(/-+$/, "");

function CompanyDialog({ company, onClose }: { company: Company | null; onClose: () => void }) {
  const [form, setForm] = useState({
    name: company?.name ?? "",
    slug: company?.slug ?? "",
    adminName: "",
    adminEmail: "",
    maxUsers: company?.maxUsers ? String(company.maxUsers) : "",
    emailDomain: company?.emailDomain ?? "",
    notes: company?.notes ?? "",
    modules: company?.modules ?? COMPANY_TEMPLATES.blank.modules,
    template: "blank" as CompanyTemplate,
    planId: "",
    firstSignIn: "google" as "google" | "password",
  });
  const { data: planData } = useQuery(plansQuery);
  const offered = (planData?.plans ?? []).filter((p) => !p.archivedAt);
  const [made, setMade] = useState<{ name: string; email: string; password: string } | null>(null);
  const [slugTouched, setSlugTouched] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));

  const save = useOptimistic({
    mutationFn: () => {
      const { slug, adminName, adminEmail, maxUsers, template, planId, firstSignIn, ...rest } = form;
      const json = { ...rest, maxUsers: maxUsers ? Number(maxUsers) : null };
      return company
        ? call(platform.tenants[":id"].$patch({ param: { id: String(company.id) }, json }))
        : call(
            platform.tenants.$post({
              json: {
                ...json,
                slug,
                adminName,
                adminEmail,
                template,
                firstSignIn,
                planId: planId ? Number(planId) : null,
              },
            }),
          );
    },
    invalidate: CHANGED,
    success: (r) => r.message,
    onSuccess: (r) => {
      const password = (r as { temporaryPassword?: string | null }).temporaryPassword ?? null;
      if (password) setMade({ name: form.adminName, email: form.adminEmail, password });
      else onClose();
    },
    silent: true,
  });
  const choosePlan = (id: string) => {
    const p = offered.find((x) => String(x.id) === id);
    set({
      planId: id,
      ...(p ? { modules: p.modules as ModuleKey[], maxUsers: p.maxUsers ? String(p.maxUsers) : "" } : {}),
    });
  };
  if (made)
    return (
      <ShownOnce
        title={`${form.name} is ready`}
        description={`Give ${made.name} this temporary password. It is shown only now.`}
        value={made.password}
        lines={[
          `They sign in at ${window.location.protocol}//${form.slug}${window.location.host.replace(/^admin\./, ".")} with ${made.email}.`,
          "They choose their own password straight away. It stops working after 7 days.",
        ]}
        onClose={onClose}
      />
    );
  const fields = save.error instanceof ApiError ? (save.error.fields ?? {}) : {};
  const suffix = window.location.host.replace(/^admin\./, ".");
  const chosen = new Set(form.modules);
  const needed = new Set(form.modules.flatMap((m) => MODULE_REQUIRES[m] ?? []));
  const toggle = (key: ModuleKey) =>
    set({
      modules: withRequiredModules(
        chosen.has(key) ? form.modules.filter((k) => k !== key) : [...form.modules, key],
      ),
    });

  return (
    <Dialog open onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent title={company ? `Edit ${company.name}` : "New company"} size="lg">
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(undefined);
          }}
        >
          {!company && (
            <Field
              label="Start with"
              hint={`${COMPANY_TEMPLATES[form.template].hint} It can all be changed later.`}
            >
              {(p) => (
                <Select
                  {...p}
                  value={form.template}
                  onChange={(e) => {
                    const template = e.target.value as CompanyTemplate;
                    set({ template, modules: COMPANY_TEMPLATES[template].modules });
                  }}
                  options={TEMPLATE_KEYS.map((k) => ({ value: k, label: COMPANY_TEMPLATES[k].label }))}
                />
              )}
            </Field>
          )}
          <FormGrid className="items-start">
            <Field label="Company name" error={fields.name} required>
              {(p) => (
                <Input
                  {...p}
                  value={form.name}
                  maxLength={80}
                  onChange={(e) =>
                    set({
                      name: e.target.value,
                      ...(company || slugTouched ? {} : { slug: slugFrom(e.target.value) }),
                    })
                  }
                  autoFocus
                />
              )}
            </Field>
            <Field
              label="Address"
              hint={company ? "Change it on the company's page." : "Changing it later signs everyone out."}
              error={fields.slug}
              required={!company}
            >
              {(p) => (
                <div className="flex min-w-0 items-center gap-2">
                  <Input
                    {...p}
                    value={form.slug}
                    maxLength={30}
                    disabled={!!company}
                    onChange={(e) => {
                      setSlugTouched(true);
                      set({ slug: e.target.value.toLowerCase() });
                    }}
                  />
                  {!company?.isPrimary && <span className="shrink-0 text-[13px] text-soft">{suffix}</span>}
                </div>
              )}
            </Field>
            {!company && (
              <>
                <Field label="First manager's name" error={fields.adminName} required>
                  {(p) => (
                    <Input
                      {...p}
                      value={form.adminName}
                      onChange={(e) => set({ adminName: e.target.value })}
                    />
                  )}
                </Field>
                <Field
                  label="First manager's email"
                  hint="They sign in with this and add everyone else."
                  error={fields.adminEmail}
                  required
                >
                  {(p) => (
                    <Input
                      {...p}
                      type="email"
                      value={form.adminEmail}
                      onChange={(e) => set({ adminEmail: e.target.value })}
                    />
                  )}
                </Field>
                <Field
                  label="They sign in with"
                  hint={
                    form.firstSignIn === "google"
                      ? "Their Google account on that email."
                      : "A temporary password, shown to you once the company is made."
                  }
                >
                  {(p) => (
                    <Select
                      {...p}
                      value={form.firstSignIn}
                      onChange={(e) => set({ firstSignIn: e.target.value as "google" | "password" })}
                      options={[
                        { value: "google", label: "Google" },
                        { value: "password", label: "A password" },
                      ]}
                    />
                  )}
                </Field>
                <Field
                  label="Plan"
                  hint={
                    form.planId
                      ? "Its modules and user limit are filled in below, with its trial if it has one."
                      : "Blank: no plan. Billing can be set later."
                  }
                >
                  {(p) => (
                    <Select
                      {...p}
                      value={form.planId}
                      onChange={(e) => choosePlan(e.target.value)}
                      placeholder="No plan"
                      options={offered.map((x) => ({ value: String(x.id), label: x.name }))}
                    />
                  )}
                </Field>
              </>
            )}
            {!company?.isPrimary && (
              <>
                <Field label="User limit" hint="Blank means no limit." error={fields.maxUsers}>
                  {(p) => (
                    <Input
                      {...p}
                      inputMode="numeric"
                      value={form.maxUsers}
                      onChange={(e) => set({ maxUsers: e.target.value.replace(/\D/g, "") })}
                    />
                  )}
                </Field>
                <Field
                  label="Only allow emails on"
                  hint="Such as example.com. Blank allows any address a manager adds."
                  error={fields.emailDomain}
                >
                  {(p) => (
                    <Input
                      {...p}
                      value={form.emailDomain}
                      onChange={(e) => set({ emailDomain: e.target.value })}
                    />
                  )}
                </Field>
              </>
            )}
          </FormGrid>

          {company?.isPrimary ? (
            <p className="text-[13px] text-soft">
              This company runs the platform, so it always has every module and no user limit.
            </p>
          ) : (
            <fieldset className="grid min-w-0 gap-3">
              <legend className="mb-1 text-[13px] font-semibold text-ink">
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
              <p className="text-[12.5px] text-soft">
                Turning a module off hides it for everyone there. Its data is kept and comes back if you turn
                it on again.
              </p>
            </fieldset>
          )}
          <Field label="Notes" hint="Only super admins see this." error={fields.notes}>
            {(p) => (
              <Textarea
                {...p}
                value={form.notes}
                maxLength={2000}
                onChange={(e) => set({ notes: e.target.value })}
              />
            )}
          </Field>
          {save.isError && (
            <p className="text-[13px] font-semibold text-danger" role="alert">
              {errorMessage(save.error)}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending}>
              {company ? "Save changes" : "Create company"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
