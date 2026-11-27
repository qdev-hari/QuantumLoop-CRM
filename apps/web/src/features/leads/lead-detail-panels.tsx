// Panels and dialogs of the lead detail page.
import { CALL_OUTCOMES, LOST_REASONS, STAGES } from "@crm/shared/enums";
import { timeAgo, todayIst } from "@crm/shared/time";
import { Building2, History, PhoneCall, Send, ShieldCheck, UserPlus, X } from "lucide-react";
import { useEffect, useState } from "react";
import { AnimatedList, ListItem, Reveal } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Avatar, Badge, EmptyState, Panel, PanelHeader } from "@/components/ui/display";
import { Field, FormGrid, Input, Select, Textarea } from "@/components/ui/field";
import { CompanyCombobox } from "@/features/companies/company-suggest";
import { ApiError, api, call } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import { formatDateTime, plural } from "@/lib/utils";
import {
  CommercialFields,
  ContactExtraFields,
  NotesFields,
  OnlinePresenceFields,
  QualificationFields,
  Section,
  ServicesFields,
  type SetField,
  withCurrent,
} from "./lead-fields";
import { type LeadDetail, leadFields, leadKeys, patchListRows, setKanbanStage } from "./queries";

type Timeline = LeadDetail["timeline"][number];

export function tempEvent(event: string, detail: string, userName: string): Timeline {
  return {
    id: -Date.now(),
    leadId: 0,
    event,
    detail,
    userId: null,
    userName,
    createdAt: new Date().toISOString(),
  } as Timeline;
}

/** One entry of a timeline: bold event, detail, who and when. */
export function TimelineEntry({
  title,
  detail,
  who,
  at,
}: {
  title: string;
  detail?: string | null;
  who?: string | null;
  at: string;
}) {
  return (
    <div className="relative min-w-0 pl-5">
      <span
        className="absolute left-0 top-[7px] size-2 rounded-full bg-accent ring-4 ring-accent-soft"
        aria-hidden
      />
      <p className="min-w-0 break-words text-[13.5px]">
        <strong className="font-semibold">{title}</strong>
        {detail ? <span className="text-soft"> {detail}</span> : null}
      </p>
      <p className="mt-0.5 text-[12px] text-faint">
        {who || "System"} ·{" "}
        <time dateTime={at} title={formatDateTime(at)}>
          {timeAgo(at)}
        </time>
      </p>
    </div>
  );
}

// ---------------------------------------------------------------- Edit dialog

export function EditLeadDialog({
  data,
  open,
  onOpenChange,
}: {
  data: LeadDetail;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const { lead } = data;
  const init = () => ({ ...leadFields(lead), stage: lead.stage, lostReason: lead.lostReason ?? "" });
  const [form, setForm] = useState(init);
  const [lostError, setLostError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setForm(init());
      setLostError(null);
    }
  }, [open]);
  const set: SetField = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const save = useOptimistic({
    mutationFn: (f: typeof form) =>
      call(api.leads[":id"].$patch({ param: { id: String(lead.id) }, json: f })),
    apply: (f) => [
      [
        ["lead", lead.id],
        (old: LeadDetail) => ({
          ...old,
          lead: {
            ...old.lead,
            ...f,
            followUpDate: f.followUpDate || null,
            lostReason: f.stage === "Lost" ? f.lostReason : "",
          },
        }),
      ],
      [["leads", "kanban"], setKanbanStage(lead.id, f.stage)],
      [
        ["leads", "list"],
        patchListRows(lead.id, {
          stage: f.stage,
          interestLevel: f.interestLevel,
          followUpDate: f.followUpDate || null,
        }),
      ],
    ],
    invalidate: [...leadKeys(lead.id)],
    success: (r) => r.message,
  });
  const serverLost = save.error instanceof ApiError ? save.error.fields?.lostReason : undefined;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Edit lead" description={lead.name} size="xl">
        <form
          className="grid gap-6"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (form.stage === "Lost" && !form.lostReason) {
              setLostError("Choose a Lost reason.");
              return;
            }
            save.mutate(form);
            onOpenChange(false);
          }}
        >
          <Section title="Pipeline">
            <FormGrid cols={3}>
              <Field label="Stage">
                {(p) => (
                  <Select
                    {...p}
                    value={form.stage}
                    onChange={(e) => setForm((f) => ({ ...f, stage: e.target.value }))}
                    options={STAGES}
                  />
                )}
              </Field>
              {form.stage === "Lost" && (
                <Field label="Lost reason" required error={lostError ?? serverLost ?? null}>
                  {(p) => (
                    <Select
                      {...p}
                      value={form.lostReason}
                      onChange={(e) => {
                        setForm((f) => ({ ...f, lostReason: e.target.value }));
                        setLostError(null);
                      }}
                      placeholder="—"
                      options={withCurrent(LOST_REASONS, form.lostReason)}
                    />
                  )}
                </Field>
              )}
            </FormGrid>
          </Section>
          <Section title="Qualification">
            <div className="grid gap-4">
              <QualificationFields value={form} set={set} />
              <CommercialFields value={form} set={set} />
            </div>
          </Section>
          <Section title="Follow-up and contact">
            <ContactExtraFields value={form} set={set} />
          </Section>
          <Section title="Online presence">
            <OnlinePresenceFields value={form} set={set} />
          </Section>
          <Section title="Services required">
            <ServicesFields value={form} set={set} />
          </Section>
          <Section title="Notes">
            <NotesFields value={form} set={set} />
          </Section>
          <DialogFooter>
            <Button variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending}>
              Save changes
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- Calls

export function CallPanels({ data }: { data: LeadDetail }) {
  const me = useMe();
  const id = data.lead.id;
  const [outcome, setOutcome] = useState<string>(CALL_OUTCOMES[0]);
  const [note, setNote] = useState("");
  const log = useOptimistic({
    mutationFn: (v: { outcome: string; note: string }) =>
      call(api.leads[":id"].calls.$post({ param: { id: String(id) }, json: v })),
    apply: (v) => [
      [
        ["lead", id],
        (old: LeadDetail) => ({
          ...old,
          calls: [
            {
              id: -Date.now(),
              outcome: v.outcome,
              note: v.note,
              createdAt: new Date().toISOString(),
              userName: me.name,
            },
            ...old.calls,
          ],
          timeline: [
            tempEvent("Called", `${v.outcome}${v.note ? ` — ${v.note}` : ""}`, me.name),
            ...old.timeline,
          ],
        }),
      ],
    ],
    invalidate: [["lead", id], ["dashboard"]],
    success: (r) => r.message,
  });

  return (
    <>
      <Panel id="log-call" className="scroll-mt-20">
        <PanelHeader title="Log a call" />
        <form
          className="grid gap-3 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            log.mutate({ outcome, note: note.trim() });
            setNote("");
          }}
        >
          <Field label="Outcome">
            {(p) => (
              <Select
                {...p}
                value={outcome}
                onChange={(e) => setOutcome(e.target.value)}
                options={CALL_OUTCOMES}
              />
            )}
          </Field>
          <Field label="Note">
            {(p) => (
              <Textarea
                {...p}
                rows={3}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="What happened on this call?"
              />
            )}
          </Field>
          <Button type="submit" className="justify-self-start" loading={log.isPending}>
            <PhoneCall /> Save call log
          </Button>
        </form>
      </Panel>

      <Panel>
        <PanelHeader title="Call history" actions={<Badge>{data.calls.length}</Badge>} />
        {data.calls.length === 0 ? (
          <EmptyState icon={<History />} title="No calls logged yet" className="py-8" />
        ) : (
          <AnimatedList className="grid gap-4 p-4">
            {data.calls.map((c) => (
              <ListItem key={c.id}>
                <TimelineEntry
                  title={c.outcome || "Logged"}
                  detail={c.note}
                  who={c.userName}
                  at={c.createdAt}
                />
              </ListItem>
            ))}
          </AnimatedList>
        )}
      </Panel>
    </>
  );
}

// ---------------------------------------------------------------- Link company

export function LinkCompanyPanel({ leadId }: { leadId: number }) {
  const [name, setName] = useState("");
  const [companyId, setCompanyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const link = useOptimistic({
    mutationFn: (v: { companyId: number | null; companyName: string }) =>
      call(api.leads[":id"]["link-company"].$post({ param: { id: String(leadId) }, json: v })),
    invalidate: [...leadKeys(leadId), ["companies"]],
    success: (r) => r.message,
  });
  return (
    <Panel>
      <PanelHeader title="Link a company" />
      <form
        className="grid gap-3 p-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) {
            setError("Enter a company name to link.");
            return;
          }
          link.mutate({ companyId, companyName: name.trim() });
        }}
      >
        <p className="text-[13.5px] text-soft">
          This lead isn't linked to a company yet. Linking one gives it a shared contact list and puts it on
          the company's page.
        </p>
        <Field label="Company name" required error={error}>
          {(p) => (
            <CompanyCombobox
              inputProps={p}
              value={name}
              companyId={companyId}
              onType={(v) => {
                setName(v);
                setCompanyId(null);
                setError(null);
              }}
              onPick={(m) => {
                setName(m.name);
                setCompanyId(m.id);
              }}
            />
          )}
        </Field>
        <Button type="submit" className="justify-self-start" loading={link.isPending}>
          <Building2 /> {companyId ? "Link company" : "Create and link company"}
        </Button>
      </form>
    </Panel>
  );
}

// ---------------------------------------------------------------- Follow-up hand-off

export function FollowupBanner({ data }: { data: LeadDetail }) {
  const id = data.lead.id;
  const me = useMe();
  const close = useOptimistic({
    mutationFn: () => call(api.leads[":id"].followup.$delete({ param: { id: String(id) } })),
    apply: () => [
      [
        ["lead", id],
        (old: LeadDetail) => ({ ...old, followup: null, can: { ...old.can, closeFollowup: false } }),
      ],
    ],
    invalidate: [...leadKeys(id)],
    success: (r) => r.message || undefined,
  });
  const f = data.followup;
  return (
    <Reveal show={!!f}>
      {f && (
        <div
          role="status"
          className="mb-4 flex min-w-0 flex-col gap-3 rounded-panel border border-accent/30 bg-accent-soft px-4 py-3 text-[14px] sm:flex-row sm:items-center"
        >
          <Send className="hidden size-5 shrink-0 text-accent sm:block" aria-hidden />
          <p className="min-w-0 flex-1">
            <strong>{f.byMe ? "You" : f.requester}</strong> asked{" "}
            <strong>{f.forMe ? "you" : f.manager}</strong> to follow up on this lead
            {f.date ? ` on ${f.date}` : ""}.{f.note && <span className="text-soft"> “{f.note}”</span>}
          </p>
          {data.can.closeFollowup && (
            <Button
              variant="secondary"
              size="sm"
              className="self-start sm:self-auto"
              loading={close.isPending}
              onClick={() => close.mutate()}
            >
              {me.role === "manager" ? "Mark as handled" : "Withdraw request"}
            </Button>
          )}
        </div>
      )}
    </Reveal>
  );
}

function AskManagerForm({ data }: { data: LeadDetail }) {
  const id = data.lead.id;
  const today = todayIst();
  const managers = data.followupManagers;
  const [managerId, setManagerId] = useState(String(data.followup?.managerId ?? managers[0]?.id ?? ""));
  const [date, setDate] = useState(today);
  const [note, setNote] = useState("");
  const ask = useOptimistic({
    mutationFn: (v: { managerId: number; followUpDate: string; note: string }) =>
      call(api.leads[":id"].followup.$post({ param: { id: String(id) }, json: v })),
    invalidate: [...leadKeys(id)],
    success: (r) => r.message,
    onSuccess: () => setNote(""),
  });
  return (
    <form
      className="grid gap-3 border-t border-line p-4"
      onSubmit={(e) => {
        e.preventDefault();
        ask.mutate({ managerId: Number(managerId), followUpDate: date, note });
      }}
    >
      <div>
        <h3 className="text-[14px] font-bold">Ask a manager to follow up</h3>
        <p className="text-[12.5px] text-soft">
          Moves this lead to Follow Up and notifies the manager. You stay the owner.
        </p>
      </div>
      <FormGrid cols={2}>
        <Field label="Manager" required>
          {(p) => (
            <Select
              {...p}
              value={managerId}
              onChange={(e) => setManagerId(e.target.value)}
              options={managers.map((m) => ({ value: String(m.id), label: m.name }))}
              required
            />
          )}
        </Field>
        <Field label="Follow up on" required>
          {(p) => (
            <Input
              {...p}
              type="date"
              value={date}
              min={today}
              onChange={(e) => setDate(e.target.value)}
              required
            />
          )}
        </Field>
      </FormGrid>
      <Field label="Note for the manager" hint={`${note.length}/500 · optional`}>
        {(p) => (
          <Textarea
            {...p}
            rows={2}
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="What happened on the call, and what is needed next"
          />
        )}
      </Field>
      <Button type="submit" className="justify-self-start" loading={ask.isPending} disabled={!managerId}>
        <Send /> {data.followup ? "Update request" : "Send to manager"}
      </Button>
    </form>
  );
}

// ---------------------------------------------------------------- Owner and access

export function AccessPanel({ data }: { data: LeadDetail }) {
  const me = useMe();
  const { lead, can } = data;
  const id = lead.id;
  const [shareWith, setShareWith] = useState("");

  const assign = useOptimistic({
    mutationFn: (ownerId: number | null) =>
      call(api.leads[":id"].assign.$post({ param: { id: String(id) }, json: { ownerId } })),
    apply: (ownerId) => [
      [
        ["lead", id],
        (old: LeadDetail) => ({
          ...old,
          lead: {
            ...old.lead,
            ownerId,
            ownerName: old.telecallers.find((t) => t.id === ownerId)?.name ?? null,
          },
          can: { ...old.can, assign: !ownerId },
        }),
      ],
    ],
    invalidate: [...leadKeys(id)],
    success: (r) => r.message,
  });

  const share = useOptimistic({
    mutationFn: (userId: number) =>
      call(api.leads[":id"].shares.$post({ param: { id: String(id) }, json: { userId } })),
    apply: (userId) => [
      [
        ["lead", id],
        (old: LeadDetail) => {
          const u = old.shareable.find((x) => x.id === userId);
          return u
            ? {
                ...old,
                shares: [...old.shares, { userId: u.id, name: u.name, role: u.role }].sort((a, b) =>
                  a.name.localeCompare(b.name),
                ),
                shareable: old.shareable.filter((x) => x.id !== userId),
              }
            : old;
        },
      ],
    ],
    invalidate: [["lead", id], ["leads"]],
    success: (r) => r.message,
    onSuccess: () => setShareWith(""),
  });

  const revoke = useOptimistic({
    mutationFn: (userId: number) =>
      call(api.leads[":id"].shares[":userId"].$delete({ param: { id: String(id), userId: String(userId) } })),
    apply: (userId) => [
      [
        ["lead", id],
        (old: LeadDetail) => {
          const s = old.shares.find((x) => x.userId === userId);
          return {
            ...old,
            shares: old.shares.filter((x) => x.userId !== userId),
            shareable: s
              ? [...old.shareable, { id: s.userId, name: s.name, role: s.role }].sort((a, b) =>
                  a.name.localeCompare(b.name),
                )
              : old.shareable,
          };
        },
      ],
    ],
    invalidate: [["lead", id], ["leads"]],
    success: (r) => r.message,
  });

  return (
    <Panel>
      <PanelHeader title="Owner and access" />
      <div className="grid gap-4 p-4">
        <div className="flex min-w-0 items-center gap-3">
          {lead.ownerId ? (
            <Avatar name={lead.ownerName} id={lead.ownerId} />
          ) : (
            <span className="grid size-9 place-items-center rounded-full bg-panel-tint text-soft">
              <ShieldCheck className="size-4" />
            </span>
          )}
          <p className="min-w-0 text-[13.5px]">
            <strong>{lead.ownerId === me.id ? "You" : (lead.ownerName ?? "Unassigned")}</strong>
            {lead.ownerId ? (
              <span className="text-soft">
                {" "}
                {lead.ownerId === me.id ? "own" : "owns"} this lead. Sharing gives someone else access; it
                never moves ownership.
              </span>
            ) : (
              <span className="text-soft"> — nobody owns this lead yet.</span>
            )}
          </p>
        </div>

        {can.assign && (
          <Field label="Assign an owner">
            {(p) => (
              <Select
                {...p}
                value={lead.ownerId ? String(lead.ownerId) : ""}
                onChange={(e) => e.target.value && assign.mutate(Number(e.target.value))}
                placeholder="Unassigned"
                options={data.telecallers.map((t) => ({ value: String(t.id), label: t.name }))}
              />
            )}
          </Field>
        )}

        {data.shares.length > 0 && (
          <div>
            <p className="mb-1.5 text-[12px] font-semibold text-faint">Shared with</p>
            <AnimatedList className="grid gap-1">
              {data.shares.map((s) => (
                <ListItem
                  key={s.userId}
                  className="flex min-w-0 items-center gap-2.5 rounded-lg bg-panel-tint px-2.5 py-1.5"
                >
                  <Avatar name={s.name} id={s.userId} size="sm" />
                  <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold">{s.name}</span>
                  <Badge className="hidden sm:inline-flex">{s.role.replace("_", " ")}</Badge>
                  {can.share && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Revoke access for ${s.name}`}
                      onClick={() => revoke.mutate(s.userId)}
                    >
                      <X />
                    </Button>
                  )}
                </ListItem>
              ))}
            </AnimatedList>
          </div>
        )}

        {can.share && data.shareable.length > 0 && (
          <form
            className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (shareWith) share.mutate(Number(shareWith));
            }}
          >
            <Field label="Share with">
              {(p) => (
                <Select
                  {...p}
                  value={shareWith}
                  onChange={(e) => setShareWith(e.target.value)}
                  placeholder="Choose a person"
                  options={data.shareable.map((u) => ({
                    value: String(u.id),
                    label: `${u.name} (${u.role.replace("_", " ")})`,
                  }))}
                />
              )}
            </Field>
            <Button type="submit" variant="secondary" disabled={!shareWith}>
              <UserPlus /> Share
            </Button>
          </form>
        )}
        {!can.share && !can.assign && data.shares.length === 0 && (
          <p className="text-[12.5px] text-faint">Only the owner can share this lead.</p>
        )}
      </div>
      {can.askManager && data.followupManagers.length > 0 && <AskManagerForm data={data} />}
    </Panel>
  );
}

export function TimelinePanel({ data }: { data: LeadDetail }) {
  return (
    <Panel>
      <PanelHeader title="Timeline" description={plural(data.timeline.length, "event")} />
      {data.timeline.length === 0 ? (
        <EmptyState icon={<History />} title="No activity logged yet" className="py-8" />
      ) : (
        <AnimatedList as="ol" className="grid gap-4 p-4">
          {data.timeline.map((ev) => (
            <ListItem key={ev.id}>
              <TimelineEntry title={ev.event} detail={ev.detail} who={ev.userName} at={ev.createdAt} />
            </ListItem>
          ))}
        </AnimatedList>
      )}
    </Panel>
  );
}
