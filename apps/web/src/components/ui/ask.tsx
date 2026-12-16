// A small form in a dialog, described as a list of fields: for actions that need a reason, a day or a
// person. Shows the server's message next to the field it is about, and keeps what was typed.
import { useState } from "react";
import { toast } from "sonner";
import { ApiError, errorMessage } from "@/lib/api";
import { queryClient } from "@/lib/query";
import { Button } from "./button";
import { Dialog, DialogContent, DialogFooter } from "./dialog";
import { Field, FormGrid, Input, Select, Textarea } from "./field";

export type AskField = {
  key: string;
  label: string;
  type?: "text" | "long" | "date" | "time" | "money" | "select";
  options?: ReadonlyArray<string | { value: string; label: string }>;
  /** Text of the empty choice; leave out to allow none. */
  empty?: string;
  required?: boolean;
  hint?: React.ReactNode;
  value?: string;
  min?: string;
  max?: string;
  /** Show only when this is true of the other answers. */
  when?: (v: Record<string, string>) => boolean;
};
export type Ask = {
  title: string;
  description?: string;
  note?: React.ReactNode;
  fields: AskField[];
  submit: string;
  danger?: boolean;
  /** Names the server uses for fields, where they differ. */
  errorKeys?: Record<string, string>;
  send: (v: Record<string, string>) => Promise<{ message?: string }>;
  invalidate?: string[];
  onDone?: () => void;
};

export function AskDialog({ ask, onClose }: { ask: Ask | null; onClose: () => void }) {
  return (
    <Dialog open={!!ask} onOpenChange={(o) => !o && onClose()}>
      {ask && (
        <DialogContent
          title={ask.title}
          description={ask.description}
          size={ask.fields.length > 3 ? "md" : "sm"}
        >
          <AskForm key={ask.title} ask={ask} onClose={onClose} />
        </DialogContent>
      )}
    </Dialog>
  );
}

function AskForm({ ask, onClose }: { ask: Ask; onClose: () => void }) {
  const [v, setV] = useState<Record<string, string>>(() =>
    Object.fromEntries(ask.fields.map((f) => [f.key, f.value ?? ""])),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const shown = ask.fields.filter((f) => !f.when || f.when(v));

  const submit = async () => {
    const missing = Object.fromEntries(
      shown.filter((f) => f.required && !v[f.key]?.trim()).map((f) => [f.key, "Fill this in."]),
    );
    setErrors(missing);
    if (Object.keys(missing).length) return;
    setBusy(true);
    try {
      const r = await ask.send(v);
      if (r.message) toast.success(r.message);
      for (const key of ask.invalidate ?? []) queryClient.invalidateQueries({ queryKey: [key] });
      ask.onDone?.();
      onClose();
    } catch (err) {
      const found: Record<string, string> = {};
      for (const [k, text] of Object.entries((err instanceof ApiError && err.fields) || {}))
        found[ask.errorKeys?.[k] ?? k] = text;
      if (!shown.some((f) => found[f.key])) found.form = errorMessage(err);
      setErrors(found);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="grid gap-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {ask.note}
      {shown.length > 0 && (
        <FormGrid cols={ask.fields.length > 3 ? 2 : 1} className="items-start">
          {shown.map((f, i) => (
            <Field
              key={f.key}
              label={f.label}
              hint={f.hint}
              required={f.required}
              error={errors[f.key]}
              className={f.type === "long" ? "sm:col-span-full" : undefined}
            >
              {(p) => {
                const common = {
                  ...p,
                  value: v[f.key] ?? "",
                  autoFocus: i === 0 && f.type !== "date" && f.type !== "time",
                  onChange: (
                    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>,
                  ) => setV({ ...v, [f.key]: e.target.value }),
                };
                if (f.type === "select")
                  return <Select {...common} placeholder={f.empty} options={f.options ?? []} />;
                if (f.type === "long") return <Textarea {...common} rows={3} maxLength={4000} />;
                return (
                  <Input
                    {...common}
                    type={f.type === "date" || f.type === "time" ? f.type : "text"}
                    inputMode={f.type === "money" ? "decimal" : undefined}
                    min={f.min}
                    max={f.max}
                    maxLength={500}
                  />
                );
              }}
            </Field>
          ))}
        </FormGrid>
      )}
      {errors.form && (
        <p
          role="alert"
          className="rounded-control bg-danger-soft px-3 py-2 text-[13px] font-semibold text-danger"
        >
          {errors.form}
        </p>
      )}
      <DialogFooter>
        <Button variant="secondary" size="lg" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" size="lg" variant={ask.danger ? "danger" : "primary"} loading={busy}>
          {ask.submit}
        </Button>
      </DialogFooter>
    </form>
  );
}
