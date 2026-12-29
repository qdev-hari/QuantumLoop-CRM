import { nowTimeIst, todayIst } from "@crm/shared/time";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, CalendarClock, Check, Copy, Loader2, Pencil, Users, Video, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Reveal } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Badge, Skeleton } from "@/components/ui/display";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { PeoplePicker } from "@/features/chat/group-dialogs";
import { calendarQuery } from "@/features/profile/calendar-panel";
import { ApiError, api, call, errorMessage } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { allowMeetings, allowMeetingsFullPage, type GoogleAsk } from "@/lib/google";
import { directoryQuery } from "@/lib/people";
import { formatDay } from "@/lib/utils";
import {
  LENGTHS,
  lengthLabel,
  MEETINGS_KEY,
  type MeetingItem,
  type MeetingTarget,
  meetingQuery,
} from "./queries";

/** Opens a meeting's Google Meet link in a new tab. */
export function JoinButton({
  meeting,
  size = "md",
  variant,
  label,
}: {
  meeting: Pick<MeetingItem, "meetUrl" | "status">;
  size?: "sm" | "md" | "lg";
  variant?: "primary" | "secondary";
  label?: string;
}) {
  return (
    <Button asChild size={size} variant={variant ?? (meeting.status === "ended" ? "secondary" : "primary")}>
      <a href={meeting.meetUrl} target="_blank" rel="noreferrer">
        <Video aria-hidden /> {label ?? (meeting.status === "ended" ? "Open link" : "Join")}
      </a>
    </Button>
  );
}

export async function copyLink(url: string) {
  try {
    await navigator.clipboard.writeText(url);
    toast.success("Link copied.");
  } catch {
    toast.error("The link could not be copied. Select it and copy it yourself.");
  }
}

export function whenText(m: Pick<MeetingItem, "date" | "time" | "endTime">) {
  return `${formatDay(m.date, { weekday: "short" })} · ${m.time} to ${m.endTime} IST`;
}

/** The next half hour from now in India, for a meeting planned today; ten o'clock for another day. */
function defaultTime(day: string) {
  if (day !== todayIst()) return "10:00";
  const [h, m] = nowTimeIst().split(":").map(Number);
  const next = h! * 60 + m! + 30 - ((m! + 30) % 30);
  return next >= 24 * 60
    ? "23:59"
    : `${String(Math.floor(next / 60)).padStart(2, "0")}:${String(next % 60).padStart(2, "0")}`;
}

/**
 * Start or schedule a Google Meet meeting, or open one that exists. From a conversation the people
 * are those in it and the link is posted there. A person who has not yet let the CRM create
 * meetings is taken through Google's permission window first, without leaving the dialog.
 */
export function MeetingDialog({
  target,
  onClose,
  onSaved,
}: {
  target: MeetingTarget | null;
  onClose: () => void;
  /** After a meeting is made or changed: the day it is on. */
  onSaved?: (day: string) => void;
}) {
  return (
    <Dialog open={target !== null} onOpenChange={(o) => !o && onClose()}>
      {target?.kind === "new" && <NewMeeting target={target} onClose={onClose} onSaved={onSaved} />}
      {target?.kind === "open" && (
        <OpenMeeting key={target.id} id={target.id} onClose={onClose} onSaved={onSaved} />
      )}
    </Dialog>
  );
}

function ErrorLine({ error }: { error: string | null }) {
  return (
    <Reveal show={!!error}>
      <div
        role="alert"
        className="flex items-start gap-2 rounded-control bg-danger-soft px-3 py-2.5 text-[13.5px] font-semibold text-danger"
      >
        <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span className="min-w-0">{error}</span>
      </div>
    </Reveal>
  );
}

type Form = {
  mode: "now" | "later";
  title: string;
  date: string;
  time: string;
  duration: string;
  notes: string;
  people: ReadonlySet<number>;
};

/** The fields shared by a new meeting and a change to one. */
function MeetingFields({
  form,
  set,
  showWhen,
  choosePeople,
  fields,
  titleHint,
}: {
  form: Form;
  set: <K extends keyof Form>(key: K, value: Form[K]) => void;
  showWhen: boolean;
  choosePeople: boolean;
  fields: Record<string, string>;
  titleHint?: string;
}) {
  const me = useMe();
  const directory = useQuery(directoryQuery).data?.users ?? [];
  const others = directory.filter((u) => u.id !== me.id);
  return (
    <>
      <Field label="What is it about?" hint={titleHint} error={fields.title}>
        {(p) => (
          <Input
            {...p}
            value={form.title}
            maxLength={200}
            placeholder="Weekly review, a call with a customer…"
            onChange={(e) => set("title", e.target.value)}
            autoFocus
          />
        )}
      </Field>
      <Reveal show={showWhen}>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)_minmax(0,2fr)]">
          <Field label="Date" required error={fields.date}>
            {(p) => (
              <Input
                {...p}
                type="date"
                value={form.date}
                min={todayIst()}
                onChange={(e) => set("date", e.target.value)}
              />
            )}
          </Field>
          <Field label="Time (IST)" required error={fields.time}>
            {(p) => (
              <Input {...p} type="time" value={form.time} onChange={(e) => set("time", e.target.value)} />
            )}
          </Field>
          <Field label="Length" error={fields.duration}>
            {(p) => (
              <Select
                {...p}
                value={form.duration}
                onChange={(e) => set("duration", e.target.value)}
                options={[...new Set([...LENGTHS, Number(form.duration) || 30])]
                  .sort((a, b) => a - b)
                  .map((n) => ({ value: String(n), label: lengthLabel(n) }))}
              />
            )}
          </Field>
        </div>
      </Reveal>
      {choosePeople && (
        <div className="grid gap-1.5">
          <p className="text-[13px] font-semibold text-soft">
            Who is in it?{" "}
            <span className="font-normal text-faint">
              {form.people.size
                ? `${form.people.size} chosen`
                : "Optional. You can also share the link yourself."}
            </span>
          </p>
          <PeoplePicker
            people={others}
            selected={form.people}
            onToggle={(id) => {
              const next = new Set(form.people);
              if (!next.delete(id)) next.add(id);
              set("people", next);
            }}
            label="People to invite"
          />
          {fields.people && <p className="text-[12.5px] font-semibold text-danger">{fields.people}</p>}
        </div>
      )}
      <Reveal show={showWhen}>
        <Field label="Notes" hint="Optional. Shown to everyone invited." error={fields.notes}>
          {(p) => (
            <Textarea
              {...p}
              rows={2}
              maxLength={2000}
              value={form.notes}
              placeholder="What to prepare, an agenda…"
              onChange={(e) => set("notes", e.target.value)}
            />
          )}
        </Field>
      </Reveal>
    </>
  );
}

/** The step where Google is asked for permission in its own window. */
function GoogleStep({
  state,
  onAsk,
  onCancel,
}: {
  state: "ask" | "waiting" | "blocked";
  onAsk: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="grid gap-4 py-2">
      <div className="flex items-start gap-3 rounded-panel border border-line bg-panel-tint p-4">
        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-accent-soft text-accent">
          <Video className="size-5" aria-hidden />
        </span>
        <div className="min-w-0 text-[14px]">
          <p className="font-bold">
            {state === "waiting" ? "Finish in the Google window" : "Google needs your permission once"}
          </p>
          <p className="mt-1 text-soft">
            {state === "waiting"
              ? "Choose your Google account and allow the CRM to create Google Meet meetings. This dialog carries on by itself."
              : state === "blocked"
                ? "Your browser stopped the Google window from opening. Try again, or carry on in this tab and come back here afterwards."
                : "To make a meeting link the CRM has to be allowed to create Google Meet meetings with your Google account. It can only see the meetings it creates."}
          </p>
          {state === "waiting" && (
            <p className="mt-2 flex items-center gap-2 text-[13px] font-semibold text-soft">
              <Loader2 className="size-4 animate-spin" aria-hidden /> Waiting for Google…
            </p>
          )}
        </div>
      </div>
      <DialogFooter>
        <Button variant="secondary" onClick={onCancel}>
          {state === "waiting" ? "Cancel" : "Back"}
        </Button>
        {state === "blocked" && (
          <Button variant="secondary" onClick={allowMeetingsFullPage}>
            Continue in this tab
          </Button>
        )}
        <Button onClick={onAsk}>{state === "waiting" ? "Open the window again" : "Allow with Google"}</Button>
      </DialogFooter>
    </div>
  );
}

function NewMeeting({
  target,
  onClose,
  onSaved,
}: {
  target: Extract<MeetingTarget, { kind: "new" }>;
  onClose: () => void;
  onSaved?: (day: string) => void;
}) {
  const qc = useQueryClient();
  const calendar = useQuery(calendarQuery).data;
  const day = target.day && target.day >= todayIst() ? target.day : todayIst();
  const [form, setForm] = useState<Form>(() => ({
    mode: "now",
    title: target.title ?? "",
    date: day,
    time: defaultTime(day),
    duration: "30",
    notes: "",
    people: new Set<number>(),
  }));
  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [google, setGoogle] = useState<"ask" | "waiting" | "blocked" | null>(null);
  const [ready, setReady] = useState<MeetingItem | null>(null);
  const asking = useRef<GoogleAsk | null>(null);
  useEffect(() => () => asking.current?.cancel(), []);

  const unavailable = calendar ? !calendar.available && !calendar.connection : false;

  /** Saves the meeting. `tab` is a tab opened on the click, to show the meeting in once it has a link. */
  const create = async (tab: Window | null) => {
    setBusy(true);
    setError(null);
    setFields({});
    try {
      const now = form.mode === "now";
      const r = await call(
        api.meetings.$post({
          json: {
            title: form.title,
            now,
            ...(now ? {} : { date: form.date, time: form.time, duration: form.duration, notes: form.notes }),
            ...(target.chat ? { chat: target.chat } : { people: [...form.people] }),
          },
        }),
      );
      qc.invalidateQueries({ queryKey: MEETINGS_KEY });
      onSaved?.(r.day);
      if (!now) {
        toast.success("Meeting scheduled. Everyone invited has been told.");
        onClose();
      } else if (tab) {
        tab.location.href = r.meeting.meetUrl;
        toast.success("Meeting started. It opened in a new tab.");
        onClose();
      } else setReady(r.meeting);
    } catch (err) {
      tab?.close();
      if (err instanceof ApiError && err.extra.google) setGoogle("ask");
      else {
        setError(errorMessage(err));
        if (err instanceof ApiError && err.fields) setFields(err.fields);
      }
    } finally {
      setBusy(false);
    }
  };

  /** Must run inside a click, or the browser blocks the window. */
  const askGoogle = () => {
    asking.current?.cancel();
    const ask = allowMeetings();
    asking.current = ask;
    if (!ask) return setGoogle("blocked");
    setGoogle("waiting");
    void ask.result.then(async (r) => {
      if (asking.current !== ask) return;
      asking.current = null;
      await qc.invalidateQueries({ queryKey: calendarQuery.queryKey });
      setGoogle(null);
      if (r.ok) await create(null);
      else if (r.error) setError(r.error);
    });
  };

  // The Google window can be finished without this one hearing of it (another browser profile, a
  // lost message): look again whenever the person comes back here.
  useEffect(() => {
    if (google !== "waiting") return;
    const check = async () => {
      const fresh = await qc.fetchQuery({ ...calendarQuery, staleTime: 0 });
      if (!fresh.canMeet || !asking.current) return;
      asking.current = null;
      setGoogle(null);
      await create(null);
    };
    const onFocus = () => void check().catch(() => {});
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [google]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (form.mode === "later" && (!form.date || !form.time)) return setError("Choose a date and a time.");
    // Known not to be allowed yet: Google's window opens on this very click.
    if (calendar && !calendar.canMeet) return askGoogle();
    let tab: Window | null = null;
    if (form.mode === "now") {
      tab = window.open("", "_blank");
      if (tab) {
        tab.opener = null;
        tab.document.title = "Starting your meeting…";
        tab.document.body.textContent = "Starting your meeting…";
      }
    }
    void create(tab);
  };

  const withNames = target.withNames?.length ? target.withNames.join(", ") : null;
  if (ready)
    return (
      <DialogContent title="Your meeting is ready" description={ready.title}>
        <div className="grid gap-4 py-1">
          <div className="grid justify-items-center gap-3 rounded-panel border border-line bg-panel-tint px-4 py-6 text-center">
            <JoinButton meeting={ready} size="lg" label="Join the meeting" />
            <p className="break-all text-[13px] text-soft">{ready.meetUrl}</p>
            <Button variant="ghost" size="sm" onClick={() => copyLink(ready.meetUrl)}>
              <Copy aria-hidden /> Copy link
            </Button>
          </div>
          <p className="text-[13.5px] text-soft">
            {ready.people.length > 1
              ? `${ready.people.length - 1} ${ready.people.length === 2 ? "person has" : "people have"} been told and can join from their notification${target.chat ? " or from the conversation" : ""}.`
              : "Share the link with anyone you want in it."}
          </p>
          <DialogFooter>
            <Button variant="secondary" onClick={onClose}>
              Done
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    );

  return (
    <DialogContent
      title="New meeting"
      description="A Google Meet link, made with your Google account. Times are India Standard Time."
    >
      {google ? (
        <GoogleStep
          state={google}
          onAsk={askGoogle}
          onCancel={() => {
            asking.current?.cancel();
            asking.current = null;
            setGoogle(null);
          }}
        />
      ) : (
        <form className="grid gap-4" noValidate onSubmit={submit}>
          <ErrorLine error={error} />
          {unavailable && (
            <p className="rounded-control bg-warning-soft px-3 py-2.5 text-[13.5px] font-semibold text-warning">
              Google is not set up for this CRM yet, so meetings cannot be started. Ask your administrator.
            </p>
          )}
          <Segmented
            label="When"
            value={form.mode}
            onChange={(mode) => set("mode", mode)}
            options={[
              { value: "now", label: "Start now" },
              { value: "later", label: "Schedule" },
            ]}
            className="justify-self-start"
          />
          {withNames && (
            <p className="flex min-w-0 items-start gap-2 text-[13.5px] text-soft">
              <Users className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span className="min-w-0">
                With <span className="font-semibold text-ink">{withNames}</span>. The link is posted in the
                conversation.
              </span>
            </p>
          )}
          <MeetingFields
            form={form}
            set={set}
            showWhen={form.mode === "later"}
            choosePeople={!target.chat}
            fields={fields}
            titleHint={target.chat ? undefined : 'Optional. Left empty it is called "Meeting".'}
          />
          <DialogFooter>
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={busy} disabled={unavailable}>
              {form.mode === "now" ? (
                <>
                  <Video aria-hidden /> Start meeting
                </>
              ) : (
                <>
                  <CalendarClock aria-hidden /> Schedule meeting
                </>
              )}
            </Button>
          </DialogFooter>
        </form>
      )}
    </DialogContent>
  );
}

const STATUS: Record<
  MeetingItem["status"],
  { label: string; tone: "success" | "blue" | "neutral" | "danger" }
> = {
  live: { label: "Happening now", tone: "success" },
  upcoming: { label: "Upcoming", tone: "blue" },
  ended: { label: "Ended", tone: "neutral" },
  cancelled: { label: "Cancelled", tone: "danger" },
};

export function MeetingStatus({ status }: { status: MeetingItem["status"] }) {
  const s = STATUS[status];
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

function OpenMeeting({
  id,
  onClose,
  onSaved,
}: {
  id: number;
  onClose: () => void;
  onSaved?: (day: string) => void;
}) {
  const qc = useQueryClient();
  const me = useMe();
  const query = useQuery(meetingQuery(id));
  const meeting = query.data?.meeting;
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);

  const cancel = async () => {
    if (!meeting) return;
    const ok = await confirmAction({
      title: "Cancel this meeting?",
      description:
        meeting.people.length > 1
          ? "Everyone invited is told, and it leaves their calendars."
          : "It leaves your calendar.",
      confirmLabel: "Cancel the meeting",
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await call(api.meetings[":id"].cancel.$post({ param: { id: String(id) } }));
      qc.invalidateQueries({ queryKey: MEETINGS_KEY });
      toast.success("Meeting cancelled.");
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (!meeting)
    return (
      <DialogContent title="Meeting">
        {query.isError ? (
          <p className="py-6 text-center text-soft">{errorMessage(query.error)}</p>
        ) : (
          <div className="grid gap-4 py-2">
            <Skeleton className="h-10" />
            <Skeleton className="h-20" />
          </div>
        )}
      </DialogContent>
    );

  if (editing)
    return (
      <EditMeeting
        meeting={meeting}
        onBack={() => setEditing(false)}
        onDone={(day) => {
          setEditing(false);
          onSaved?.(day);
        }}
      />
    );

  const open = meeting.status !== "cancelled";
  return (
    <DialogContent title={meeting.title} description={whenText(meeting)}>
      <div className="grid gap-4 py-1">
        <div className="flex flex-wrap items-center gap-2">
          <MeetingStatus status={meeting.status} />
          {meeting.by && (
            <span className="text-[13px] text-soft">
              Set up by {meeting.by.id === me.id ? "you" : meeting.by.name}
            </span>
          )}
        </div>
        {open && (
          <div className="flex flex-wrap items-center gap-2 rounded-panel border border-line bg-panel-tint p-3">
            <JoinButton meeting={meeting} size="lg" label="Join the meeting" />
            <Button variant="ghost" size="sm" onClick={() => copyLink(meeting.meetUrl)}>
              <Copy aria-hidden /> Copy link
            </Button>
            <span className="min-w-0 basis-full break-all text-[12.5px] text-faint">{meeting.meetUrl}</span>
          </div>
        )}
        <div>
          <p className="text-[13px] font-semibold text-soft">
            {meeting.people.length} {meeting.people.length === 1 ? "person" : "people"}
          </p>
          <p className="mt-1 text-[14px]">
            {meeting.people.map((p) => (p.id === me.id ? "You" : p.name)).join(", ")}
          </p>
        </div>
        {meeting.notes && (
          <div>
            <p className="text-[13px] font-semibold text-soft">Notes</p>
            <p className="mt-1 whitespace-pre-wrap break-words text-[14px]">{meeting.notes}</p>
          </div>
        )}
        <DialogFooter>
          {meeting.mine && open && (
            <>
              <Button
                variant="ghost"
                loading={busy}
                onClick={cancel}
                className="mr-auto text-danger hover:bg-danger-soft hover:text-danger"
              >
                <X aria-hidden /> Cancel meeting
              </Button>
              <Button variant="secondary" onClick={() => setEditing(true)}>
                <Pencil aria-hidden /> Change
              </Button>
            </>
          )}
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </div>
    </DialogContent>
  );
}

function EditMeeting({
  meeting,
  onBack,
  onDone,
}: {
  meeting: MeetingItem;
  onBack: () => void;
  onDone: (day: string) => void;
}) {
  const qc = useQueryClient();
  const me = useMe();
  const [form, setForm] = useState<Form>(() => ({
    mode: "later",
    title: meeting.title,
    date: meeting.date,
    time: meeting.time,
    duration: String(meeting.durationMinutes),
    notes: meeting.notes,
    people: new Set(meeting.people.map((p) => p.id).filter((id) => id !== me.id)),
  }));
  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setFields({});
    try {
      const r = await call(
        api.meetings[":id"].$patch({
          param: { id: String(meeting.id) },
          json: {
            title: form.title,
            date: form.date,
            time: form.time,
            duration: form.duration,
            notes: form.notes,
            people: [...form.people],
          },
        }),
      );
      qc.setQueryData(meetingQuery(meeting.id).queryKey, { meeting: r.meeting });
      qc.invalidateQueries({ queryKey: MEETINGS_KEY });
      toast.success("Meeting changed.");
      onDone(r.day);
    } catch (err) {
      setError(errorMessage(err));
      if (err instanceof ApiError && err.fields) setFields(err.fields);
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogContent
      title="Change meeting"
      description="The link stays the same. People are told when the time changes."
    >
      <form className="grid gap-4" noValidate onSubmit={save}>
        <ErrorLine error={error} />
        <MeetingFields form={form} set={set} showWhen choosePeople fields={fields} />
        <DialogFooter>
          <Button variant="secondary" onClick={onBack}>
            Back
          </Button>
          <Button type="submit" loading={busy}>
            <Check aria-hidden /> Save changes
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
