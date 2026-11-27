import type { QueryKey } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Checkbox, Field, FormGrid, Input, Textarea } from "@/components/ui/field";
import { ApiError, api, call } from "@/lib/api";
import { useOptimistic } from "@/lib/query";

const EMPTY = {
  name: "",
  designation: "",
  phone: "",
  alternatePhone: "",
  email: "",
  linkedin: "",
  notes: "",
  isPrimary: false,
};

/** Add a contact to a company (Flask _contact_fields.html). */
export function ContactDialog({
  companyId,
  companyName,
  open,
  onOpenChange,
  invalidate,
}: {
  companyId: number;
  companyName?: string | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  invalidate: QueryKey[];
}) {
  const [form, setForm] = useState(EMPTY);
  const [nameError, setNameError] = useState<string | null>(null);
  const upd = (patch: Partial<typeof EMPTY>) => setForm((f) => ({ ...f, ...patch }));

  const add = useOptimistic({
    mutationFn: (f: typeof EMPTY) =>
      call(api.companies[":id"].contacts.$post({ param: { id: String(companyId) }, json: f })),
    invalidate: [["company", companyId], ["companies"], ...invalidate],
    success: (r) => r.message,
    onSuccess: () => {
      onOpenChange(false);
      setForm(EMPTY);
    },
  });
  const serverName = add.error instanceof ApiError ? add.error.fields?.name : undefined;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={companyName ? `Add a contact at ${companyName}` : "Add a contact"} size="lg">
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (!form.name.trim()) {
              setNameError("Contact name is required.");
              return;
            }
            add.mutate(form);
          }}
        >
          <FormGrid cols={2}>
            <Field label="Name" required error={nameError ?? serverName ?? null}>
              {(p) => (
                <Input
                  {...p}
                  value={form.name}
                  onChange={(e) => {
                    upd({ name: e.target.value });
                    setNameError(null);
                  }}
                  placeholder="Full name"
                  autoFocus
                />
              )}
            </Field>
            <Field label="Designation">
              {(p) => (
                <Input
                  {...p}
                  value={form.designation}
                  onChange={(e) => upd({ designation: e.target.value })}
                  placeholder="e.g. Procurement Manager"
                />
              )}
            </Field>
            <Field label="Phone">
              {(p) => (
                <Input
                  {...p}
                  type="tel"
                  value={form.phone}
                  onChange={(e) => upd({ phone: e.target.value })}
                  placeholder="Phone number"
                />
              )}
            </Field>
            <Field label="Alternate phone">
              {(p) => (
                <Input
                  {...p}
                  type="tel"
                  value={form.alternatePhone}
                  onChange={(e) => upd({ alternatePhone: e.target.value })}
                  placeholder="Second phone number"
                />
              )}
            </Field>
            <Field label="Email">
              {(p) => (
                <Input
                  {...p}
                  type="email"
                  value={form.email}
                  onChange={(e) => upd({ email: e.target.value })}
                  placeholder="name@company.com"
                />
              )}
            </Field>
            <Field label="LinkedIn">
              {(p) => (
                <Input
                  {...p}
                  value={form.linkedin}
                  onChange={(e) => upd({ linkedin: e.target.value })}
                  placeholder="linkedin.com/in/…"
                />
              )}
            </Field>
          </FormGrid>
          <Checkbox
            label="Primary contact (replaces the current primary)"
            checked={form.isPrimary}
            onChange={(e) => upd({ isPrimary: e.target.checked })}
          />
          <Field label="Notes">
            {(p) => (
              <Textarea
                {...p}
                rows={2}
                value={form.notes}
                onChange={(e) => upd({ notes: e.target.value })}
                placeholder="Add a note"
              />
            )}
          </Field>
          <DialogFooter>
            <Button variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={add.isPending}>
              Add contact
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
