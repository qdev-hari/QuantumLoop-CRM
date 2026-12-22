import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { ApiError, api, call, errorMessage } from "@/lib/api";
import { useOptimistic } from "@/lib/query";

/** Change the signed-in person's password: on their profile, and once after a temporary one. */
export function PasswordForm({
  currentLabel = "Current password",
  submitLabel = "Change password",
  onDone,
}: {
  currentLabel?: string;
  submitLabel?: string;
  onDone?: () => void;
}) {
  const [form, setForm] = useState({ current: "", next: "", again: "" });
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const save = useOptimistic({
    mutationFn: () =>
      call(api.profiles.me.password.$put({ json: { current: form.current, next: form.next } })),
    invalidate: [["me"], ["my-sessions"]],
    success: (r) => r.message,
    onSuccess: () => {
      setForm({ current: "", next: "", again: "" });
      onDone?.();
    },
    silent: true,
  });
  const fields = save.error instanceof ApiError ? save.error.fields : undefined;
  const different = form.again !== "" && form.again !== form.next;
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (form.next === form.again) save.mutate();
      }}
    >
      <Field label={currentLabel} error={fields?.current} required>
        {(p) => (
          <Input
            {...p}
            type="password"
            autoComplete="current-password"
            value={form.current}
            onChange={(e) => set({ current: e.target.value })}
            required
          />
        )}
      </Field>
      <Field
        label="New password"
        hint="At least 8 characters. Mix letters and numbers: 12345678 or password is refused."
        error={fields?.next}
        required
      >
        {(p) => (
          <Input
            {...p}
            type="password"
            autoComplete="new-password"
            minLength={8}
            value={form.next}
            onChange={(e) => set({ next: e.target.value })}
            required
          />
        )}
      </Field>
      <Field label="New password again" error={different ? "The passwords are different." : null} required>
        {(p) => (
          <Input
            {...p}
            type="password"
            autoComplete="new-password"
            value={form.again}
            onChange={(e) => set({ again: e.target.value })}
            required
          />
        )}
      </Field>
      {save.isError && !fields && (
        <p className="text-[13px] font-semibold text-danger" role="alert">
          {errorMessage(save.error)}
        </p>
      )}
      <Button type="submit" className="justify-self-start" loading={save.isPending}>
        {submitLabel}
      </Button>
    </form>
  );
}
