import {
  type AttendanceMode,
  LEAVE_LABELS,
  LEAVE_TYPES,
  type LeaveType,
  REQUEST_DAYS_BACK,
} from "@crm/shared/attendance";
import { addDays, todayIst } from "@crm/shared/time";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { CalendarPlus, Check, ClipboardCheck, Clock3, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Avatar, Badge, EmptyState, Panel, PanelHeader, Skeleton } from "@/components/ui/display";
import { Checkbox, Field, FormGrid, Input, Select, Textarea } from "@/components/ui/field";
import { api, call } from "@/lib/api";
import { useOptimistic } from "@/lib/query";
import { formatDay } from "@/lib/utils";
import { approvalsQuery, clock } from "./queries";

const KEYS = [["attendance"]];

const fetchMine = () => call(api.attendance.requests.$get());
export const myRequestsQuery = queryOptions({ queryKey: ["attendance", "requests"], queryFn: fetchMine });

type Request = Awaited<ReturnType<typeof fetchMine>>["requests"][number];

const STATUS_TONE = {
  pending: "warning",
  approved: "success",
  rejected: "danger",
  cancelled: "neutral",
} as const;
const STATUS_LABEL = {
  pending: "Waiting",
  approved: "Approved",
  rejected: "Rejected",
  cancelled: "Cancelled",
};

const shortDay = (d: string) => formatDay(d, { weekday: "short", day: "numeric", month: "short" });

/** "Casual leave · Mon 8 Dec – Wed 10 Dec" or "Correction · Mon 8 Dec · 09:30–18:00 · Office". */
export function requestLine(
  r: Pick<Request, "kind" | "day" | "endDay" | "leaveType" | "punchIn" | "punchOut" | "mode">,
) {
  if (r.kind === "leave")
    return `${LEAVE_LABELS[r.leaveType ?? "other"]} · ${shortDay(r.day)}${r.endDay ? ` – ${shortDay(r.endDay)}` : ""}`;
  return `Correction · ${shortDay(r.day)} · ${r.punchIn}–${r.punchOut} · ${r.mode === "wfh" ? "WFH" : "Office"}`;
}

// ---------- the person's side ----------

export function CorrectionDialog({ day: initial, onClose }: { day?: string | null; onClose: () => void }) {
  const today = todayIst();
  const [day, setDay] = useState(initial ?? addDays(today, -1));
  const [mode, setMode] = useState<AttendanceMode>("office");
  const [punchIn, setPunchIn] = useState("09:30");
  const [punchOut, setPunchOut] = useState("18:00");
  const [reason, setReason] = useState("");
  const send = useOptimistic({
    mutationFn: () =>
      call(api.attendance.requests.correction.$post({ json: { day, mode, punchIn, punchOut, reason } })),
    invalidate: KEYS,
    success: (r) => r.message,
    onSuccess: onClose,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Fix a day"
        description={`Forgot to punch in or out? Send the right times to a manager. Up to ${REQUEST_DAYS_BACK} days back.`}
        size="sm"
      >
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            send.mutate(undefined);
          }}
        >
          <FormGrid>
            <Field label="Day" required>
              {(p) => (
                <Input
                  {...p}
                  type="date"
                  value={day}
                  min={addDays(today, -REQUEST_DAYS_BACK)}
                  max={addDays(today, -1)}
                  onChange={(e) => setDay(e.target.value)}
                  required
                />
              )}
            </Field>
            <Field label="Worked from">
              {(p) => (
                <Select {...p} value={mode} onChange={(e) => setMode(e.target.value as AttendanceMode)}>
                  <option value="office">Office</option>
                  <option value="wfh">Home</option>
                </Select>
              )}
            </Field>
            <Field label="Punch in" required>
              {(p) => (
                <Input
                  {...p}
                  type="time"
                  value={punchIn}
                  onChange={(e) => setPunchIn(e.target.value)}
                  required
                />
              )}
            </Field>
            <Field label="Punch out" required>
              {(p) => (
                <Input
                  {...p}
                  type="time"
                  value={punchOut}
                  onChange={(e) => setPunchOut(e.target.value)}
                  required
                />
              )}
            </Field>
          </FormGrid>
          <Field label="What happened" required>
            {(p) => (
              <Textarea
                {...p}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Forgot to punch in when I arrived."
                maxLength={500}
                rows={2}
                required
              />
            )}
          </Field>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={send.isPending}>
              Send to manager
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function LeaveDialog({ onClose }: { onClose: () => void }) {
  const today = todayIst();
  const [day, setDay] = useState(addDays(today, 1));
  const [endDay, setEndDay] = useState("");
  const [leaveType, setLeaveType] = useState<LeaveType>("casual");
  const [reason, setReason] = useState("");
  const send = useOptimistic({
    mutationFn: () =>
      call(api.attendance.requests.leave.$post({ json: { day, endDay: endDay || null, leaveType, reason } })),
    invalidate: KEYS,
    success: (r) => r.message,
    onSuccess: onClose,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Ask for leave"
        description="Approved leave shows on those days instead of absent. Weekly offs and holidays inside it stay as they are."
        size="sm"
      >
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            send.mutate(undefined);
          }}
        >
          <FormGrid>
            <Field label="From" required>
              {(p) => (
                <Input
                  {...p}
                  type="date"
                  value={day}
                  min={addDays(today, -REQUEST_DAYS_BACK)}
                  onChange={(e) => setDay(e.target.value)}
                  required
                />
              )}
            </Field>
            <Field label="To" hint="Leave empty for one day">
              {(p) => (
                <Input
                  {...p}
                  type="date"
                  value={endDay}
                  min={day}
                  onChange={(e) => setEndDay(e.target.value)}
                />
              )}
            </Field>
          </FormGrid>
          <Field label="Type">
            {(p) => (
              <Select {...p} value={leaveType} onChange={(e) => setLeaveType(e.target.value as LeaveType)}>
                {LEAVE_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {LEAVE_LABELS[t]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Reason">
            {(p) => (
              <Textarea
                {...p}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={500}
                rows={2}
              />
            )}
          </Field>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={send.isPending}>
              Send to manager
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function MyRequests({ onFix }: { onFix: (day: string | null) => void }) {
  const { data } = useQuery(myRequestsQuery);
  const [leave, setLeave] = useState(false);
  const cancel = useOptimistic({
    mutationFn: (r: Request) =>
      call(api.attendance.requests[":id"].cancel.$post({ param: { id: String(r.id) } })),
    invalidate: KEYS,
    success: (r) => r.message,
  });
  const list = data?.requests ?? [];
  return (
    <Panel>
      <PanelHeader
        title="Requests"
        description="Fix a day you forgot to punch, or ask for leave. A manager approves them."
        actions={
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" onClick={() => onFix(null)}>
              <Clock3 aria-hidden /> Fix a day
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setLeave(true)}>
              <CalendarPlus aria-hidden /> Ask for leave
            </Button>
          </div>
        }
      />
      {!data ? (
        <Skeleton className="m-4 h-16" />
      ) : !list.length ? (
        <p className="px-4 py-3 text-[13.5px] text-soft">No requests in the last two months.</p>
      ) : (
        <ul>
          {list.map((r) => (
            <li
              key={r.id}
              className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-2 last:border-b-0"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-semibold">{requestLine(r)}</span>
                {(r.reason || r.decisionNote) && (
                  <span className="block truncate text-[12.5px] text-soft">
                    {r.reason}
                    {r.decisionNote ? ` · Manager: “${r.decisionNote}”` : ""}
                  </span>
                )}
              </span>
              <Badge tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</Badge>
              {r.status === "pending" && (
                <Button size="sm" variant="ghost" loading={cancel.isPending} onClick={() => cancel.mutate(r)}>
                  Cancel
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {leave && <LeaveDialog onClose={() => setLeave(false)} />}
    </Panel>
  );
}

// ---------- the managers' side ----------

export function RequestsQueue() {
  const { data } = useQuery(approvalsQuery);
  const items = data?.requests ?? [];
  const [chosen, setChosen] = useState<Set<number>>(new Set());
  const [note, setNote] = useState("");
  useEffect(() => {
    setChosen((old) => new Set([...old].filter((id) => items.some((i) => i.id === id))));
  }, [items]);
  const decide = useOptimistic({
    mutationFn: (v: { ids: number[]; decision: "approved" | "rejected" }) =>
      call(api.attendance.requests.decide.$post({ json: { ...v, note } })),
    invalidate: KEYS,
    success: (r) => r.message,
    onSuccess: () => {
      setChosen(new Set());
      setNote("");
    },
  });
  const reject = async (ids: number[]) => {
    const ok = await confirmAction({
      title: ids.length === 1 ? "Reject this request?" : `Reject ${ids.length} requests?`,
      description: "The days stay as they are. The person is told.",
      confirmLabel: "Reject",
      danger: true,
    });
    if (ok) decide.mutate({ ids, decision: "rejected" });
  };
  if (!data) return <Skeleton className="h-32" />;
  if (!items.length)
    return (
      <Panel>
        <EmptyState icon={<ClipboardCheck />} title="No corrections or leave requests waiting" />
      </Panel>
    );
  return (
    <Panel>
      <PanelHeader
        title={`Corrections and leave · ${items.length}`}
        description="An approved correction writes that day's times. Approved leave shows instead of absent."
      />
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
        <Checkbox
          checked={chosen.size === items.length}
          onChange={(e) => setChosen(e.target.checked ? new Set(items.map((i) => i.id)) : new Set())}
          aria-label="Choose all requests"
        />
        <span className="text-[13px] text-soft">{chosen.size ? `${chosen.size} chosen` : "Choose all"}</span>
        <Input
          className="ml-auto h-8 w-full sm:w-64"
          placeholder="Note for the person (optional)"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={500}
        />
        <Button
          size="sm"
          disabled={!chosen.size}
          loading={decide.isPending}
          onClick={() => decide.mutate({ ids: [...chosen], decision: "approved" })}
        >
          <Check aria-hidden /> Approve
        </Button>
        <Button size="sm" variant="danger" disabled={!chosen.size} onClick={() => reject([...chosen])}>
          <X aria-hidden /> Reject
        </Button>
      </div>
      <ul>
        {items.map((r) => (
          <li
            key={r.id}
            className="flex min-h-14 flex-wrap items-center gap-3 border-b border-line px-4 py-2 last:border-b-0"
          >
            <Checkbox
              checked={chosen.has(r.id)}
              onChange={(e) =>
                setChosen((old) => {
                  const next = new Set(old);
                  if (e.target.checked) next.add(r.id);
                  else next.delete(r.id);
                  return next;
                })
              }
              aria-label={`Choose ${r.name}'s request`}
            />
            <Avatar name={r.name} className="size-8" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14px] font-semibold">{r.name}</span>
              <span className="block text-[12.5px] text-soft">{requestLine(r)}</span>
              {r.kind === "correction" && (
                <span className="block text-[12px] text-faint">
                  Now:{" "}
                  {r.current
                    ? `${r.current.mode === "wfh" ? "WFH" : "Office"} ${clock(r.current.punchInAt)}${r.current.punchOutAt ? `–${clock(r.current.punchOutAt)}` : ", no punch-out"}`
                    : "no punch-in"}
                </span>
              )}
              {r.reason && <span className="block text-[12.5px] italic text-soft">“{r.reason}”</span>}
            </span>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => decide.mutate({ ids: [r.id], decision: "approved" })}
            >
              Approve
            </Button>
            <Button size="sm" variant="ghost" onClick={() => reject([r.id])}>
              Reject
            </Button>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
