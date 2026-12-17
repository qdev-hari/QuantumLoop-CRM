import { MODULE_REQUIRES, MODULES, type ModuleKey, withRequiredModules } from "@crm/shared/access";
import { COMPANY_TEMPLATES, type CompanyTemplate, TEMPLATE_KEYS } from "@crm/shared/templates";
import { shortDate } from "@crm/shared/time";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, Eye, Pause, Pencil, Play, Plus, RotateCcw, Trash2 } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { type Ask, AskDialog } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Badge, Panel, Skeleton, type Tone } from "@/components/ui/display";
import { Checkbox, Field, FormGrid, Input, Select, Textarea } from "@/components/ui/field";
import { ApiError, call, errorMessage } from "@/lib/api";
import { queryClient, useOptimistic } from "@/lib/query";
import { formatDateTime } from "@/lib/utils";
import { type Company, platform, tenantsQuery } from "./api";

const STATUS: Record<Company["status"], { label: string; tone: Tone }> = {
  active: { label: "Active", tone: "success" },
  suspended: { label: "Paused", tone: "warning" },
  creating: { label: "Being created", tone: "neutral" },
  failed: { label: "Not finished", tone: "danger" },
};
const GROUPS = [...new Set(MODULES.map((m) => m.group))];
const CHANGED = [
  ["platform", "tenants"],
  ["platform", "audit"],
];
const megabytes = (bytes: number) => `${Math.max(1, Math.round(bytes / 1_048_576))} MB`;
const day = (iso: string) => shortDate(iso.slice(0, 10));

/** "3 active users", or "3 of 50 active users" when the plan has a limit. */
function people(t: Company) {
  if (!t.usage) return null;
  const { activeUsers } = t.usage;
  if (t.maxUsers) return `${activeUsers} of ${t.maxUsers} active users`;
  return `${activeUsers} active ${activeUsers === 1 ? "user" : "users"}`;
}

export function Companies() {
  const { data, error } = useQuery(tenantsQuery);
  const [editing, setEditing] = useState<Company | "new" | null>(null);
  const [pausing, setPausing] = useState<Company | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);

  const act = useOptimistic({
    mutationFn: ({ id, what }: { id: number; what: "resume" | "retry" | "keep" }) =>
      call(platform.tenants[":id"][what].$post({ param: { id: String(id) } })),
    invalidate: CHANGED,
    success: (r) => r.message,
  });

  return (
    <>
      <PageHeader
        title="Companies"
        subtitle="Each company has its own database, files and address. You manage the account here. You see their records only if a manager there lets support in, and then view only."
        actions={
          <Button onClick={() => setEditing("new")}>
            <Plus /> New company
          </Button>
        }
      />
      <Panel className="overflow-hidden">
        {error ? (
          <p className="px-4 py-6 text-center text-danger">{errorMessage(error)}</p>
        ) : !data ? (
          <div className="grid gap-3 p-4">
            <Skeleton />
            <Skeleton />
          </div>
        ) : (
          <ul className="divide-y divide-line">
            {data.tenants.map((t) => (
              <li key={t.id} className="flex min-w-0 flex-wrap items-start gap-3 px-4 py-3.5">
                <div className="min-w-0 flex-1 basis-72">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="min-w-0 truncate text-[15px] font-bold">{t.name}</span>
                    <Badge tone={STATUS[t.status].tone}>{STATUS[t.status].label}</Badge>
                    {t.isPrimary && <Badge tone="accent">Runs this platform</Badge>}
                  </div>
                  <a
                    href={t.url}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-0.5 inline-flex items-center gap-1 text-[13px] text-link hover:underline"
                  >
                    {t.url.replace(/^https?:\/\//, "")}
                    <ExternalLink className="size-3.5" aria-hidden />
                  </a>
                  <p className="tabular mt-1 text-[13px] text-soft">
                    {[
                      people(t),
                      `${t.modules.length} of ${MODULES.length} modules`,
                      t.usage && megabytes(t.usage.bytes),
                      t.usage?.lastLoginAt && `last sign-in ${day(t.usage.lastLoginAt)}`,
                      `since ${day(t.createdAt)}`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  {t.status === "suspended" && (
                    <p className="mt-1 text-[13px] text-warning">Paused: {t.suspendReason}</p>
                  )}
                  {t.deleteAfter && (
                    <p className="mt-1 text-[13px] font-semibold text-danger">
                      Will be deleted for good on {formatDateTime(t.deleteAfter)}
                    </p>
                  )}
                  {t.usage?.supportUntil && (
                    <p className="mt-1 text-[13px] text-soft">
                      Lets support look in until {formatDateTime(t.usage.supportUntil)}
                    </p>
                  )}
                  {t.lastError && (
                    <p className="mt-1 break-words text-[13px] text-danger" role="alert">
                      {t.lastError}
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {(t.status === "failed" || t.status === "creating") && (
                    <Button
                      variant="secondary"
                      loading={act.isPending}
                      onClick={() => act.mutate({ id: t.id, what: "retry" })}
                    >
                      <RotateCcw /> Try again
                    </Button>
                  )}
                  {t.status === "active" && t.usage?.supportUntil && (
                    <Button variant="secondary" onClick={() => setAsk(visitAsk(t))}>
                      <Eye /> Look in
                    </Button>
                  )}
                  {t.deleteAfter ? (
                    <Button
                      variant="secondary"
                      loading={act.isPending}
                      onClick={() => act.mutate({ id: t.id, what: "keep" })}
                    >
                      <RotateCcw /> Keep it
                    </Button>
                  ) : (
                    (t.status === "suspended" || t.status === "failed") &&
                    !t.isPrimary && (
                      <Button variant="ghost" onClick={() => setAsk(deleteAsk(t))}>
                        <Trash2 /> Delete
                      </Button>
                    )
                  )}
                  {t.status === "active" && !t.isPrimary && (
                    <Button variant="ghost" onClick={() => setPausing(t)}>
                      <Pause /> Pause
                    </Button>
                  )}
                  {t.status === "suspended" && !t.deleteAfter && (
                    <Button
                      variant="secondary"
                      onClick={async () => {
                        const ok = await confirmAction({
                          title: `Resume ${t.name}?`,
                          description: "Everyone there can sign in and work again.",
                          confirmLabel: "Resume",
                        });
                        if (ok) act.mutate({ id: t.id, what: "resume" });
                      }}
                    >
                      <Play /> Resume
                    </Button>
                  )}
                  <Button variant="secondary" onClick={() => setEditing(t)}>
                    <Pencil /> Edit
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      {editing && (
        <CompanyDialog company={editing === "new" ? null : editing} onClose={() => setEditing(null)} />
      )}
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
      {pausing && <PauseDialog company={pausing} onClose={() => setPausing(null)} />}
    </>
  );
}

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
  });
  const [slugTouched, setSlugTouched] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));

  const save = useOptimistic({
    mutationFn: () => {
      const { slug, adminName, adminEmail, maxUsers, template, ...rest } = form;
      const json = { ...rest, maxUsers: maxUsers ? Number(maxUsers) : null };
      return company
        ? call(platform.tenants[":id"].$patch({ param: { id: String(company.id) }, json }))
        : call(platform.tenants.$post({ json: { ...json, slug, adminName, adminEmail, template } }));
    },
    invalidate: CHANGED,
    success: (r) => r.message,
    onSuccess: onClose,
    silent: true,
  });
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
              hint={company ? "The address can't be changed." : "It can't be changed later."}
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
                  label="First manager's Google email"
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
