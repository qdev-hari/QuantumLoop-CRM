import {
  CYCLE_STEPS,
  type CycleStep,
  dueLabel,
  renewalBucket,
  renewalCycleLabel,
  renewalTypeLabel,
} from "@crm/shared/renewals";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  Ban,
  Check,
  ChevronLeft,
  MessageSquareText,
  Pencil,
  PhoneCall,
  ReceiptText,
  RefreshCw,
  Send,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Avatar, Badge, Facts, Panel, PanelHeader } from "@/components/ui/display";
import { Textarea } from "@/components/ui/field";
import { api, call } from "@/lib/api";
import { isManager, useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import { cn, formatDateTime, formatDay, formatMoney } from "@/lib/utils";
import { MessageDialog } from "./extras";
import { cycleStatusLabel, cycleTone, RENEWALS_KEY, renewalQuery, TYPE_TONES } from "./queries";
import { RenewalFormDialog } from "./renewal-form";

export function RenewalDetailPage({ id }: { id: number }) {
  const me = useMe();
  const manager = isManager(me);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data } = useSuspenseQuery(renewalQuery(id));
  const r = data.renewal;
  const [editing, setEditing] = useState(false);
  const [messaging, setMessaging] = useState(false);
  const [note, setNote] = useState("");
  const param = { id: String(id) };
  const invalidate = [[...RENEWALS_KEY]];
  const open = r.status === "active" && r.cycle;
  const bucket = renewalBucket(r.nextDue, data.today);

  const step = useOptimistic({
    mutationFn: (status: CycleStep) => call(api.renewals[":id"].step.$post({ param, json: { status } })),
    apply: (status) => [
      [
        [...renewalQuery(id).queryKey],
        (old: typeof data) =>
          old.renewal.cycle
            ? { ...old, renewal: { ...old.renewal, cycle: { ...old.renewal.cycle, status } } }
            : old,
      ],
    ],
    invalidate,
  });
  const renew = useOptimistic({
    mutationFn: () => call(api.renewals[":id"].renew.$post({ param })),
    invalidate,
    success: (res) => res.message,
  });
  const notRenewing = useOptimistic({
    mutationFn: () =>
      call(api.renewals[":id"]["not-renewing"].$post({ param, json: { reason: note.trim() } })),
    invalidate,
    success: (res) => res.message,
    onSuccess: () => setNote(""),
  });
  const addEvent = useOptimistic({
    mutationFn: (kind: "note" | "contact") =>
      call(api.renewals[":id"].events.$post({ param, json: { body: note.trim(), kind } })),
    invalidate,
    success: (_r, kind) => (kind === "contact" ? "Contact logged." : "Note added."),
    onSuccess: () => setNote(""),
  });
  const remove = useOptimistic({
    mutationFn: () => call(api.renewals[":id"].$delete({ param })),
    success: (res) => res.message,
    onSuccess: () => {
      qc.removeQueries({ queryKey: renewalQuery(id).queryKey });
      qc.invalidateQueries({ queryKey: ["renewals", "list"] });
      navigate({ to: "/renewals", search: {} });
    },
  });

  const margin = r.vendorCost === null ? null : r.clientPrice - r.vendorCost;

  return (
    <>
      <PageHeader
        back={
          <Link
            to="/renewals"
            search={{}}
            className="inline-flex items-center gap-1 text-[13px] text-soft hover:text-ink"
          >
            <ChevronLeft className="size-4" /> All renewals
          </Link>
        }
        title={r.name}
        subtitle={
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            <Badge tone={TYPE_TONES[r.type]}>{renewalTypeLabel(r.type)}</Badge>
            {r.companyId ? (
              <Link
                to="/contacts/companies/$id"
                params={{ id: String(r.companyId) }}
                className="font-semibold text-link hover:underline"
              >
                {r.companyName}
              </Link>
            ) : (
              <span>No client</span>
            )}
            {r.status !== "active" && (
              <Badge tone={r.status === "cancelled" ? "danger" : "neutral"}>
                {r.status === "paused" ? "Paused" : "Cancelled"}
              </Badge>
            )}
          </span>
        }
        actions={
          <>
            <Button variant="secondary" onClick={() => setEditing(true)}>
              <Pencil /> Edit
            </Button>
            {manager && (
              <Button
                variant="ghost"
                className="text-danger"
                loading={remove.isPending}
                onClick={async () => {
                  const ok = await confirmAction({
                    title: `Delete ${r.name}?`,
                    description:
                      "The service, its past renewals and its follow-up notes are deleted. This cannot be undone.",
                    confirmLabel: "Delete",
                    danger: true,
                  });
                  if (ok) remove.mutate(undefined);
                }}
              >
                <Trash2 /> Delete
              </Button>
            )}
          </>
        }
      />

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:items-start">
        <div className="grid min-w-0 gap-4">
          {open && r.cycle && (
            <Panel>
              <PanelHeader
                title="This renewal"
                description={
                  <span
                    className={cn(
                      bucket === "overdue"
                        ? "font-semibold text-danger"
                        : bucket === "week"
                          ? "text-warning"
                          : "",
                    )}
                  >
                    {dueLabel(r.nextDue, data.today)} · {formatDay(r.nextDue)} · {formatMoney(r.cycle.amount)}
                  </span>
                }
              />
              <div className="grid gap-3 p-4">
                {/* Four steps that wrap on a narrow screen; a scrolling strip hid the last one. */}
                <fieldset className="flex min-w-0 flex-wrap gap-1.5">
                  <legend className="sr-only">Where this renewal stands</legend>
                  {CYCLE_STEPS.map((s) => {
                    const on = r.cycle?.status === s.key;
                    return (
                      <button
                        key={s.key}
                        type="button"
                        aria-pressed={on}
                        onClick={() => !on && step.mutate(s.key)}
                        className={cn(
                          "min-h-10 rounded-control border px-3 text-[13.5px] font-semibold transition-colors duration-150",
                          on
                            ? "border-transparent bg-primary text-primary-ink"
                            : "border-line-strong bg-panel text-soft hover:border-soft hover:text-ink",
                        )}
                      >
                        {s.label}
                      </button>
                    );
                  })}
                </fieldset>
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" onClick={() => setMessaging(true)}>
                    <Send /> Message client
                  </Button>
                  {r.cycle.invoiceId ? (
                    <Button asChild variant="secondary">
                      <Link to="/invoices/$id" params={{ id: String(r.cycle.invoiceId) }}>
                        <ReceiptText /> Invoice {r.cycle.invoiceNo}
                      </Link>
                    </Button>
                  ) : (
                    me.modules.includes("invoices") && (
                      <Button asChild variant="secondary">
                        <Link to="/invoices/new" search={{ renewal: r.id }}>
                          <ReceiptText /> Create invoice
                        </Link>
                      </Button>
                    )
                  )}
                </div>
                <div className="flex flex-wrap gap-2 border-t border-line pt-3">
                  <Button
                    loading={renew.isPending}
                    onClick={async () => {
                      const ok = await confirmAction({
                        title: "Mark as renewed?",
                        description: `This closes the renewal due ${formatDay(r.nextDue)} and opens the next one (${renewalCycleLabel(r.cycleMonths).toLowerCase()}).`,
                        confirmLabel: "Mark renewed",
                      });
                      if (ok) renew.mutate(undefined);
                    }}
                  >
                    <RefreshCw /> Mark renewed
                  </Button>
                  <Button
                    variant="ghost"
                    className="text-danger"
                    loading={notRenewing.isPending}
                    onClick={async () => {
                      const ok = await confirmAction({
                        title: "Client is not renewing?",
                        description:
                          "The service is cancelled and stops reminding. Anything typed in the note box is saved as the reason. You can reactivate it later from Edit.",
                        confirmLabel: "Not renewing",
                        danger: true,
                      });
                      if (ok) notRenewing.mutate(undefined);
                    }}
                  >
                    <Ban /> Not renewing
                  </Button>
                </div>
              </div>
            </Panel>
          )}

          <Panel>
            <PanelHeader
              title="Follow-up"
              description="Notes and every contact with the client about this service."
            />
            <div className="grid gap-2 border-b border-line p-4">
              <label htmlFor="renewal-note" className="sr-only">
                Note or what was said to the client
              </label>
              <Textarea
                id="renewal-note"
                rows={2}
                value={note}
                maxLength={2000}
                onChange={(e) => setNote(e.target.value)}
                placeholder="What was said, who you spoke to, when they will pay…"
              />
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!note.trim()}
                  loading={addEvent.isPending && addEvent.variables === "note"}
                  onClick={() => addEvent.mutate("note")}
                >
                  <MessageSquareText /> Add note
                </Button>
                <Button
                  size="sm"
                  disabled={!note.trim()}
                  loading={addEvent.isPending && addEvent.variables === "contact"}
                  onClick={() => addEvent.mutate("contact")}
                >
                  <PhoneCall /> Log client contact
                </Button>
              </div>
            </div>
            <ul className="divide-y divide-line">
              {data.events.map((e) => (
                <li key={e.id} className="flex min-w-0 items-start gap-3 px-4 py-3">
                  {e.kind === "status" ? (
                    <span
                      className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-panel-tint text-soft"
                      aria-hidden
                    >
                      <Check className="size-3.5" />
                    </span>
                  ) : (
                    <Avatar name={e.userName ?? "Former user"} id={e.userId} size="sm" className="mt-0.5" />
                  )}
                  <div className="min-w-0 flex-1">
                    <p
                      className={cn(
                        "whitespace-pre-wrap break-words text-[14px]",
                        e.kind === "status" && "text-soft",
                      )}
                    >
                      {e.body}
                    </p>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[12px] text-faint">
                      {e.kind === "contact" && <Badge tone="warning">Client contact</Badge>}
                      <span>{e.userName ?? "System"}</span>
                      <span>{formatDateTime(e.createdAt)}</span>
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </Panel>
        </div>

        <div className="grid min-w-0 gap-4">
          <Panel>
            <PanelHeader title="Service" />
            <Facts
              className="p-4 lg:grid-cols-[minmax(0,1fr)] 2xl:grid-cols-[repeat(2,minmax(0,1fr))]"
              items={[
                ["Bought from", r.vendor],
                ["Renews", renewalCycleLabel(r.cycleMonths)],
                ["Quantity", r.quantity > 1 ? r.quantity : null],
                ["Client pays", formatMoney(r.clientPrice)],
                ...(r.vendorCost === null
                  ? []
                  : ([
                      ["Our cost", formatMoney(r.vendorCost)],
                      ["Margin", formatMoney(margin)],
                    ] as Array<[string, string]>)),
                ["Vendor auto-renews", r.vendorAutoRenew ? "Yes" : "No"],
                ["Owner", r.ownerName],
                ["Started", r.startDate ? formatDay(r.startDate) : null],
                ["Next due", formatDay(r.nextDue)],
              ]}
            />
            {r.notes && (
              <p className="whitespace-pre-wrap break-words border-t border-line p-4 text-[14px]">
                {r.notes}
              </p>
            )}
          </Panel>
          <Panel>
            <PanelHeader title="Renewal history" />
            <ul className="divide-y divide-line">
              {data.cycles.map((c) => (
                <li key={c.id} className="flex min-w-0 items-center gap-3 px-4 py-2.5">
                  <span className="tabular min-w-0 flex-1 text-[14px]">{formatDay(c.dueDate)}</span>
                  <span className="tabular text-[13px] text-soft">{formatMoney(c.amount)}</span>
                  <Badge tone={cycleTone(c.status)}>{cycleStatusLabel(c.status)}</Badge>
                </li>
              ))}
            </ul>
          </Panel>
        </div>
      </div>
      {editing && <RenewalFormDialog renewal={r} onClose={() => setEditing(false)} />}
      {messaging && <MessageDialog renewal={r} onClose={() => setMessaging(false)} />}
    </>
  );
}
