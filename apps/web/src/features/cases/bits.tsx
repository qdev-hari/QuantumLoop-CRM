// Small pieces the case screens share, and the questions their buttons ask.
import { caseMoney, metresLabel, offered, PLACE_CHECKS, type PlaceCheck } from "@crm/shared/records";
import { addDays, todayIst } from "@crm/shared/time";
import { ShieldAlert } from "lucide-react";
import type { Ask } from "@/components/ui/ask";
import { Badge, type Tone } from "@/components/ui/display";
import { api, call } from "@/lib/api";
import { useSetup } from "@/lib/setup";
import { formatDay } from "@/lib/utils";

const VISIT_STATUS: Record<string, [label: string, tone: Tone]> = {
  scheduled: ["Planned", "blue"],
  started: ["Under way", "violet"],
  completed: ["Completed", "success"],
  unsuccessful: ["Unsuccessful", "warning"],
  cancelled: ["Cancelled", "neutral"],
};
/** How a visit stands. One planned for a day already gone was missed: the Visits tab's word for it. */
export const visitStatusOf = (
  status: string,
  day?: string,
  today = todayIst(),
): [label: string, tone: Tone] =>
  status === "scheduled" && day && day < today
    ? ["Missed", "danger"]
    : (VISIT_STATUS[status] ?? [status, "neutral"]);
export function VisitStatus({ status, day }: { status: string; day?: string }) {
  const [label, tone] = visitStatusOf(status, day);
  return (
    <Badge tone={tone} className="shrink-0">
      {label}
    </Badge>
  );
}

/** What the fetched location said. Something to look at, never proof of anything. */
export function PlaceBadge({ check, metres }: { check: string | null; metres: number | null }) {
  if (!check) return null;
  const tone: Tone = check === "match" ? "success" : check === "no_pin" ? "neutral" : "warning";
  return (
    <Badge tone={tone}>
      {PLACE_CHECKS[check as PlaceCheck]}
      {check === "far" && metres !== null && `, ${metresLabel(metres)}`}
    </Badge>
  );
}

const PAY_STATUS: Record<string, [label: string, tone: Tone]> = {
  open: ["Waiting", "blue"],
  kept: ["Kept", "success"],
  broken: ["Broken", "danger"],
  unverified: ["Not verified", "warning"],
  verified: ["Verified", "success"],
  rejected: ["Could not verify", "danger"],
  withdrawn: ["Withdrawn", "neutral"],
};
/** What they say they paid, whether or not the office has checked it yet: the case's own figures. */
export const reportedPaid = (list: Array<{ kind: string; status: string; amount: number }>) => {
  const m = caseMoney(null, list);
  return { all: m.verified + m.waiting, verified: m.verified };
};

/** Where a promise or a reported payment stands. */
export const payStatus = (status: string): [label: string, tone: Tone] =>
  PAY_STATUS[status] ?? [status, "neutral"];

/** "Today", "Mon, 29 Dec", or with its year when that is not this one. */
export const shortDay = (day: string) =>
  day === todayIst()
    ? "Today"
    : formatDay(day, {
        weekday: "short",
        day: "numeric",
        month: "short",
        year: day.slice(0, 4) === todayIst().slice(0, 4) ? undefined : "numeric",
      });
export const whenText = (v: { day: string; timeFrom: string | null; timeTo: string | null }) =>
  `${shortDay(v.day)}${v.timeFrom ? `, ${v.timeFrom}${v.timeTo ? `–${v.timeTo}` : ""}` : ""}`;

/** Opens Google Maps on a tap. Nothing about the borrower is sent before that. */
export const mapsLink = (place: string | { lat: number; lng: number }) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
    typeof place === "string" ? place : `${place.lat},${place.lng}`,
  )}`;

export function MoneyReminder() {
  return (
    <p className="flex items-start gap-2 rounded-control bg-warning-soft px-3 py-2 text-[13px] text-warning">
      <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      Borrowers pay only through the bank's own channels. Never collect cash, and never ask for card, UPI PIN,
      OTP or password details.
    </p>
  );
}

export function usePriorities() {
  return useSetup("case").fields.find((f) => f.key === "priority" && !f.hidden)?.options ?? [];
}

const INVALIDATE = ["cases"];
type Person = { id: number; name: string };
const peopleOptions = (people: Person[]) => people.map((p) => ({ value: String(p.id), label: p.name }));

export function scheduleAsk(
  c: { id: number; number: string; assigneeId: number | null; priority: string | null },
  people: Person[],
  priorities: ReturnType<typeof usePriorities>,
  rules: { windowFrom: string; windowTo: string },
): Ask {
  return {
    title: `Plan a visit for ${c.number}`,
    submit: "Plan visit",
    invalidate: INVALIDATE,
    fields: [
      {
        key: "assigneeId",
        label: "Who goes",
        type: "select",
        required: true,
        empty: "Choose a person",
        value: c.assigneeId && people.some((p) => p.id === c.assigneeId) ? String(c.assigneeId) : "",
        options: peopleOptions(people),
      },
      { key: "day", label: "Day", type: "date", required: true, value: todayIst(), min: todayIst() },
      { key: "timeFrom", label: "From (optional)", type: "time" },
      { key: "timeTo", label: "To (optional)", type: "time" },
      ...(priorities.length
        ? [
            {
              key: "priority",
              label: "Priority",
              type: "select" as const,
              empty: "—",
              value: c.priority ?? "",
              options: offered(priorities, c.priority),
            },
          ]
        : []),
      { key: "instructions", label: "Instructions", type: "long" },
      windowField(rules),
    ],
    send: (v) =>
      call(
        api.cases[":id"].visits.$post({
          param: { id: String(c.id) },
          json: {
            assigneeId: Number(v.assigneeId),
            day: v.day!,
            timeFrom: v.timeFrom,
            timeTo: v.timeTo,
            priority: v.priority,
            instructions: v.instructions,
            windowReason: v.windowReason,
          },
        }),
      ),
  };
}

const windowField = (rules: { windowFrom: string; windowTo: string }) => ({
  key: "windowReason",
  label: `Why outside ${rules.windowFrom} to ${rules.windowTo}`,
  hint: "Say who asked for this time.",
  required: true,
  when: (v: Record<string, string>) =>
    Boolean(v.timeFrom) && (v.timeFrom! < rules.windowFrom || (v.timeTo || v.timeFrom!) > rules.windowTo),
});

export function changeVisitAsk(
  v0: { id: number; day: string; timeFrom: string | null; timeTo: string | null; assigneeId: number | null },
  people: Person[],
  rules: { windowFrom: string; windowTo: string },
): Ask {
  return {
    title: "Change this visit",
    submit: "Save",
    invalidate: INVALIDATE,
    fields: [
      {
        key: "assigneeId",
        label: "Who goes",
        type: "select",
        required: true,
        empty: "Choose a person",
        value: String(v0.assigneeId ?? ""),
        options: peopleOptions(people),
      },
      {
        key: "day",
        label: "Day",
        type: "date",
        required: true,
        value: [v0.day, todayIst()].sort()[1],
        min: todayIst(),
      },
      { key: "timeFrom", label: "From (optional)", type: "time", value: v0.timeFrom ?? "" },
      { key: "timeTo", label: "To (optional)", type: "time", value: v0.timeTo ?? "" },
      windowField(rules),
      { key: "reason", label: "Why it is changing", type: "long", required: true },
    ],
    send: (v) =>
      call(
        api.cases.visits[":id"].$patch({
          param: { id: String(v0.id) },
          json: {
            assigneeId: Number(v.assigneeId),
            day: v.day!,
            timeFrom: v.timeFrom,
            timeTo: v.timeTo,
            windowReason: v.windowReason,
            reason: v.reason,
          },
        }),
      ),
  };
}

export const cancelVisitAsk = (id: number): Ask => ({
  title: "Cancel this visit?",
  submit: "Cancel visit",
  danger: true,
  invalidate: INVALIDATE,
  fields: [{ key: "reason", label: "Why", required: true }],
  send: (v) =>
    call(api.cases.visits[":id"].cancel.$post({ param: { id: String(id) }, json: { reason: v.reason } })),
});

export function followUpAsk(
  caseId: number,
  number: string,
  people: Person[],
  ownerId: number | null,
  priorities: ReturnType<typeof usePriorities>,
): Ask {
  return {
    title: `Add a follow-up on ${number}`,
    submit: "Add follow-up",
    invalidate: INVALIDATE,
    errorKeys: { followUpDay: "day", followUpReason: "reason" },
    fields: [
      { key: "reason", label: "What to do", required: true },
      {
        key: "day",
        label: "Day",
        type: "date",
        required: true,
        value: addDays(todayIst(), 1),
        min: todayIst(),
      },
      ...(people.length
        ? [
            {
              key: "ownerId",
              label: "For",
              type: "select" as const,
              empty: "Me",
              value: ownerId && people.some((p) => p.id === ownerId) ? String(ownerId) : "",
              options: peopleOptions(people),
            },
          ]
        : []),
      ...(priorities.length
        ? [
            {
              key: "priority",
              label: "Priority",
              type: "select" as const,
              empty: "—",
              options: offered(priorities, null),
            },
          ]
        : []),
    ],
    send: (v) =>
      call(
        api.cases[":id"].followups.$post({
          param: { id: String(caseId) },
          json: {
            day: v.day!,
            reason: v.reason,
            ownerId: v.ownerId ? Number(v.ownerId) : null,
            priority: v.priority || null,
          },
        }),
      ),
  };
}

export const doneFollowUpAsk = (f: { id: number; reason: string }): Ask => ({
  title: "Finish this follow-up",
  description: f.reason,
  submit: "Mark as done",
  invalidate: INVALIDATE,
  fields: [{ key: "result", label: "What came of it", type: "long", required: true }],
  send: (v) =>
    call(api.cases.followups[":id"].done.$post({ param: { id: String(f.id) }, json: { result: v.result } })),
});

export const moveFollowUpAsk = (f: { id: number; reason: string }): Ask => ({
  title: "Move this follow-up",
  description: f.reason,
  submit: "Move",
  invalidate: INVALIDATE,
  fields: [
    {
      key: "day",
      label: "New day",
      type: "date",
      required: true,
      value: addDays(todayIst(), 1),
      min: todayIst(),
    },
    { key: "reason", label: "Why", required: true },
  ],
  send: (v) =>
    call(
      api.cases.followups[":id"].move.$post({
        param: { id: String(f.id) },
        json: { day: v.day!, reason: v.reason },
      }),
    ),
});
