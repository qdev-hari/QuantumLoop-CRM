// A visit on the phone of the person making it: where to go, start on arrival, then what happened. What
// they type stays on the phone until it has been sent, so a lost connection costs nothing.
import {
  MAX_VISIT_PHOTOS,
  metresLabel,
  offered,
  optionLabel,
  outcomeAsks,
  PAID_EXTENTS,
  type PaidExtent,
} from "@crm/shared/records";
import { addDays, todayIst } from "@crm/shared/time";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import {
  Ban,
  Check,
  ChevronLeft,
  LocateFixed,
  MapPin,
  MapPinOff,
  Phone,
  Play,
  RefreshCw,
} from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/layout/app-shell";
import { type Ask, AskDialog } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { Badge, Facts, Panel, PanelHeader } from "@/components/ui/display";
import { Checkbox, Field, FormGrid, Input, Select, Textarea } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { ApiError, api, call, errorMessage } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { useLocationFix } from "@/lib/location";
import { queryClient } from "@/lib/query";
import { useSetup } from "@/lib/setup";
import { formatDateTime, formatDay, formatMoney, plural } from "@/lib/utils";
import {
  cancelVisitAsk,
  changeVisitAsk,
  MoneyReminder,
  mapsLink,
  PlaceBadge,
  payStatus,
  reportedPaid,
  VisitStatus,
  whenText,
} from "./bits";
import { BorrowerPhoto } from "./borrower-photo";
import { caseOptionsQuery, type VisitDetail, visitQuery } from "./queries";
import { TakePhotos, VisitPhotos } from "./visit-photos";

const refresh = () => queryClient.invalidateQueries({ queryKey: ["cases"] });

export function VisitPage() {
  const { id } = useParams({ from: "/_app/cases/visits/$id" });
  const { data } = useSuspenseQuery(visitQuery(Number(id)));
  const { data: options } = useQuery({ ...caseOptionsQuery, enabled: data.can.change });
  const { lists } = useSetup("case");
  const [ask, setAsk] = useState<Ask | null>(null);
  const { visit: v, borrower: b, case: c, can } = data;

  useEffect(() => {
    void call(api.cases[":id"].seen.$post({ param: { id: String(c.id) } })).catch(() => {});
  }, [c.id]);

  const over = v.status === "completed" || v.status === "unsuccessful";
  const correct = () => {
    const done = v.status === "completed";
    const list = done ? lists.visitOutcomes : lists.failReasons;
    const had = done ? v.outcome : v.failReason;
    setAsk({
      title: "Correct this visit",
      description: "What it said before stays in the history.",
      submit: "Save correction",
      invalidate: ["cases"],
      fields: [
        {
          key: "result",
          label: done ? "Outcome" : "Why it failed",
          type: "select",
          required: true,
          value: had ?? "",
          options: offered(list, had),
        },
        { key: "remark", label: "What happened", type: "long", required: done, value: v.remark ?? "" },
        { key: "reason", label: "Why it is being corrected", required: true },
      ],
      send: (x) =>
        call(
          api.cases.visits[":id"].correct.$post({
            param: { id },
            json: {
              outcome: done ? x.result : "",
              failReason: done ? "" : x.result,
              remark: x.remark,
              reason: x.reason,
            },
          }),
        ),
    });
  };

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader
        title={b.name}
        subtitle={whenText(v)}
        back={
          <Link to="/cases" className="inline-flex items-center gap-1 text-[13px] text-link hover:underline">
            <ChevronLeft className="size-4" /> Back
          </Link>
        }
        actions={<VisitStatus status={v.status} day={v.day} />}
      />
      <div className="grid gap-4">
        {b.noVisitUntil && b.noVisitUntil >= todayIst() && !over && (
          <p className="flex items-start gap-2 rounded-control bg-danger-soft px-3 py-2.5 text-[14px] font-semibold text-danger">
            <Ban className="mt-0.5 size-4 shrink-0" aria-hidden /> No visits until {formatDay(b.noVisitUntil)}
            : {b.noVisitReason}
          </p>
        )}
        <Panel className="grid gap-4 p-4">
          <p className="break-words text-[15.5px] font-semibold">{v.address}</p>
          {!over && v.status !== "cancelled" && (
            <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-2">
              <Button asChild size="lg" variant="secondary">
                <a href={mapsLink(b.pin ?? v.address)} target="_blank" rel="noopener noreferrer">
                  <MapPin /> Directions
                </a>
              </Button>
              {b.phone && (
                <Button asChild size="lg" variant="secondary">
                  <a href={`tel:${b.phone}`}>
                    <Phone /> Call
                  </a>
                </Button>
              )}
            </div>
          )}
          {(v.instructions || c.instructions) && (
            <div className="grid gap-1 rounded-control bg-accent-soft px-3 py-2 text-[14px]">
              {v.instructions && <p className="whitespace-pre-wrap">{v.instructions}</p>}
              {c.instructions && <p className="whitespace-pre-wrap text-soft">{c.instructions}</p>}
            </div>
          )}
          <p className="text-[13.5px] text-soft">Visit by {v.assigneeName ?? "nobody yet"}</p>
          <div className="flex flex-wrap gap-2">
            {can.openCase && (
              <Button asChild size="sm" variant="secondary">
                <Link to="/cases/$id" params={{ id: String(c.id) }}>
                  Open the full record
                </Link>
              </Button>
            )}
            {can.change && options && (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setAsk(changeVisitAsk(v, options.people, options.rules))}
                >
                  Change visit
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setAsk(cancelVisitAsk(v.id))}>
                  Cancel visit
                </Button>
              </>
            )}
          </div>
        </Panel>

        <BorrowerCard detail={data} />

        {v.status === "scheduled" && !can.start && (
          <p className="rounded-control bg-accent-soft px-3 py-2.5 text-[13.5px]">
            {v.assigneeName ? `${v.assigneeName} makes this visit` : "Nobody has this visit yet"}, so only
            they can fetch the location, add photos and submit it. To go yourself, add a visit of your own
            from the Visits tab.
          </p>
        )}
        {can.start && <StartPanel detail={data} />}
        {can.submit && <ResultForm key={v.id} detail={data} />}

        {(over || v.status === "cancelled" || (v.status === "started" && !can.submit)) && (
          <Panel>
            <PanelHeader
              title="What happened"
              actions={
                can.correct && (
                  <Button size="sm" variant="secondary" onClick={correct}>
                    Correct
                  </Button>
                )
              }
            />
            <div className="grid gap-3 p-4">
              {v.cancelReason && <p className="text-[14px]">Cancelled: {v.cancelReason}</p>}
              {over && (
                <p className="text-[15px] font-semibold">
                  {v.outcome
                    ? optionLabel(lists.visitOutcomes, v.outcome)
                    : optionLabel(lists.failReasons, v.failReason)}
                </p>
              )}
              {v.remark && <p className="whitespace-pre-wrap break-words text-[14px]">{v.remark}</p>}
              {v.startedAt && (
                <div className="flex flex-wrap items-center gap-2 text-[13px] text-soft">
                  Started {formatDateTime(v.startedAt)}{" "}
                  <PlaceBadge check={v.startCheck} metres={v.startMetres} />
                  <MapLink lat={v.startLat} lng={v.startLng} />
                </div>
              )}
              {v.startReason && <p className="text-[13px] text-warning">Reason given: {v.startReason}</p>}
              {v.endedAt && (
                <div className="flex flex-wrap items-center gap-2 text-[13px] text-soft">
                  Submitted {formatDateTime(v.endedAt)} <PlaceBadge check={v.endCheck} metres={v.endMetres} />
                  <MapLink lat={v.endLat} lng={v.endLng} />
                </div>
              )}
              {v.photoReason && <p className="text-[13px] text-warning">No photo: {v.photoReason}</p>}
              <VisitPhotos visitId={v.id} photos={data.photos} />
              {v.correctedAt && (
                <p className="text-[13px] text-soft">
                  Corrected by {v.correctedByName} on {formatDateTime(v.correctedAt)}
                </p>
              )}
            </div>
          </Panel>
        )}
      </div>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </div>
  );
}

/** Where the phone said it was. */
function MapLink({ lat, lng }: { lat: number | null; lng: number | null }) {
  if (lat === null || lng === null) return null;
  return (
    <a
      href={mapsLink({ lat, lng })}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 font-semibold text-link hover:underline"
    >
      <MapPin className="size-3.5" aria-hidden /> Show on map
    </a>
  );
}

// ---------- who they are visiting ----------

/** All there is to know at the door, so nobody has to leave a visit to look it up. */
function BorrowerCard({ detail: { borrower: b, case: c, payments, past, can } }: { detail: VisitDetail }) {
  const { lists } = useSetup("case");
  const today = todayIst();
  const promises = payments.filter((p) => p.kind === "promise");
  const paid = payments.filter((p) => p.kind === "reported");
  const [last, ...earlier] = past;
  const tel = (n: string | null) =>
    n && (
      <a href={`tel:${n}`} className="font-semibold text-link hover:underline">
        {n}
      </a>
    );
  const visitLine = (p: (typeof past)[number]) => (
    <>
      <p className="font-semibold">
        {p.outcome
          ? optionLabel(lists.visitOutcomes, p.outcome)
          : optionLabel(lists.failReasons, p.failReason)}
      </p>
      <p className="text-[12.5px] text-faint">
        {formatDay(p.day)}
        {p.assigneeName && ` · ${p.assigneeName}`}
      </p>
      {p.remark && <p className="mt-0.5 whitespace-pre-wrap break-words text-soft">{p.remark}</p>}
    </>
  );
  return (
    <Panel id="visit-borrower" className="scroll-mt-20">
      <PanelHeader title="Borrower" description={`${c.number} · ${c.lenderName}`} />
      <div className="grid gap-4 p-4 text-[14px]">
        <BorrowerPhoto caseId={c.id} name={b.name} photo={b.photo} canChange={can.photo} />
        <div className="rounded-control bg-panel-tint px-3 py-2.5">
          <p className="text-[12.5px] text-soft">Amount due</p>
          <p className="tabular text-[22px] font-bold leading-tight">
            {c.amountDue === null ? "Not recorded" : formatMoney(c.amountDue)}
          </p>
          {reportedPaid(payments).all > 0 && (
            <p className="text-[12.5px] text-soft">
              {formatMoney(reportedPaid(payments).all)} reported paid so far,{" "}
              {formatMoney(reportedPaid(payments).verified)} of it verified
            </p>
          )}
        </div>
        <Facts
          items={[
            ...(b.phone ? ([["Phone", tel(b.phone)]] as const) : []),
            ...(b.alternatePhone ? ([["Other phone", tel(b.alternatePhone)]] as const) : []),
            ...(b.guarantorName
              ? ([
                  [
                    "Guarantor",
                    <span key="g">
                      {b.guarantorName} {tel(b.guarantorPhone)}
                    </span>,
                  ],
                ] as const)
              : []),
            ...(b.area ? ([["Area", b.area]] as const) : []),
            ...(c.loanCategory ? ([["Loan", c.loanCategory]] as const) : []),
            ...(c.mandateRef ? ([["Authorisation letter", c.mandateRef]] as const) : []),
          ]}
        />
        <Section title="Promises" empty="No promises yet.">
          {promises.map((p) => {
            const late = p.status === "open" && p.day < today;
            const [label, tone] = late ? (["Overdue", "danger"] as const) : payStatus(p.status);
            return (
              <li key={p.id} className="flex items-center justify-between gap-3">
                <span className="min-w-0">
                  <b className="tabular">{formatMoney(p.amount)}</b> by {formatDay(p.day)}
                </span>
                <Badge tone={tone}>{label}</Badge>
              </li>
            );
          })}
        </Section>
        {paid.length > 0 && (
          <Section title="Payments they reported">
            {paid.map((p) => {
              const [label, tone] = payStatus(p.status);
              return (
                <li key={p.id} className="flex items-center justify-between gap-3">
                  <span className="min-w-0">
                    <b className="tabular">{formatMoney(p.amount)}</b> on {formatDay(p.day)}
                    {p.extent && <span className="text-soft"> · {PAID_EXTENTS[p.extent]}</span>}
                  </span>
                  <Badge tone={tone}>{label}</Badge>
                </li>
              );
            })}
          </Section>
        )}
        <Section title="Last visit" empty="This is the first visit.">
          {last ? [<li key={last.id}>{visitLine(last)}</li>] : []}
        </Section>
        {earlier.length > 0 && (
          <details>
            <summary className="cursor-pointer text-[13px] font-semibold text-link">
              {plural(earlier.length, "earlier visit")}
            </summary>
            <ul className="mt-2 grid gap-3">
              {earlier.map((p) => (
                <li key={p.id}>{visitLine(p)}</li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </Panel>
  );
}

function Section({ title, empty, children }: { title: string; empty?: string; children: React.ReactNode[] }) {
  return (
    <section>
      <h3 className="text-[13px] font-semibold text-soft">{title}</h3>
      {children.length ? (
        <ul className="mt-1 grid gap-2">{children}</ul>
      ) : (
        <p className="mt-1 text-faint">{empty}</p>
      )}
    </section>
  );
}

// ---------- location ----------

type Gps = ReturnType<typeof useLocationFix>;

function FetchLocation({ gps }: { gps: Gps }) {
  const { fix, failure, locating, locate } = gps;
  return (
    <div className="grid gap-2">
      <Button size="lg" variant={fix ? "secondary" : "primary"} loading={locating && !fix} onClick={locate}>
        {fix || failure ? <RefreshCw /> : <LocateFixed />}
        {fix || failure ? "Fetch location again" : "Fetch location"}
      </Button>
      <div aria-live="polite" className="text-[13.5px]">
        {locating && !fix && <p className="text-soft">Looking for a GPS signal…</p>}
        {fix && (
          <p className="flex flex-wrap items-center gap-2 text-success">
            <Check className="size-4" aria-hidden /> Location fetched, to within{" "}
            {metresLabel(Math.round(fix.accuracy))}
            {locating && <span className="text-faint">improving…</span>}
          </p>
        )}
        {failure && (
          <p className="flex items-start gap-2 text-danger">
            <MapPinOff className="mt-0.5 size-4 shrink-0" aria-hidden /> {failure.message}
          </p>
        )}
      </div>
    </div>
  );
}

function StartPanel({ detail: { visit: v } }: { detail: VisitDetail }) {
  const navigate = useNavigate();
  const gps = useLocationFix();
  const [concerns, setConcerns] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const early = v.day > todayIst();

  const start = async () => {
    setBusy(true);
    try {
      const r = await call(
        api.cases.visits[":id"].start.$post({ param: { id: String(v.id) }, json: { fix: gps.fix, reason } }),
      );
      gps.stop();
      toast.success(r.message);
      await refresh();
      // Who they are about to talk to comes first; what happened is right below it.
      document.getElementById("visit-borrower")?.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (err) {
      const asks = err instanceof ApiError ? (err.extra.concerns as string[] | undefined) : undefined;
      // The visit they have to finish first, one tap away.
      const other = err instanceof ApiError ? (err.extra.visitId as number | undefined) : undefined;
      if (asks) setConcerns(asks);
      else if (other)
        toast.error(errorMessage(err), {
          action: {
            label: "Open",
            onClick: () => navigate({ to: "/cases/visits/$id", params: { id: String(other) } }),
          },
        });
      else toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel>
      <PanelHeader title="At the address" description="Your location is read only when you tap the button." />
      <div className="grid gap-3 p-4">
        {early ? (
          <p className="text-[14px] text-soft">This visit is planned for {formatDay(v.day)}.</p>
        ) : (
          <>
            <FetchLocation gps={gps} />
            {concerns.length > 0 && (
              <div className="grid gap-2 rounded-control bg-warning-soft px-3 py-2.5 text-[13.5px] text-warning">
                {concerns.map((t) => (
                  <p key={t} className="font-semibold">
                    {t}
                  </p>
                ))}
                <p>You can still start. Say why, so your manager knows.</p>
                <Input
                  aria-label="Reason"
                  placeholder="For example: they asked to meet at their shop"
                  value={reason}
                  maxLength={500}
                  onChange={(e) => setReason(e.target.value)}
                />
              </div>
            )}
            <Button
              size="lg"
              loading={busy}
              disabled={(!gps.fix && !gps.failure) || (concerns.length > 0 && !reason.trim())}
              onClick={start}
            >
              <Play /> {gps.fix || !gps.failure ? "Start visit" : "Start without location"}
            </Button>
          </>
        )}
      </div>
    </Panel>
  );
}

// ---------- the result ----------

const BLANK = {
  clientId: "",
  status: "completed" as "completed" | "unsuccessful",
  outcome: "",
  failReason: "",
  remark: "",
  pinHere: false,
  photoReason: "",
  followUp: false,
  followUpDay: "",
  followUpReason: "",
  promise: false,
  promiseAmount: "",
  promiseDay: "",
  paid: false,
  paidExtent: "" as PaidExtent | "",
  paidAmount: "",
  paidDay: "",
  paidChannel: "",
  paidReference: "",
};
type Draft = typeof BLANK;

const amount = (s: string) => Number(s.replace(/[₹,\s]/g, "")) || 0;

function ResultForm({
  detail: { visit: v, borrower: b, case: c, payments, photos, rules },
}: {
  detail: VisitDetail;
}) {
  const me = useMe();
  const key = `visit-draft-${me.id}-${v.id}`;
  const { lists } = useSetup("case");
  const gps = useLocationFix();
  const [f, setF] = useState<Draft>(() => {
    const fresh = {
      ...BLANK,
      // The same on every try, so the server counts the visit once.
      clientId: crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`,
      followUpDay: addDays(todayIst(), 1),
      promiseDay: addDays(todayIst(), 7),
      paidDay: todayIst(),
    };
    try {
      return { ...fresh, ...JSON.parse(localStorage.getItem(key) ?? "{}") };
    } catch {
      return fresh;
    }
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<Draft>) => {
    setF((old) => ({ ...old, ...patch }));
    // What is being put right is no longer wrong.
    setErrors((old) => Object.fromEntries(Object.entries(old).filter(([k]) => !(k in patch))));
  };
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(f));
    } catch {
      // Private browsing: the form still works, it just isn't kept.
    }
  }, [f, key]);

  const done = f.status === "completed";
  // The outcome says what to ask. Only one that could mean anything offers all three as choices.
  const asks = done ? outcomeAsks(f.outcome) : null;
  const open = done && !!f.outcome && !asks;
  const paying = asks === "paid" || (open && f.paid);
  const part = paying && f.paidExtent === "partial";
  const promising = asks === "promise" || ((open || part) && f.promise);
  const mayFollow = !done || open || part;
  const following = asks === "followUp" || (mayFollow && f.followUp);
  const due = c.amountDue ?? 0;
  const left = Math.max(0, due - reportedPaid(payments).all);
  const setExtent = (paidExtent: PaidExtent) =>
    set({
      paidExtent,
      // Filled in for a full payment, unless they typed something else.
      ...(paidExtent === "full" && left && !f.paidAmount.trim() ? { paidAmount: String(left) } : {}),
      ...(paidExtent === "partial" && amount(f.paidAmount) === left ? { paidAmount: "" } : {}),
    });
  const noPhoto = rules.photo && !photos.length;
  const submit = async () => {
    const found: Record<string, string> = {};
    if (done && !f.outcome) found.outcome = "Choose the outcome.";
    if (done && !f.remark.trim()) found.remark = "Write what happened.";
    if (!done && !f.failReason) found.failReason = "Choose why it failed.";
    if (following && !f.followUpReason.trim()) found.followUpReason = "Say what to follow up on.";
    if (promising && !amount(f.promiseAmount)) found.promiseAmount = "Enter the amount.";
    if (paying && !f.paidExtent) found.paidExtent = "Choose full or partial payment.";
    if (paying && !amount(f.paidAmount)) found.paidAmount = "Enter how much they paid.";
    else if (part && due && amount(f.paidAmount) >= due)
      found.paidAmount = `That is all of the ${formatMoney(due)} due. Choose Full payment, or check the amount.`;
    if (noPhoto && !f.photoReason.trim()) found.photoReason = "Take a photo, or say why you can't.";
    setErrors(found);
    if (Object.keys(found).length) {
      window.setTimeout(
        () => document.querySelector<HTMLElement>('#visit-result [aria-invalid="true"]')?.focus(),
        0,
      );
      return;
    }
    setBusy(true);
    try {
      const r = await call(
        api.cases.visits[":id"].submit.$post({
          param: { id: String(v.id) },
          json: {
            clientId: f.clientId,
            status: f.status,
            outcome: done ? f.outcome : "",
            failReason: done ? "" : f.failReason,
            remark: f.remark,
            at: gps.fix,
            pinHere: f.pinHere && !!gps.fix,
            photoReason: f.photoReason,
            followUp: following ? { day: f.followUpDay, reason: f.followUpReason } : null,
            promise: promising ? { amount: amount(f.promiseAmount), day: f.promiseDay } : null,
            paid: paying
              ? {
                  amount: amount(f.paidAmount),
                  extent: f.paidExtent || null,
                  day: f.paidDay,
                  channel: f.paidChannel,
                  reference: f.paidReference,
                }
              : null,
          },
        }),
      );
      gps.stop();
      localStorage.removeItem(key);
      toast.success(r.message);
      window.scrollTo({ top: 0 });
      refresh();
    } catch (err) {
      setErrors((err instanceof ApiError && err.fields) || {});
      toast.error(
        err instanceof ApiError && err.status === 0
          ? "No connection. What you wrote is kept on this phone: submit again when you are back online."
          : errorMessage(err),
      );
    } finally {
      setBusy(false);
    }
  };

  const input = (k: keyof Draft, label: string, type = "text", required = false) => (
    <Field label={label} required={required} error={errors[k]}>
      {(p) => (
        <Input
          {...p}
          type={type === "money" ? "text" : type}
          inputMode={type === "money" ? "decimal" : undefined}
          value={String(f[k])}
          maxLength={200}
          onChange={(e) => set({ [k]: e.target.value })}
        />
      )}
    </Field>
  );

  return (
    <Panel id="visit-result" className="border-transparent">
      <PanelHeader
        title="What happened"
        description={v.startedAt ? `Started ${formatDateTime(v.startedAt)}` : ""}
      />
      <form
        noValidate
        className="grid gap-4 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Segmented
          label="Result"
          value={f.status}
          onChange={(status) => set({ status })}
          className="justify-self-start"
          options={[
            { value: "completed", label: "Completed" },
            { value: "unsuccessful", label: "Could not complete" },
          ]}
        />
        {done ? (
          <Field label="Outcome" required error={errors.outcome}>
            {(p) => (
              <Select
                {...p}
                value={f.outcome}
                placeholder="Choose the outcome"
                options={offered(lists.visitOutcomes, null)}
                onChange={(e) => set({ outcome: e.target.value })}
              />
            )}
          </Field>
        ) : (
          <Field label="Why" required error={errors.failReason}>
            {(p) => (
              <Select
                {...p}
                value={f.failReason}
                placeholder="Choose a reason"
                options={offered(lists.failReasons, null)}
                onChange={(e) => set({ failReason: e.target.value })}
              />
            )}
          </Field>
        )}
        {(!done || !!f.outcome) && (
          <div className="grid gap-3">
            {open && (
              <Checkbox
                label="They say they have already paid"
                checked={f.paid}
                onChange={(e) => set({ paid: e.target.checked })}
              />
            )}
            {paying && (
              <>
                <div className="grid justify-items-start gap-1.5">
                  <p className="text-[13px] font-semibold text-soft">
                    How much of it did they pay?{" "}
                    <span className="text-danger" aria-hidden>
                      *
                    </span>
                  </p>
                  <Segmented<PaidExtent | "">
                    label="Full or partial payment"
                    value={f.paidExtent}
                    onChange={(x) => x && setExtent(x)}
                    options={(Object.keys(PAID_EXTENTS) as PaidExtent[]).map((value) => ({
                      value,
                      label: PAID_EXTENTS[value],
                    }))}
                  />
                  {errors.paidExtent && (
                    <p className="text-[12.5px] font-semibold text-danger" role="alert">
                      {errors.paidExtent}
                    </p>
                  )}
                </div>
                <FormGrid className="items-start">
                  {input("paidAmount", "Amount they paid (₹)", "money", true)}
                  {input("paidDay", "Paid on", "date", true)}
                  {input("paidChannel", "How they paid")}
                  {input("paidReference", "Receipt or UTR number")}
                </FormGrid>
                {due > 0 && amount(f.paidAmount) > 0 && (
                  <p className="text-[13.5px] text-soft">
                    {amount(f.paidAmount) < left ? (
                      <>
                        Still to pay after this: <b>{formatMoney(left - amount(f.paidAmount))}</b>
                      </>
                    ) : (
                      "This covers all that is left to pay."
                    )}
                  </p>
                )}
              </>
            )}
            {(open || part) && (
              <Checkbox
                label={part ? "They promised to pay the rest" : "They promised to pay"}
                checked={f.promise}
                onChange={(e) => set({ promise: e.target.checked })}
              />
            )}
            {promising && (
              <FormGrid className="items-start">
                {input("promiseAmount", "Amount they promised (₹)", "money", true)}
                {input("promiseDay", "They will pay by", "date", true)}
              </FormGrid>
            )}
            {(promising || paying) && <MoneyReminder />}
            {mayFollow && (
              <Checkbox
                label="Follow up later"
                checked={f.followUp}
                onChange={(e) => set({ followUp: e.target.checked })}
              />
            )}
            {following && (
              <FormGrid className="items-start">
                {input("followUpDay", asks === "followUp" ? "Contact them again on" : "Day", "date", true)}
                {input("followUpReason", "What to do", "text", true)}
              </FormGrid>
            )}
          </div>
        )}
        <Field label="Notes" required={done} error={errors.remark}>
          {(p) => (
            <Textarea
              {...p}
              rows={4}
              value={f.remark}
              maxLength={4000}
              placeholder="Whom you met and what was said"
              onChange={(e) => set({ remark: e.target.value })}
            />
          )}
        </Field>

        <div className="grid gap-2">
          <p className="text-[13px] font-semibold text-soft">
            Photos{rules.photo ? "" : " (optional)"}
            <span className="font-normal text-faint">
              {" "}
              · up to {MAX_VISIT_PHOTOS}, straight from the camera
            </span>
          </p>
          <TakePhotos visitId={v.id} photos={photos} required={rules.photo} />
          {noPhoto && input("photoReason", "Can't take one? Say why")}
        </div>

        <div className="grid gap-2 border-t border-line pt-4">
          <p className="text-[13px] font-semibold text-soft">Location as you leave</p>
          <FetchLocation gps={gps} />
          {!b.pinned && gps.fix && (
            <Checkbox
              label="This is the borrower's address: save the place for next time"
              checked={f.pinHere}
              onChange={(e) => set({ pinHere: e.target.checked })}
            />
          )}
          {!gps.fix && (
            <p className="text-[12.5px] text-faint">
              You can submit without it. Your manager sees that it is missing.
            </p>
          )}
        </div>
        <Button type="submit" size="lg" loading={busy}>
          <Check /> Submit visit
        </Button>
      </form>
    </Panel>
  );
}
