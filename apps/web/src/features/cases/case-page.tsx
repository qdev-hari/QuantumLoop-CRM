// One case: its details, visits, payments, follow-ups, files and history. Buttons come from the server's
// `can`, and the server checks each action again.

import {
  findStage,
  isClosed,
  isFinished,
  movesFrom,
  offered,
  optionLabel,
  PAID_EXTENTS,
  type PaidExtent,
} from "@crm/shared/records";
import { addDays, todayIst } from "@crm/shared/time";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import {
  Ban,
  Camera,
  ChevronLeft,
  MapPin,
  Paperclip,
  Pencil,
  Phone,
  Plus,
  Trash2,
  UserRoundCog,
} from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/layout/app-shell";
import { type Ask, AskDialog } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Badge, Facts, Panel, PanelHeader, StageBadge } from "@/components/ui/display";
import { Input, Select } from "@/components/ui/field";
import { FileButton, RecordDetails } from "@/features/customize/record-fields";
import { byDueAndPriority, DueLabel, TaskLink, StatusBadge as TaskStatusBadge } from "@/features/tasks/bits";
import { NewTaskDialog } from "@/features/tasks/new-task";
import { api, call, errorMessage } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { queryClient, useOptimistic } from "@/lib/query";
import { useMover, useNames, useSetup } from "@/lib/setup";
import { formatDateTime, formatDay, formatMoney } from "@/lib/utils";
import { AddVisit } from "./add-visit";
import {
  cancelVisitAsk,
  changeVisitAsk,
  doneFollowUpAsk,
  followUpAsk,
  MoneyReminder,
  mapsLink,
  moveFollowUpAsk,
  PlaceBadge,
  payStatus,
  scheduleAsk,
  shortDay,
  usePriorities,
  VisitStatus,
  whenText,
} from "./bits";
import { BorrowerPhoto } from "./borrower-photo";
import { CaseForm } from "./case-form";
import { type CaseDetail, caseOptionsQuery, caseQuery } from "./queries";

const refresh = () => queryClient.invalidateQueries({ queryKey: ["cases"] });

export function CasePage() {
  const { id } = useParams({ from: "/_app/cases/$id" });
  const { data } = useSuspenseQuery(caseQuery(Number(id)));
  const { data: options } = useQuery(caseOptionsQuery);
  const names = useNames("case");
  const config = useSetup("case");
  const priorities = usePriorities();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const { case: c, can } = data;
  const param = { id };

  // Opening a case reads its notifications.
  useEffect(() => {
    void call(api.cases[":id"].seen.$post({ param: { id } })).catch(() => {});
  }, [id]);

  const people = options?.people ?? [];
  const plan = () =>
    options &&
    setAsk(
      scheduleAsk(
        {
          id: c.id,
          number: c.number,
          assigneeId: c.assigneeId,
          priority: (data.values.priority as string | null) ?? null,
        },
        people,
        priorities,
        options.rules,
      ),
    );
  const assign = () =>
    setAsk({
      title: `Who works on ${c.number}`,
      submit: "Save",
      invalidate: ["cases"],
      fields: [
        {
          key: "assigneeId",
          label: "Assigned to",
          type: "select",
          empty: "Nobody",
          value: String(c.assigneeId ?? ""),
          options: withCurrent(people, c.assigneeId, c.assigneeName),
        },
        {
          key: "managerId",
          label: "Managed by",
          type: "select",
          empty: "Nobody",
          value: String(c.managerId ?? ""),
          options: withCurrent(
            people.filter((p) => p.manages),
            c.managerId,
            c.managerName,
          ),
        },
        {
          key: "reason",
          label: "Why it is changing",
          required: true,
          hint: "Planned visits and open follow-ups go with it. With nobody, they wait for whoever gets the case next.",
          when: (v) => !!c.assigneeId && v.assigneeId !== String(c.assigneeId),
        },
      ],
      send: (v) =>
        call(
          api.cases[":id"].assign.$post({
            param,
            json: {
              assigneeId: Number(v.assigneeId) || null,
              ...(v.managerId === String(c.managerId ?? "")
                ? {}
                : { managerId: Number(v.managerId) || null }),
              reason: v.reason ?? "",
            },
          }),
        ),
    });

  return (
    <>
      <PageHeader
        title={c.borrowerName}
        subtitle={`${c.number} · ${c.lenderName}`}
        back={
          <Link to="/cases" className="inline-flex items-center gap-1 text-[13px] text-link hover:underline">
            <ChevronLeft className="size-4" /> {names.Many}
          </Link>
        }
        actions={
          <>
            <StagePicker detail={data} ask={setAsk} />
            {can.manage && can.open && (
              <Button variant="secondary" onClick={() => setEditing(true)}>
                <Pencil /> Edit
              </Button>
            )}
            {can.work && !can.manage && (
              <Button onClick={() => setAdding(true)}>
                <MapPin /> Add my visit
              </Button>
            )}
            {can.manage && can.open && (
              <Button onClick={plan} disabled={!options}>
                <MapPin /> Plan visit
              </Button>
            )}
          </>
        }
      />

      {/* On a phone the number would otherwise sit below everything else. */}
      <ContactButtons values={data.values} pin={c.pin} />
      {c.noVisitUntil && c.noVisitUntil >= todayIst() && (
        <p className="mb-4 flex items-start gap-2 rounded-control bg-danger-soft px-3 py-2.5 text-[13.5px] font-semibold text-danger">
          <Ban className="mt-0.5 size-4 shrink-0" aria-hidden /> No visits until {formatDay(c.noVisitUntil)}:{" "}
          {c.noVisitReason}
        </p>
      )}
      {c.closedAt && (
        <p className="mb-4 rounded-control bg-panel-tint px-3 py-2.5 text-[13.5px]">
          Finished {formatDateTime(c.closedAt)}
          {c.closeReason && ` · ${optionLabel(config.lists.lostReasons, c.closeReason)}`}
          {c.closeNote && `: ${c.closeNote}`}
        </p>
      )}

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.9fr)_minmax(0,1fr)]">
        <div className="grid min-w-0 gap-4">
          <Visits detail={data} ask={setAsk} />
          <FollowUps detail={data} ask={setAsk} />
          <Tasks detail={data} />
          <Payments detail={data} ask={setAsk} />
          <Panel className="grid gap-5 p-4">
            <RecordDetails type="case" config={config} record={data.values} />
          </Panel>
        </div>
        <div className="grid min-w-0 gap-4">
          <Panel>
            <PanelHeader
              title="People"
              actions={
                can.manage && can.open ? (
                  <Button size="sm" variant="secondary" onClick={assign} disabled={!options}>
                    <UserRoundCog /> {c.assigneeId ? "Reassign" : "Assign"}
                  </Button>
                ) : undefined
              }
            />
            <div className="p-4">
              <Facts
                items={[
                  ["Assigned to", c.assigneeName ?? ""],
                  ["Managed by", c.managerName ?? ""],
                  ["Branch", c.branchName ?? ""],
                  ["Told about us on", c.noticeOn ? formatDay(c.noticeOn) : ""],
                ]}
              />
            </div>
          </Panel>
          <BorrowerPanel detail={data} ask={setAsk} />
          <Files detail={data} />
          <History detail={data} />
        </div>
      </div>

      <AddVisit open={adding} onClose={() => setAdding(false)} of={c} />
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
      <Dialog open={editing} onOpenChange={setEditing}>
        {editing && (
          <DialogContent title={`Edit ${c.number}`} size="xl">
            <CaseForm edit={data} onDone={() => setEditing(false)} onCancel={() => setEditing(false)} />
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}

/** Call and Directions under the header, on small screens only, as on the visit screen. */
function ContactButtons({ values, pin }: { values: CaseDetail["values"]; pin: CaseDetail["case"]["pin"] }) {
  const phone = String(values.phone ?? "");
  const address = String(values.address ?? "");
  if (!phone && !address && !pin) return null;
  return (
    <div className="mb-4 grid grid-cols-[repeat(2,minmax(0,1fr))] gap-2 lg:hidden">
      {(pin || address) && (
        <Button asChild size="lg" variant="secondary">
          <a href={mapsLink(pin ?? address)} target="_blank" rel="noopener noreferrer">
            <MapPin /> Directions
          </a>
        </Button>
      )}
      {phone && (
        <Button asChild size="lg">
          <a href={`tel:${phone}`}>
            <Phone /> Call
          </a>
        </Button>
      )}
    </div>
  );
}

/** The people to choose from, and whoever has it now even if they are not among them. */
const withCurrent = (people: Array<{ id: number; name: string }>, id: number | null, name: string | null) => [
  ...(id && !people.some((p) => p.id === id) ? [{ value: String(id), label: name ?? "Former user" }] : []),
  ...people.map((p) => ({ value: String(p.id), label: p.name })),
];

type Part = { detail: CaseDetail; ask: (a: Ask) => void };

function StagePicker({ detail: { case: c, can, money }, ask }: Part) {
  const config = useSetup("case");
  const mover = useMover("case");
  const move = useOptimistic({
    mutationFn: (stage: string) =>
      call(api.cases[":id"].stage.$post({ param: { id: String(c.id) }, json: { stage } })),
    invalidate: [["cases"]],
    success: (r) => r.message,
  });
  const was = isClosed(config, c.stage);
  // Finishing, and anything from a finished case, needs `close`; between open stages, `stage`.
  const stages = movesFrom(config, c.stage, mover).filter(
    (s) => s.key === c.stage || (s.kind !== "open" || was ? can.close : can.stage),
  );
  if (!can.move || stages.length < 2) return <StageBadge type="case" stage={c.stage} className="h-8 px-3" />;
  return (
    <Select
      aria-label="Stage"
      className="w-48"
      value={c.stage}
      disabled={move.isPending}
      options={stages.map((s) => ({ value: s.key, label: s.label }))}
      onChange={(e) => {
        const to = findStage(config, e.target.value)!;
        if (to.kind === "open" && !was) return move.mutate(to.key);
        const reasons = offered(config.lists.lostReasons, null);
        const closing = to.kind !== "open";
        ask({
          title: closing ? `Finish ${c.number}: ${to.label}` : `Reopen ${c.number}`,
          description: closing
            ? `Its planned visits, open follow-ups and open promises are cancelled. ${moneyLine(money)}`
            : undefined,
          submit: closing ? "Finish" : "Reopen",
          invalidate: ["cases"],
          fields: [
            ...(closing && reasons.length
              ? [
                  {
                    key: "reason",
                    label: "Closing reason",
                    type: "select" as const,
                    required: true,
                    empty: "Choose a reason",
                    options: reasons,
                  },
                ]
              : []),
            {
              key: "note",
              label: closing ? "How it was resolved" : "Why it is being reopened",
              type: "long",
              required: true,
            },
          ],
          send: (v) =>
            call(
              api.cases[":id"].stage.$post({
                param: { id: String(c.id) },
                json: { stage: to.key, reason: v.reason ?? "", note: v.note },
              }),
            ),
        });
      }}
    />
  );
}

/** "Due ₹1,25,000 · Verified ₹20,000 · Still due ₹1,05,000", from the server's figures. */
const moneyLine = (m: CaseDetail["money"]) =>
  [
    m.due !== null && `Due ${formatMoney(m.due)}`,
    `Verified ${formatMoney(m.verified)}`,
    m.left !== null && `Still due ${formatMoney(m.left)}`,
  ]
    .filter(Boolean)
    .join(" · ");

const Empty = ({ children }: { children: React.ReactNode }) => (
  <p className="px-4 py-3 text-[13.5px] text-faint">{children}</p>
);

function Visits({ detail: { visits, can }, ask }: Part) {
  const { data: options } = useQuery(caseOptionsQuery);
  const { lists } = useSetup("case");
  return (
    <Panel>
      <PanelHeader title="Visits" />
      {!visits.length && <Empty>No visits yet.</Empty>}
      <ul className="divide-y divide-line">
        {visits.map((v) => (
          <li key={v.id} className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-1.5 px-4 py-3">
            <div className="min-w-0 flex-1 basis-56">
              <Link
                to="/cases/visits/$id"
                params={{ id: String(v.id) }}
                className="text-[14px] font-semibold hover:text-link"
              >
                {whenText(v)} · {v.assigneeName ?? "Nobody"}
              </Link>
              {v.outcome && <p className="text-[13.5px]">{optionLabel(lists.visitOutcomes, v.outcome)}</p>}
              {v.failReason && (
                <p className="text-[13.5px]">{optionLabel(lists.failReasons, v.failReason)}</p>
              )}
              {v.remark && (
                <p className="whitespace-pre-wrap break-words text-[13px] text-soft">{v.remark}</p>
              )}
              {v.cancelReason && <p className="text-[13px] text-soft">{v.cancelReason}</p>}
              {v.movedFrom && (
                <p className="text-[12.5px] text-soft">
                  Moved from {shortDay(v.movedFrom)}
                  {v.moveReason && `: ${v.moveReason}`}
                </p>
              )}
              {v.startReason && <p className="text-[12.5px] text-warning">Their reason: {v.startReason}</p>}
              <div className="mt-1 flex flex-wrap gap-1.5">
                <PlaceBadge check={v.startCheck} metres={v.startMetres} />
                {v.photos > 0 && (
                  <Badge>
                    <Camera className="size-3.5" /> {v.photos}
                  </Badge>
                )}
                {v.correctedAt && <Badge>Corrected</Badge>}
              </div>
            </div>
            <VisitStatus status={v.status} day={v.day} />
            {can.manage && v.status === "scheduled" && options && (
              <div className="flex gap-1">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => ask(changeVisitAsk(v, options.people, options.rules))}
                >
                  Change
                </Button>
                <Button size="sm" variant="ghost" onClick={() => ask(cancelVisitAsk(v.id))}>
                  Cancel
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function FollowUps({ detail: { case: c, followUps, can }, ask }: Part) {
  const { data: options } = useQuery(caseOptionsQuery);
  const priorities = usePriorities();
  const today = todayIst();
  return (
    <Panel>
      <PanelHeader
        title="Follow-ups"
        actions={
          can.work && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                ask(
                  followUpAsk(
                    c.id,
                    c.number,
                    can.manage ? (options?.people ?? []) : [],
                    c.assigneeId,
                    priorities,
                  ),
                )
              }
            >
              <Plus /> Add
            </Button>
          )
        }
      />
      {!followUps.length && <Empty>None.</Empty>}
      <ul className="divide-y divide-line">
        {[...followUps]
          .sort((a, b) => Number(b.status === "open") - Number(a.status === "open"))
          .map((f) => (
            <li key={f.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5">
              <div className="min-w-0 flex-1 basis-56">
                <p className="break-words text-[14px] font-semibold">{f.reason}</p>
                {f.result && <p className="break-words text-[13px] text-soft">{f.result}</p>}
                <p
                  className={
                    f.status === "open" && f.day < today
                      ? "text-[12.5px] font-semibold text-danger"
                      : "text-[12.5px] text-faint"
                  }
                >
                  {shortDay(f.day)} · {f.ownerName ?? "Nobody"}
                  {f.priority && ` · ${f.priority}`}
                  {f.status === "open" && f.day < today && " · overdue"}
                </p>
              </div>
              {f.status === "open" && can.work ? (
                <div className="flex gap-1">
                  <Button size="sm" variant="ghost" onClick={() => ask(moveFollowUpAsk(f))}>
                    Move
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => ask(doneFollowUpAsk(f))}>
                    Done
                  </Button>
                </div>
              ) : (
                <Badge>{f.status === "done" ? "Done" : f.status === "open" ? "Open" : "Cancelled"}</Badge>
              )}
            </li>
          ))}
      </ul>
    </Panel>
  );
}

function Tasks({ detail: { case: c, tasks, can } }: Pick<Part, "detail">) {
  const me = useMe();
  const config = useSetup("task");
  const { data: options } = useQuery(caseOptionsQuery);
  const [adding, setAdding] = useState(false);
  if (!me.modules.includes("tasks")) return null;
  return (
    <Panel>
      <PanelHeader
        title={config.names.many}
        actions={
          can.work && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setAdding(true)}
              disabled={can.manage && !options}
            >
              <Plus /> Add
            </Button>
          )
        }
      />
      {!tasks.length && <Empty>None.</Empty>}
      <ul className="divide-y divide-line">
        {[...tasks]
          .sort((a, b) => Number(isFinished(a)) - Number(isFinished(b)) || byDueAndPriority(config)(a, b))
          .map((t) => (
            <li key={t.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5">
              <div className="min-w-0 flex-1 basis-56">
                <TaskLink id={t.id} className="break-words text-[14px] font-semibold hover:text-link">
                  {t.title}
                </TaskLink>
                <p className="flex flex-wrap items-center gap-x-2 text-[12.5px] text-faint">
                  <DueLabel date={t.dueDate} done={isFinished(t)} />
                  {t.assignees.map((a) => a.name).join(", ") || "Nobody"}
                </p>
                {t.closeReason && <p className="break-words text-[13px] text-soft">{t.closeReason}</p>}
              </div>
              <TaskStatusBadge status={t.status} />
            </li>
          ))}
      </ul>
      <NewTaskDialog
        preset={
          adding
            ? {
                about: c,
                assigneeId: can.manage ? c.assigneeId : me.id,
                // Giving it to someone opens the case to them, so only its managers choose.
                people: can.manage ? (options?.people ?? []) : [me],
              }
            : null
        }
        onClose={() => setAdding(false)}
      />
    </Panel>
  );
}

function Payments({ detail: { case: c, payments, can, money }, ask }: Part) {
  const me = useMe();
  const because = (
    id: number,
    path: "withdraw" | "reopen",
    title: string,
    description: string,
    label: string,
  ) =>
    ask({
      title,
      description,
      submit: path === "withdraw" ? "Withdraw" : "Undo",
      invalidate: ["cases"],
      fields: [{ key: "reason", label, required: true }],
      send: (v) =>
        call(
          api.cases.payments[":id"][path].$post({ param: { id: String(id) }, json: { reason: v.reason! } }),
        ),
    });
  const add = (kind: "promise" | "reported") => {
    const promise = kind === "promise";
    ask({
      title: promise ? "Record a promise to pay" : "Record a payment they reported",
      submit: "Record",
      invalidate: ["cases"],
      note: <MoneyReminder />,
      errorKeys: { promiseDay: "day", paidDay: "day", promiseAmount: "amount", paidAmount: "amount" },
      fields: [
        ...(promise
          ? []
          : [
              {
                key: "extent",
                label: "Full or partial",
                type: "select" as const,
                required: true,
                empty: "Choose",
                options: Object.entries(PAID_EXTENTS).map(([value, label]) => ({ value, label })),
              },
            ]),
        { key: "amount", label: "Amount (₹)", type: "money", required: true },
        {
          key: "day",
          label: promise ? "They will pay by" : "Paid on",
          type: "date",
          required: true,
          value: promise ? addDays(todayIst(), 7) : todayIst(),
          ...(promise ? { min: todayIst() } : { max: todayIst() }),
        },
        ...(promise
          ? []
          : [
              { key: "channel", label: "How they paid", hint: "Bank branch, the bank's app…" },
              { key: "reference", label: "Receipt or UTR number" },
            ]),
        { key: "note", label: "Note" },
      ],
      send: (v) =>
        call(
          api.cases[":id"].payments.$post({
            param: { id: String(c.id) },
            json: {
              kind,
              amount: Number(v.amount!.replace(/[₹,\s]/g, "")) || 0,
              extent: (v.extent as PaidExtent) || null,
              day: v.day!,
              channel: v.channel ?? "",
              reference: v.reference ?? "",
              note: v.note,
            },
          }),
        ),
    });
  };
  const decide = (id: number, status: "kept" | "broken" | "verified" | "rejected", title: string) =>
    ask({
      title,
      submit: "Save",
      invalidate: ["cases"],
      fields: [
        {
          key: "note",
          label: status === "rejected" ? "Why" : "Note (optional)",
          required: status === "rejected",
        },
      ],
      send: (v) =>
        call(
          api.cases.payments[":id"].decide.$post({
            param: { id: String(id) },
            json: { status, note: v.note },
          }),
        ),
    });
  return (
    <Panel>
      <PanelHeader
        title="Promises and payments"
        description="Notes only. No money passes through here."
        actions={
          can.work && (
            <>
              <Button size="sm" variant="secondary" onClick={() => add("promise")}>
                <Plus /> Promise
              </Button>
              <Button size="sm" variant="secondary" onClick={() => add("reported")}>
                <Plus /> Payment
              </Button>
            </>
          )
        }
      />
      <p className="border-b border-line px-4 py-2.5 text-[13.5px]">
        <span className="font-semibold">{moneyLine(money)}</span>
        {money.waiting > 0 && (
          <span className="block text-[12.5px] text-warning">
            {formatMoney(money.waiting)} reported, not verified yet
          </span>
        )}
      </p>
      {!payments.length && <Empty>None recorded.</Empty>}
      <ul className="divide-y divide-line">
        {payments.map((p) => {
          const [label, tone] = payStatus(p.status);
          const promise = p.kind === "promise";
          const mine = p.createdBy === me.id;
          // Those who decide it: managers for a promise, those who verify for a payment.
          const decides = promise ? can.manage : can.close;
          const undecided = p.status === "open" || p.status === "unverified";
          return (
            <li key={p.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5">
              <div className="min-w-0 flex-1 basis-56">
                <p className="text-[14px] font-semibold">
                  {formatMoney(p.amount)} {promise ? "promised by" : "reported paid on"} {shortDay(p.day)}
                </p>
                <p className="break-words text-[12.5px] text-soft">
                  {[
                    p.extent && PAID_EXTENTS[p.extent],
                    p.channel,
                    p.reference,
                    p.note,
                    p.byName && `noted by ${p.byName}`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                {p.decidedByName && (
                  <p className="break-words text-[12.5px] text-soft">
                    {label} by {p.decidedByName}
                    {p.decisionNote && `: ${p.decisionNote}`}
                  </p>
                )}
              </div>
              <Badge tone={tone}>{label}</Badge>
              {p.status === "open" && can.work && (
                <div className="flex gap-1">
                  {/* Someone else confirms a promise they noted. */}
                  {(!mine || me.role === "manager") && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => decide(p.id, "kept", "They kept the promise")}
                    >
                      Kept
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => decide(p.id, "broken", "They did not pay")}
                  >
                    Broken
                  </Button>
                </div>
              )}
              {p.status === "unverified" && can.close && (
                <div className="flex gap-1">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => decide(p.id, "verified", "Verified with the bank")}
                  >
                    Verify
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => decide(p.id, "rejected", "Could not be verified")}
                  >
                    Reject
                  </Button>
                </div>
              )}
              {undecided && (mine || decides) && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    because(
                      p.id,
                      "withdraw",
                      promise ? "Withdraw this promise" : "Withdraw this payment",
                      "For one recorded by mistake. It stays in the history and counts in no total.",
                      "What was wrong",
                    )
                  }
                >
                  Withdraw
                </Button>
              )}
              {!undecided && decides && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    because(
                      p.id,
                      "reopen",
                      "Undo this decision",
                      promise ? "The promise is waiting again." : "The payment waits to be verified again.",
                      "Why",
                    )
                  }
                >
                  Undo
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

function BorrowerPanel({ detail: { case: c, values, can }, ask }: Part) {
  const names = useNames("case");
  const param = { id: String(c.id) };
  const paused = c.noVisitUntil && c.noVisitUntil >= todayIst();
  const pause = () =>
    ask({
      title: "Pause visits to this borrower",
      description: "For a bereavement, a festival at their home, a wedding or an illness.",
      submit: "Pause visits",
      invalidate: ["cases"],
      fields: [
        {
          key: "until",
          label: "No visits until (including)",
          type: "date",
          required: true,
          value: addDays(todayIst(), 7),
          min: todayIst(),
        },
        { key: "reason", label: "Why", required: true },
      ],
      send: (v) => call(api.cases[":id"].pause.$put({ param, json: { until: v.until!, reason: v.reason! } })),
    });
  const resume = async () => {
    const ok = await confirmAction({ title: "Let visits go ahead again?", confirmLabel: "Resume visits" });
    if (!ok) return;
    try {
      toast.success(
        (await call(api.cases[":id"].pause.$put({ param, json: { until: null, reason: "" } }))).message,
      );
      refresh();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  const pin = () =>
    ask({
      title: "Where the address is on the map",
      submit: "Save place",
      invalidate: ["cases"],
      fields: [
        {
          key: "place",
          label: "Latitude, longitude",
          value: c.pin ? `${c.pin.lat}, ${c.pin.lng}` : "",
          hint: "In Google Maps, right-click the place and click the numbers to copy them. Leave empty to remove it.",
        },
      ],
      send: async (v) => {
        const text = v.place!.trim();
        const m = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(text);
        if (text && !m) throw new Error("Paste two numbers, such as 16.5062, 80.6480.");
        return call(
          api.cases[":id"].pin.$put({
            param,
            json: { pin: m ? { lat: Number(m[1]), lng: Number(m[2]) } : null },
          }),
        );
      },
    });
  const address = String(values.address ?? "");
  return (
    <Panel>
      <PanelHeader title="Borrower" />
      <div className="grid gap-3 p-4 text-[14px]">
        <BorrowerPhoto caseId={c.id} name={c.borrowerName} photo={c.photo} canChange={can.work} />
        {[values.phone, values.alternatePhone].some(Boolean) && (
          <p className="flex flex-wrap gap-x-4 gap-y-1">
            {[values.phone, values.alternatePhone]
              .filter((n): n is string => typeof n === "string" && !!n)
              .map((n) => (
                <a key={n} href={`tel:${n}`} className="font-semibold text-link hover:underline">
                  {n}
                </a>
              ))}
          </p>
        )}
        <p className="break-words">{address || <span className="text-faint">No address</span>}</p>
        <p className="text-[12.5px] text-soft">
          {c.pin
            ? "Its place on the map is saved, so visits are compared with it."
            : "Its place on the map is not saved yet. The first visit can save it."}
        </p>
        <div className="flex flex-wrap gap-2">
          {(c.pin || address) && (
            <Button asChild size="sm" variant="secondary">
              <a href={mapsLink(c.pin ?? address)} target="_blank" rel="noopener noreferrer">
                <MapPin /> Open in Google Maps
              </a>
            </Button>
          )}
          {can.manage && (
            <Button size="sm" variant="secondary" onClick={pin}>
              {c.pin ? "Change place" : "Set place"}
            </Button>
          )}
          {can.work && (
            <Button size="sm" variant="secondary" onClick={paused ? resume : pause}>
              {paused ? "Resume visits" : "Pause visits"}
            </Button>
          )}
          {can.manage && (
            <Button asChild size="sm" variant="secondary">
              <Link to="/cases/add" search={{ from: c.id }}>
                <Plus /> Another {names.one} for them
              </Link>
            </Button>
          )}
        </div>
      </div>
    </Panel>
  );
}

function Files({ detail: { case: c, files, can } }: { detail: CaseDetail }) {
  const param = { id: String(c.id) };
  const act = async (p: Promise<{ message: string }>) => {
    try {
      toast.success((await p).message);
    } catch (err) {
      toast.error(errorMessage(err));
    }
    refresh();
  };
  return (
    <Panel>
      <PanelHeader title="Files" description="Authorisation letters, notices, receipts." />
      <ul className="divide-y divide-line">
        {files.map((f) => (
          <li key={f.id} className="flex min-w-0 items-center gap-2 px-4 py-2">
            <Paperclip className="size-4 shrink-0 text-faint" aria-hidden />
            <div className="min-w-0 flex-1">
              <a
                href={`/api/files/${f.id}`}
                target="_blank"
                rel="noopener noreferrer"
                className="block truncate text-[14px] font-semibold text-link hover:underline"
              >
                {f.name}
              </a>
              <p className="truncate text-[12px] text-faint">
                {f.byName} · {formatDateTime(f.createdAt)}
              </p>
            </div>
            {(f.mine ? can.work || can.manage : can.manage) && (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={`Remove ${f.name}`}
                onClick={async () => {
                  const ok = await confirmAction({
                    title: `Remove ${f.name}?`,
                    description: "The file is deleted for everyone.",
                    confirmLabel: "Remove",
                    danger: true,
                  });
                  if (ok)
                    await act(
                      call(
                        api.cases[":id"].files[":fileId"].$delete({
                          param: { ...param, fileId: String(f.id) },
                        }),
                      ),
                    );
                }}
              >
                <Trash2 />
              </Button>
            )}
          </li>
        ))}
        {!files.length && <li className="px-4 py-3 text-[13.5px] text-faint">No files.</li>}
      </ul>
      {can.work && (
        <div className="border-t border-line p-3">
          <FileButton
            type="case"
            label="Add file"
            onDone={(f) => void act(call(api.cases[":id"].files.$post({ param, json: { fileId: f.id } })))}
          />
        </div>
      )}
    </Panel>
  );
}

function History({ detail: { case: c, events, can } }: { detail: CaseDetail }) {
  const [note, setNote] = useState("");
  const [all, setAll] = useState(false);
  const add = useOptimistic({
    mutationFn: () => call(api.cases[":id"].notes.$post({ param: { id: String(c.id) }, json: { note } })),
    invalidate: [["cases"]],
    success: (r) => r.message,
    onSuccess: () => setNote(""),
  });
  const shown = all ? events : events.slice(0, 12);
  return (
    <Panel>
      <PanelHeader title="History" />
      {can.work && (
        <form
          className="flex gap-2 border-b border-line p-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (note.trim()) add.mutate(undefined);
          }}
        >
          <Input
            aria-label="Note"
            placeholder="Write a note"
            value={note}
            maxLength={4000}
            onChange={(e) => setNote(e.target.value)}
          />
          <Button type="submit" size="lg" variant="secondary" loading={add.isPending} disabled={!note.trim()}>
            Add
          </Button>
        </form>
      )}
      <ul className="grid gap-3 p-4">
        {shown.map((e) => (
          <li key={e.id} className="min-w-0 border-l-2 border-line pl-3">
            <p className="text-[13.5px] font-semibold">{e.event}</p>
            {e.detail && <p className="whitespace-pre-wrap break-words text-[13px] text-soft">{e.detail}</p>}
            <p className="text-[12px] text-faint">
              {e.userName} · {formatDateTime(e.createdAt)}
            </p>
          </li>
        ))}
      </ul>
      {events.length > shown.length && (
        <div className="px-4 pb-3">
          <Button size="sm" variant="ghost" onClick={() => setAll(true)}>
            Show all {events.length}
          </Button>
        </div>
      )}
    </Panel>
  );
}
