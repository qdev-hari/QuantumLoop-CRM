import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { Reveal } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/display";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { api, call, errorMessage } from "@/lib/api";
import { useOptimistic } from "@/lib/query";
import { cn } from "@/lib/utils";
import { PRESETS, type ReminderItem, reminderQuery, UNITS, WEEKDAYS, weekdayOf } from "./queries";

type Form = {
  title: string;
  date: string;
  time: string;
  notes: string;
  repeat: string;
  unit: string;
  every: string;
  days: number[];
  until: string;
};

function blankForm(day: string): Form {
  return {
    title: "",
    date: day,
    time: "09:00",
    notes: "",
    repeat: "",
    unit: "week",
    every: "1",
    days: [weekdayOf(day)],
    until: "",
  };
}

/** Values for editing a stored reminder, as Flask's edit_reminder fills its form. */
function formFor(item: ReminderItem): Form {
  const s = item.series;
  const date = s.remindAt.slice(0, 10);
  return {
    title: item.title,
    date,
    time: s.remindAt.slice(11, 16),
    notes: item.notes,
    repeat: s.preset,
    unit: s.repeatUnit || "week",
    every: String(s.repeatEvery || 1),
    days: s.repeatUnit === "week" ? s.repeatDays : [weekdayOf(date)],
    until: s.repeatUntil ?? "",
  };
}

/**
 * Add or edit a reminder. `target` is "new" or the id of a stored reminder; the item is taken
 * from the month already loaded when possible, else fetched (a shared link to another month).
 */
export function ReminderDialog({
  target,
  day,
  items,
  onClose,
  onSaved,
}: {
  target: "new" | number | undefined;
  day: string;
  items: ReminderItem[];
  onClose: () => void;
  onSaved: (day: string) => void;
}) {
  const open = target !== undefined;
  const id = typeof target === "number" ? target : null;
  const local = id !== null ? items.find((i) => i.id === id && !i.upcoming) : undefined;
  const remote = useQuery({ ...reminderQuery(id ?? 0), enabled: id !== null && !local });
  const item = local ?? remote.data?.reminder;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      {open && (
        <DialogContent
          title={id !== null ? "Edit reminder" : "Add reminder"}
          description="Only you can see this reminder. Due reminders appear while the CRM is open."
        >
          {id !== null && !item ? (
            remote.isError ? (
              <p className="py-6 text-center text-soft">{errorMessage(remote.error)}</p>
            ) : (
              <div className="grid gap-4 py-2">
                <Skeleton className="h-10" />
                <Skeleton className="h-10" />
                <Skeleton className="h-20" />
              </div>
            )
          ) : (
            <ReminderForm
              key={id ?? `new-${day}`}
              id={id}
              initial={item ? formFor(item) : blankForm(day)}
              onClose={onClose}
              onSaved={onSaved}
            />
          )}
        </DialogContent>
      )}
    </Dialog>
  );
}

function ReminderForm({
  id,
  initial,
  onClose,
  onSaved,
}: {
  id: number | null;
  initial: Form;
  onClose: () => void;
  onSaved: (day: string) => void;
}) {
  const [form, setForm] = useState<Form>(initial);
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();
  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));

  // A fresh weekly custom repeat starts on the chosen date's weekday, as in Flask.
  useEffect(() => {
    if (form.repeat === "custom" && form.unit === "week" && !form.days.length && form.date)
      set("days", [weekdayOf(form.date)]);
  }, [form.repeat, form.unit]);

  const save = useOptimistic({
    silent: true,
    mutationFn: () => {
      const json = {
        title: form.title,
        date: form.date,
        time: form.time,
        notes: form.notes,
        repeat: form.repeat,
        unit: form.unit,
        every: form.every,
        days: form.days,
        until: form.until,
      };
      return id !== null
        ? call(api.reminders[":id"].$patch({ param: { id: String(id) }, json }))
        : call(api.reminders.$post({ json }));
    },
    invalidate: [["reminders"]],
    onSuccess: (r) => {
      qc.removeQueries({ queryKey: ["reminders", "one"] });
      onSaved(r.day);
    },
  });

  const custom = form.repeat === "custom";
  return (
    <form
      className="grid gap-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        save.mutate(undefined, { onError: (err) => setError(errorMessage(err)) });
      }}
    >
      <Reveal show={!!error}>
        <div
          role="alert"
          className="flex items-start gap-2 rounded-control bg-danger-soft px-3 py-2.5 text-[13.5px] font-semibold text-danger"
        >
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span className="min-w-0">{error}</span>
        </div>
      </Reveal>
      <Field label="Reminder" required>
        {(p) => (
          <Input
            {...p}
            value={form.title}
            maxLength={300}
            placeholder="What do you want to remember?"
            onChange={(e) => set("title", e.target.value)}
            autoFocus
            required
          />
        )}
      </Field>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Field label="Date" required>
          {(p) => (
            <Input
              {...p}
              type="date"
              value={form.date}
              onChange={(e) => set("date", e.target.value)}
              required
            />
          )}
        </Field>
        <Field label="Time (IST)" required>
          {(p) => (
            <Input
              {...p}
              type="time"
              value={form.time}
              onChange={(e) => set("time", e.target.value)}
              required
            />
          )}
        </Field>
      </div>
      <Field label="Repeats">
        {(p) => (
          <Select
            {...p}
            value={form.repeat}
            onChange={(e) => set("repeat", e.target.value)}
            options={PRESETS}
          />
        )}
      </Field>
      <Reveal show={custom}>
        <fieldset className="grid gap-3 rounded-panel border border-line bg-panel-tint p-3.5">
          <legend className="px-1 text-[13px] font-semibold text-soft">Custom repeat</legend>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <label htmlFor="repeat-every" className="text-[14px] text-soft">
              Every
            </label>
            <Input
              id="repeat-every"
              type="number"
              inputMode="numeric"
              min={1}
              max={365}
              value={form.every}
              onChange={(e) => set("every", e.target.value)}
              className="w-20"
            />
            <Select
              aria-label="Repeat unit"
              value={form.unit}
              onChange={(e) => set("unit", e.target.value)}
              options={UNITS}
              className="w-32"
            />
          </div>
          <Reveal show={form.unit === "week"}>
            <fieldset className="flex flex-wrap gap-1.5">
              <legend className="sr-only">On these days</legend>
              {WEEKDAYS.map((name, n) => {
                const on = form.days.includes(n);
                return (
                  <button
                    key={name}
                    type="button"
                    aria-pressed={on}
                    onClick={() =>
                      set(
                        "days",
                        on ? form.days.filter((d) => d !== n) : [...form.days, n].sort((a, b) => a - b),
                      )
                    }
                    className={cn(
                      "h-10 min-w-12 rounded-full border px-3 text-[13px] font-semibold transition-[transform,background-color,border-color,color] duration-150 active:scale-95",
                      on
                        ? "border-transparent bg-primary text-primary-ink"
                        : "border-line-strong bg-panel text-soft hover:text-ink",
                    )}
                  >
                    {name}
                  </button>
                );
              })}
            </fieldset>
          </Reveal>
        </fieldset>
      </Reveal>
      <Reveal show={form.repeat !== ""}>
        <Field label="Stop repeating after" hint="Optional. The last day a repeat can fall on.">
          {(p) => (
            <Input
              {...p}
              type="date"
              value={form.until}
              min={form.date}
              onChange={(e) => set("until", e.target.value)}
            />
          )}
        </Field>
      </Reveal>
      <Field
        label="Notes"
        hint={form.notes.length > 1800 ? `${form.notes.length.toLocaleString("en-IN")} / 2,000` : "Optional"}
      >
        {(p) => (
          <Textarea
            {...p}
            rows={3}
            maxLength={2000}
            value={form.notes}
            placeholder="Details, a phone number, a link…"
            onChange={(e) => set("notes", e.target.value)}
          />
        )}
      </Field>
      <DialogFooter>
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" loading={save.isPending}>
          Save reminder
        </Button>
      </DialogFooter>
    </form>
  );
}
