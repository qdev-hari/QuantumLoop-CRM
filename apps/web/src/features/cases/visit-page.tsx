// A visit on the phone of the person making it: where to go, start on arrival, then what happened. What
// they type stays on the phone until it has been sent, so a lost connection costs nothing.
import { MAX_VISIT_PHOTOS, metresLabel, offered, optionLabel } from "@crm/shared/records";
import { addDays, todayIst } from "@crm/shared/time";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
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
import { Facts, Panel, PanelHeader } from "@/components/ui/display";
import { Checkbox, Field, FormGrid, Input, Select, Textarea } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { ApiError, api, call, errorMessage } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { useLocationFix } from "@/lib/location";
import { queryClient } from "@/lib/query";
import { useSetup } from "@/lib/setup";
import { formatDateTime, formatDay, formatMoney } from "@/lib/utils";
import {
  cancelVisitAsk,
  changeVisitAsk,
  MoneyReminder,
  mapsLink,
  PlaceBadge,
  VisitStatus,
  whenText,
} from "./bits";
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
        actions={<VisitStatus status={v.status} />}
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
          <Facts
            items={[
              ["Lender", c.lenderName],
              ["Amount due", formatMoney(c.amountDue)],
              ...(c.loanCategory ? ([["Loan", c.loanCategory]] as const) : []),
              ...(c.mandateRef ? ([["Authorisation letter", c.mandateRef]] as const) : []),
              ...(b.guarantorName
                ? ([["Guarantor", [b.guarantorName, b.guarantorPhone].filter(Boolean).join(", ")]] as const)
                : []),
              ["Visit by", v.assigneeName ?? ""],
            ]}
          />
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

        {data.past.length > 0 && (
          <Panel>
            <PanelHeader title="Earlier visits" />
            <ul className="divide-y divide-line">
              {data.past.map((p) => (
                <li key={p.id} className="px-4 py-2.5 text-[13.5px]">
                  <p className="font-semibold">
                    {formatDay(p.day)} ·{" "}
                    {p.outcome
                      ? optionLabel(lists.visitOutcomes, p.outcome)
                      : optionLabel(lists.failReasons, p.failReason)}
                  </p>
                  {p.remark && <p className="break-words text-soft">{p.remark}</p>}
                </li>
              ))}
            </ul>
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
      refresh();
    } catch (err) {
      const asks = err instanceof ApiError ? (err.extra.concerns as string[] | undefined) : undefined;
      if (asks) setConcerns(asks);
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
  paidAmount: "",
  paidDay: "",
  paidChannel: "",
  paidReference: "",
};
type Draft = typeof BLANK;

const amount = (s: string) => Number(s.replace(/[₹,\s]/g, "")) || 0;

function ResultForm({ detail: { visit: v, borrower: b, photos, rules } }: { detail: VisitDetail }) {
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
  const set = (patch: Partial<Draft>) => setF((old) => ({ ...old, ...patch }));
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(f));
    } catch {
      // Private browsing: the form still works, it just isn't kept.
    }
  }, [f, key]);

  const done = f.status === "completed";
  const noPhoto = rules.photo && !photos.length;
  const submit = async () => {
    const found: Record<string, string> = {};
    if (done && !f.outcome) found.outcome = "Choose the outcome.";
    if (done && !f.remark.trim()) found.remark = "Write what happened.";
    if (!done && !f.failReason) found.failReason = "Choose why it failed.";
    if (f.followUp && !f.followUpReason.trim()) found.followUpReason = "Say what to follow up on.";
    if (done && f.promise && !amount(f.promiseAmount)) found.promiseAmount = "Enter the amount.";
    if (done && f.paid && !amount(f.paidAmount)) found.paidAmount = "Enter the amount.";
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
            followUp: f.followUp ? { day: f.followUpDay, reason: f.followUpReason } : null,
            promise: done && f.promise ? { amount: amount(f.promiseAmount), day: f.promiseDay } : null,
            paid:
              done && f.paid
                ? {
                    amount: amount(f.paidAmount),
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

        {done && (
          <div className="grid gap-3">
            <Checkbox
              label="They promised to pay"
              checked={f.promise}
              onChange={(e) => set({ promise: e.target.checked })}
            />
            {f.promise && (
              <FormGrid>
                {input("promiseAmount", "Amount (₹)", "money", true)}
                {input("promiseDay", "By", "date", true)}
              </FormGrid>
            )}
            <Checkbox
              label="They say they have already paid"
              checked={f.paid}
              onChange={(e) => set({ paid: e.target.checked })}
            />
            {f.paid && (
              <FormGrid>
                {input("paidAmount", "Amount (₹)", "money", true)}
                {input("paidDay", "Paid on", "date", true)}
                {input("paidChannel", "How they paid")}
                {input("paidReference", "Receipt or UTR number")}
              </FormGrid>
            )}
            {(f.promise || f.paid) && <MoneyReminder />}
          </div>
        )}
        <Checkbox
          label="Follow up later"
          checked={f.followUp}
          onChange={(e) => set({ followUp: e.target.checked })}
        />
        {f.followUp && (
          <FormGrid>
            {input("followUpDay", "Day", "date", true)}
            {input("followUpReason", "What to do", "text", true)}
          </FormGrid>
        )}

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
