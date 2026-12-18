// One company: how big it is, its billing and payments, its managers, its address, its help requests and
// what super admins did to it. Never its records.
import { addDays, todayIst } from "@crm/shared/time";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  Download,
  ExternalLink,
  Eye,
  KeyRound,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Trash2,
  UserPlus,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/layout/app-shell";
import { type Ask, AskDialog } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Badge, Facts, Panel, PanelHeader, Skeleton } from "@/components/ui/display";
import { Checkbox, Field, FormGrid, Input, Select } from "@/components/ui/field";
import { ApiError, call, errorMessage } from "@/lib/api";
import { queryClient, useOptimistic } from "@/lib/query";
import {
  BILLING,
  billingLine,
  type CompanyDetail,
  day,
  megabytes,
  PLATFORM,
  perPeriod,
  plansQuery,
  platform,
  rupees,
  tenantQuery,
} from "./api";
import { detail, ShownOnce, Stat, when } from "./bits";
import { CompanyDialog, deleteAsk, PauseDialog, STATUS, visitAsk } from "./companies";

const refresh = () => queryClient.invalidateQueries({ queryKey: ["platform"] });
type Tenant = CompanyDetail["tenant"];
type Once = { title: string; description: string; value: string; lines: string[] };

export function CompanyPage({ id }: { id: number }) {
  const { data, error } = useQuery(tenantQuery(id));
  const [editing, setEditing] = useState(false);
  const [pausing, setPausing] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [once, setOnce] = useState<Once | null>(null);
  const [billing, setBilling] = useState(false);
  const act = useOptimistic({
    mutationFn: (what: "resume" | "retry" | "keep") =>
      call(platform.tenants[":id"][what].$post({ param: { id: String(id) } })),
    invalidate: PLATFORM,
    success: (r) => r.message,
  });

  if (error) return <p className="py-10 text-center text-danger">{errorMessage(error)}</p>;
  if (!data)
    return (
      <div className="grid gap-3">
        <Skeleton />
        <Skeleton />
      </div>
    );
  const t = data.tenant;
  const f = data.facts;
  const b = t.billing;
  const asCompany = t as unknown as Parameters<typeof visitAsk>[0];

  return (
    <>
      <a href="#companies" className="mb-2 inline-flex items-center gap-1 text-[13px] text-link">
        <ArrowLeft className="size-3.5" aria-hidden /> Companies
      </a>
      <PageHeader
        title={t.name}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={STATUS[t.status].tone}>{STATUS[t.status].label}</Badge>
            {b.state !== "none" && <Badge tone={BILLING[b.state].tone}>{BILLING[b.state].label}</Badge>}
            <a
              href={t.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-link"
            >
              {t.url.replace(/^https?:\/\//, "")} <ExternalLink className="size-3.5" aria-hidden />
            </a>
          </span>
        }
        actions={
          <>
            {(t.status === "failed" || t.status === "creating") && (
              <Button variant="secondary" loading={act.isPending} onClick={() => act.mutate("retry")}>
                <RotateCcw /> Try again
              </Button>
            )}
            {t.status === "active" && t.usage?.supportUntil && (
              <Button variant="secondary" onClick={() => setAsk(visitAsk(asCompany))}>
                <Eye /> Look in
              </Button>
            )}
            {t.status === "active" && !t.isPrimary && (
              <Button variant="ghost" onClick={() => setPausing(true)}>
                <Pause /> Pause
              </Button>
            )}
            {t.status === "suspended" && !t.deleteAfter && (
              <Button
                variant="secondary"
                onClick={async () => {
                  if (
                    await confirmAction({
                      title: `Resume ${t.name}?`,
                      description: "Everyone there can sign in and work again.",
                      confirmLabel: "Resume",
                    })
                  )
                    act.mutate("resume");
                }}
              >
                <Play /> Resume
              </Button>
            )}
            {t.deleteAfter ? (
              <Button variant="secondary" loading={act.isPending} onClick={() => act.mutate("keep")}>
                <RotateCcw /> Keep it
              </Button>
            ) : (
              (t.status === "suspended" || t.status === "failed") &&
              !t.isPrimary && (
                <Button variant="ghost" onClick={() => setAsk(deleteAsk(asCompany))}>
                  <Trash2 /> Delete
                </Button>
              )
            )}
            <Button variant="secondary" onClick={() => setEditing(true)}>
              <Pencil /> Edit
            </Button>
          </>
        }
      />
      {t.status === "suspended" && (
        <p className="-mt-2 mb-3 text-[13.5px] text-warning">Paused: {t.suspendReason}</p>
      )}
      {t.deleteAfter && (
        <p className="-mt-2 mb-3 text-[13.5px] font-semibold text-danger">
          Will be deleted for good on {when(t.deleteAfter)}
        </p>
      )}
      {t.lastError && (
        <p className="-mt-2 mb-3 break-words text-[13.5px] text-danger" role="alert">
          {t.lastError}
        </p>
      )}

      {f && (
        <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3 lg:grid-cols-[repeat(4,minmax(0,1fr))]">
          <Stat
            label="Active users"
            value={t.maxUsers ? `${f.people.active} of ${t.maxUsers}` : f.people.active}
            note={`${f.people.signedInWeek} signed in this week`}
            tone={t.maxUsers && f.people.active >= t.maxUsers ? "warning" : undefined}
          />
          <Stat
            label="Data"
            value={megabytes(t.usage?.bytes ?? 0)}
            note={`${f.files} files, ${megabytes(f.fileBytes)}`}
          />
          <Stat
            label="Last activity"
            value={f.lastActivityAt ? day(f.lastActivityAt) : "None yet"}
            note={t.usage?.lastLoginAt ? `Last sign-in ${day(t.usage.lastLoginAt)}` : undefined}
          />
          <Stat label="Since" value={day(t.createdAt)} note={`${t.modules.length} modules`} />
        </div>
      )}

      <div className="mt-4 grid items-start gap-4 lg:grid-cols-[repeat(2,minmax(0,1fr))]">
        {f && (
          <Panel>
            <PanelHeader title="People and records" description="Counts only. Their records stay theirs." />
            <div className="px-4 pb-4">
              <Facts
                items={[
                  ...f.byRole.map((r) => [r.role, r.n] as const),
                  ["Deactivated", f.people.deactivated],
                  ...f.records.map((r) => [r.label, r.n.toLocaleString("en-IN")] as const),
                ]}
              />
            </div>
          </Panel>
        )}

        {!t.isPrimary && (
          <Panel>
            <PanelHeader
              title="Billing"
              description={billingLine(b) || "No plan."}
              actions={
                <Button size="sm" variant="secondary" onClick={() => setBilling(true)}>
                  <Pencil /> Change
                </Button>
              }
            />
            <div className="px-4 pb-4">
              <Facts
                items={[
                  ["Plan", b.planName ?? "None"],
                  ["Price", perPeriod(b.price, b.period)],
                  ["Trial ends", day(b.trialEndsAt)],
                  ["Paid until", day(b.paidUntil)],
                  ["Billing email", b.billingEmail],
                  ["When unpaid", b.autoPause ? "Paused a week after" : "Reminders only"],
                ]}
              />
            </div>
            <Payments tenant={t} payments={data.payments} />
          </Panel>
        )}

        <Managers tenant={t} managers={data.managers} onOnce={setOnce} />

        {!t.isPrimary && <Address tenant={t} />}

        <Panel>
          <PanelHeader
            title="A copy of all its data"
            description="Every table in one Excel file, and every uploaded file, in a zip. Passwords are left out. The company sees in its activity log that you took it."
          />
          <div className="px-4 pb-4">
            {data.canExport ? (
              <Button asChild variant="secondary">
                <a href={`/api/platform/tenants/${t.id}/export`} onClick={() => setTimeout(refresh, 3000)}>
                  <Download /> Download
                </a>
              </Button>
            ) : (
              <p className="text-[13px] text-soft">
                Possible when the company is paused, or while a manager there lets support in. Its managers
                can download it themselves under Customise.
              </p>
            )}
          </div>
        </Panel>

        <Panel>
          <PanelHeader title="Help requests" actions={<a href="#help">All requests</a>} />
          {data.help.length ? (
            <ul className="divide-y divide-line">
              {data.help.slice(0, 8).map((h) => (
                <li key={h.id}>
                  <a
                    href={`#help/${h.id}`}
                    className="flex gap-2 px-4 py-2 text-[13.5px] no-underline hover:bg-panel-tint"
                  >
                    <span className="min-w-0 flex-1 truncate">{h.subject}</span>
                    <span className="text-soft">
                      {h.status === "open" ? "Waiting" : h.status === "answered" ? "Answered" : "Closed"}
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-4 pb-4 text-[13px] text-soft">None.</p>
          )}
        </Panel>
      </div>

      <Panel className="mt-4">
        <PanelHeader title="What super admins did" actions={<a href={`#activity`}>All activity</a>} />
        <ul className="divide-y divide-line">
          {data.history.map((e) => (
            <li key={e.id} className="flex min-w-0 flex-wrap gap-x-4 gap-y-0.5 px-4 py-2 text-[13.5px]">
              <span className="tabular w-44 shrink-0 text-faint">{when(e.createdAt)}</span>
              <span className="min-w-0 flex-1 basis-64 break-words">
                <b>{e.adminName}</b> · {e.action}
                {detail(e.details) && <span className="text-soft"> · {detail(e.details)}</span>}
              </span>
            </li>
          ))}
        </ul>
      </Panel>

      {editing && <CompanyDialog company={asCompany} onClose={() => setEditing(false)} />}
      {pausing && <PauseDialog company={asCompany} onClose={() => setPausing(false)} />}
      {billing && <BillingDialog tenant={t} onClose={() => setBilling(false)} />}
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
      {once && <ShownOnce {...once} onClose={() => setOnce(null)} />}
    </>
  );
}

function BillingDialog({ tenant, onClose }: { tenant: Tenant; onClose: () => void }) {
  const b = tenant.billing;
  const { data } = useQuery(plansQuery);
  const [form, setForm] = useState({
    planId: b.planId ? String(b.planId) : "",
    price: tenant.billing.price && b.planId === null ? String(b.price) : "",
    trialEndsAt: b.trialEndsAt ?? "",
    billingEmail: b.billingEmail ?? "",
    autoPause: b.autoPause,
    applyPlan: false,
  });
  const set = (patch: Partial<typeof form>) => setForm((x) => ({ ...x, ...patch }));
  const plan = data?.plans.find((p) => String(p.id) === form.planId);
  const save = useOptimistic({
    mutationFn: () =>
      call(
        platform.tenants[":id"].billing.$put({
          param: { id: String(tenant.id) },
          json: {
            planId: form.planId ? Number(form.planId) : null,
            price: form.price === "" ? null : Number(form.price),
            trialEndsAt: form.trialEndsAt || null,
            billingEmail: form.billingEmail,
            autoPause: form.autoPause,
            applyPlan: form.applyPlan,
          },
        }),
      ),
    invalidate: PLATFORM,
    success: (r) => r.message,
    onSuccess: onClose,
    silent: true,
  });
  const fields = save.error instanceof ApiError ? (save.error.fields ?? {}) : {};
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={`Billing for ${tenant.name}`}
        description="Written down by hand: no card is charged."
        size="md"
      >
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(undefined);
          }}
        >
          <FormGrid className="items-start">
            <Field label="Plan">
              {(p) => (
                <Select
                  {...p}
                  value={form.planId}
                  onChange={(e) => set({ planId: e.target.value })}
                  placeholder="No plan"
                  options={(data?.plans ?? [])
                    .filter((x) => !x.archivedAt || String(x.id) === form.planId)
                    .map((x) => ({
                      value: String(x.id),
                      label: `${x.name}, ${perPeriod(x.price, x.period)}`,
                    }))}
                />
              )}
            </Field>
            <Field
              label="Their own price, in ₹"
              hint={
                plan
                  ? `Blank: the plan's ${perPeriod(plan.price, plan.period).toLowerCase()}.`
                  : "For each month."
              }
              error={fields.price}
            >
              {(p) => (
                <Input
                  {...p}
                  inputMode="numeric"
                  value={form.price}
                  onChange={(e) => set({ price: e.target.value.replace(/\D/g, "") })}
                />
              )}
            </Field>
            <Field label="Free trial until" hint="Blank: no trial." error={fields.trialEndsAt}>
              {(p) => (
                <Input
                  {...p}
                  type="date"
                  value={form.trialEndsAt}
                  onChange={(e) => set({ trialEndsAt: e.target.value })}
                />
              )}
            </Field>
            <Field label="Billing email" hint="Only super admins see this." error={fields.billingEmail}>
              {(p) => (
                <Input
                  {...p}
                  type="email"
                  value={form.billingEmail}
                  onChange={(e) => set({ billingEmail: e.target.value })}
                />
              )}
            </Field>
          </FormGrid>
          <Checkbox
            checked={form.autoPause}
            onChange={(e) => set({ autoPause: e.target.checked })}
            label="Pause it by itself a week after the paid time or trial ends"
          />
          {plan && (
            <Checkbox
              checked={form.applyPlan}
              onChange={(e) => set({ applyPlan: e.target.checked })}
              label={`Also give it ${plan.name}'s modules and user limit`}
            />
          )}
          <p className="text-[12.5px] text-soft">
            Its managers are reminded inside their CRM a week before and again when the time ends.
          </p>
          {save.isError && !Object.keys(fields).length && (
            <p className="text-[13px] font-semibold text-danger">{errorMessage(save.error)}</p>
          )}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Payments({ tenant, payments }: { tenant: Tenant; payments: CompanyDetail["payments"] }) {
  const [ask, setAsk] = useState<Ask | null>(null);
  const b = tenant.billing;
  const from = b.paidUntil && b.paidUntil > todayIst() ? b.paidUntil : todayIst();
  const next = addDays(from, b.period === "year" ? 365 : 30);
  const record: Ask = {
    title: "Record a payment",
    description: "It moves the paid-until day forward. A company paused for not paying is active again.",
    submit: "Save payment",
    fields: [
      {
        key: "amount",
        label: "Amount, in ₹",
        type: "money",
        value: b.price ? String(b.price) : "",
        required: true,
      },
      { key: "paidOn", label: "Paid on", type: "date", value: todayIst(), max: todayIst(), required: true },
      { key: "coversUntil", label: "Covers until", type: "date", value: next, required: true },
      {
        key: "method",
        label: "How",
        type: "select",
        options: ["UPI", "Bank transfer", "Cheque", "Cash", "Card", "Other"],
        empty: "Choose",
      },
      { key: "reference", label: "Reference", hint: "Such as a UTR or cheque number." },
      { key: "note", label: "Note" },
    ],
    send: (v) =>
      call(
        platform.tenants[":id"].payments.$post({
          param: { id: String(tenant.id) },
          json: {
            amount: Number(v.amount!.replace(/[₹,\s]/g, "")) || 0,
            paidOn: v.paidOn!,
            coversUntil: v.coversUntil!,
            method: v.method ?? "",
            reference: v.reference ?? "",
            note: v.note ?? "",
          },
        }),
      ),
    onDone: refresh,
  };
  const remove = async (p: CompanyDetail["payments"][number]) => {
    const ok = await confirmAction({
      title: `Remove the payment of ${rupees(p.amount)}?`,
      description: "Only for one written down by mistake. The paid-until day is worked out again.",
      confirmLabel: "Remove",
      danger: true,
    });
    if (!ok) return;
    try {
      toast.success((await call(platform.payments[":id"].$delete({ param: { id: String(p.id) } }))).message);
    } catch (err) {
      toast.error(errorMessage(err));
    }
    refresh();
  };
  return (
    <div className="border-t border-line">
      <div className="flex items-center justify-between gap-2 px-4 py-2.5">
        <h3 className="text-[13.5px] font-bold">Payments</h3>
        <Button size="sm" onClick={() => setAsk(record)}>
          <Plus /> Record payment
        </Button>
      </div>
      {payments.length ? (
        <ul className="divide-y divide-line">
          {payments.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-4 py-2 text-[13.5px]">
              <span className="tabular w-24 shrink-0 font-semibold">{rupees(p.amount)}</span>
              <span className="min-w-0 flex-1 basis-48 text-soft">
                {day(p.paidOn)}
                {p.method && ` · ${p.method}`}
                {p.reference && ` · ${p.reference}`} · covers until {day(p.coversUntil)}
                {p.note && <span className="block">{p.note}</span>}
              </span>
              <Button size="icon-sm" variant="ghost" aria-label="Remove payment" onClick={() => remove(p)}>
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-4 pb-4 text-[13px] text-soft">None yet.</p>
      )}
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </div>
  );
}

function Managers({
  tenant,
  managers,
  onOnce,
}: {
  tenant: Tenant;
  managers: CompanyDetail["managers"];
  onOnce: (o: Once) => void;
}) {
  const [ask, setAsk] = useState<Ask | null>(null);
  const live = tenant.status === "active";
  const reset = (m: CompanyDetail["managers"][number]): Ask => ({
    title: `New password for ${m.name}?`,
    description:
      "For a manager who can't sign in. They are signed out everywhere and choose their own at once. The company sees that support did it.",
    submit: "Give a temporary password",
    fields: [
      {
        key: "reason",
        label: "Why",
        hint: "For example: called from their office, lost their password.",
        required: true,
      },
    ],
    send: async (v) => {
      const r = await call(
        platform.tenants[":id"].managers[":userId"].password.$post({
          param: { id: String(tenant.id), userId: String(m.id) },
          json: { reason: v.reason! },
        }),
      );
      onOnce({
        title: `Temporary password for ${r.name}`,
        description: "Shown only now. Tell it to them yourself, not by email.",
        value: r.temporaryPassword,
        lines: [
          `They sign in at ${tenant.url} with ${r.signInWith.join(" or ")}.`,
          `It stops working after ${r.days} days.`,
        ],
      });
      return {};
    },
    onDone: refresh,
  });
  const add: Ask = {
    title: `Add a manager to ${tenant.name}`,
    description: "For a company whose manager has left. They can do everything there.",
    submit: "Add manager",
    fields: [
      { key: "name", label: "Name", required: true },
      { key: "email", label: "Email", required: true },
      {
        key: "password",
        label: "They sign in with",
        type: "select",
        options: [
          { value: "yes", label: "A temporary password" },
          { value: "no", label: "Google only" },
        ],
        value: "yes",
      },
    ],
    send: async (v) => {
      const r = await call(
        platform.tenants[":id"].managers.$post({
          param: { id: String(tenant.id) },
          json: { name: v.name!, email: v.email!, password: v.password !== "no" },
        }),
      );
      if (r.temporaryPassword)
        onOnce({
          title: `Temporary password for ${v.name}`,
          description: "Shown only now. Tell it to them yourself, not by email.",
          value: r.temporaryPassword,
          lines: [`They sign in at ${tenant.url} with ${v.email}.`, `It stops working after ${r.days} days.`],
        });
      return { message: r.message };
    },
    onDone: refresh,
  };
  return (
    <Panel>
      <PanelHeader
        title="Managers"
        description="For when nobody there can sign in. Everything else is done by their managers."
        actions={
          live && (
            <Button size="sm" variant="secondary" onClick={() => setAsk(add)}>
              <UserPlus /> Add manager
            </Button>
          )
        }
      />
      <ul className="divide-y divide-line">
        {managers.map((m) => (
          <li key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-[13.5px]">
            <div className="min-w-0 flex-1 basis-56">
              <p className="font-semibold">
                {m.name} {m.deactivatedAt && <Badge tone="neutral">Deactivated</Badge>}
                {m.passwordWaiting && <Badge tone="warning">Password not chosen yet</Badge>}
              </p>
              <p className="truncate text-soft">
                {[
                  m.email,
                  m.employeeCode,
                  m.lastLoginAt ? `last sign-in ${day(m.lastLoginAt)}` : "never signed in",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </div>
            {live && !m.deactivatedAt && (
              <Button size="sm" variant="secondary" onClick={() => setAsk(reset(m))}>
                <KeyRound /> New password
              </Button>
            )}
          </li>
        ))}
        {!managers.length && <li className="px-4 py-3 text-[13px] text-soft">None.</li>}
      </ul>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </Panel>
  );
}

function Address({ tenant }: { tenant: Tenant }) {
  const [ask, setAsk] = useState<Ask | null>(null);
  const suffix = window.location.host.replace(/^admin\./, ".");
  const move: Ask = {
    title: `Change ${tenant.name}'s address`,
    description:
      "Everyone there is signed out and signs in again at the new address. Old links stop working.",
    submit: "Change address",
    danger: true,
    fields: [
      {
        key: "slug",
        label: "Address",
        hint: `Becomes <address>${suffix}`,
        value: tenant.slug,
        required: true,
      },
      {
        key: "domain",
        label: "Their own domain",
        hint: "Optional, such as crm.ratnam.com. Point it at this server first. It is used instead of the address above.",
        value: tenant.domain ?? "",
      },
    ],
    send: (v) =>
      call(
        platform.tenants[":id"].address.$put({
          param: { id: String(tenant.id) },
          json: { slug: v.slug!, domain: v.domain ?? "" },
        }),
      ),
    onDone: refresh,
  };
  return (
    <Panel>
      <PanelHeader
        title="Address"
        actions={
          <Button size="sm" variant="secondary" onClick={() => setAsk(move)}>
            <Pencil /> Change
          </Button>
        }
      />
      <div className="px-4 pb-4">
        <Facts
          items={[
            ["Address", tenant.slug],
            ["Own domain", tenant.domain ?? ""],
            ["Opens at", tenant.url],
          ]}
        />
      </div>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </Panel>
  );
}
