import { INVOICE_STATES } from "@crm/shared/enums";
import { COMPANY_BUILT_INS, firstStage, movesFrom } from "@crm/shared/records";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FormGrid, Input, Select } from "@/components/ui/field";
import {
  type FormValues,
  focusFirstProblem,
  formProblems,
  RecordSections,
  readField,
} from "@/features/customize/record-fields";
import { ApiError, api, call, errorMessage } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import { useMover, useNames, useSetup } from "@/lib/setup";
import { type Company, directoryQuery } from "./queries";

/** Options for a select: the list, plus a stored value that is no longer listed (SPEC 1.3). */
function withCurrent(list: readonly string[], current: string | null | undefined) {
  return current && !list.includes(current) ? [...list, current] : [...list];
}

type BuiltInKey =
  | "industry"
  | "phone"
  | "alternatePhone"
  | "email"
  | "website"
  | "gbpLink"
  | "notes"
  | "billingAddress"
  | "address"
  | "city"
  | "state"
  | "pincode"
  | "country"
  | "gstin"
  | "pan"
  | "cin";
type Form = FormValues &
  Record<BuiltInKey, string> & { name: string; status: string; accountOwnerId: number | null };

function fromCompany(c: Company | null, meId: number, first: string): Form {
  const texts = Object.fromEntries(
    COMPANY_BUILT_INS.map((b) => [b.key, c?.[b.key as BuiltInKey] ?? ""]),
  ) as Record<BuiltInKey, string>;
  return {
    ...texts,
    country: texts.country || "India",
    name: c?.name ?? "",
    status: c?.status || first,
    accountOwnerId: c ? c.accountOwnerId : meId,
    custom: { ...c?.custom },
  };
}

/** Add a company (company = null) or edit one, with the fields the company set up. */
export function CompanyFormDialog({
  company,
  open,
  onOpenChange,
}: {
  company: Company | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const me = useMe();
  const navigate = useNavigate();
  const config = useSetup("company");
  const names = useNames("company");
  const mover = useMover("company");
  const start = () => fromCompany(company, me.id, firstStage(config));
  const [form, setForm] = useState<Form>(start);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const directory = useQuery({ ...directoryQuery, enabled: open });
  useEffect(() => {
    if (open) {
      setForm(start());
      setErrors({});
    }
  }, [open]);
  const upd = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));

  // Kept open until it is saved, so what the server refuses can be put right.
  const save = useOptimistic({
    mutationFn: async (f: Form): Promise<{ id: number; message: string }> => {
      if (!company) return call(api.companies.$post({ json: f }));
      const r = await call(api.companies[":id"].$patch({ param: { id: String(company.id) }, json: f }));
      return { id: company.id, message: r.message };
    },
    invalidate: [["company"], ["companies"], ["lead"]],
    success: (r) => r.message,
    silent: true,
    onSuccess: (r) => {
      onOpenChange(false);
      if (!company) navigate({ to: "/contacts/companies/$id", params: { id: String(r.id) } });
    },
  });

  const submit = () => {
    const found = formProblems("company", config, form, !company);
    // Something left empty before it became required may stay empty.
    if (company) {
      const before = formProblems("company", config, fromCompany(company, me.id, ""), false);
      for (const key of Object.keys(found)) if (before[key] && !readField(form, key)) delete found[key];
    }
    if (!form.name.trim()) found.name = "Enter a name.";
    setErrors(found);
    if (Object.keys(found).length) return focusFirstProblem();
    save.mutate(form, {
      onError: (err) => {
        setErrors((err instanceof ApiError && err.fields) || { form: errorMessage(err) });
        focusFirstProblem();
      },
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={company ? `Edit ${names.one}` : `Add ${names.one}`}
        description={company?.name}
        size="lg"
      >
        <form
          className="grid gap-6"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <FormGrid cols={2} className="items-start">
            <Field label={`${names.One} name`} required error={errors.name} className="sm:col-span-2">
              {(p) => (
                <Input
                  {...p}
                  value={form.name}
                  onChange={(e) => upd({ name: e.target.value })}
                  autoFocus={!company}
                />
              )}
            </Field>
            <Field label="Status" error={errors.status}>
              {(p) => (
                <Select
                  {...p}
                  value={form.status}
                  onChange={(e) => upd({ status: e.target.value })}
                  options={(company?.status ? movesFrom(config, company.status, mover) : config.stages).map(
                    (s) => ({ value: s.key, label: s.label }),
                  )}
                />
              )}
            </Field>
            <Field label="Account owner">
              {(p) => (
                <Select
                  {...p}
                  value={form.accountOwnerId ? String(form.accountOwnerId) : ""}
                  onChange={(e) => upd({ accountOwnerId: e.target.value ? Number(e.target.value) : null })}
                  placeholder="Unassigned"
                  options={(directory.data?.users ?? []).map((u) => ({
                    value: String(u.id),
                    label: u.id === me.id ? `${u.name} (you)` : u.name,
                  }))}
                />
              )}
            </Field>
          </FormGrid>
          <RecordSections
            type="company"
            config={config}
            values={form}
            onChange={setForm}
            errors={errors}
            adding={!company}
            cols={2}
            render={{
              state: ({ field, error, value, onChange }) => (
                <Field label={field.label} required={field.required} error={error}>
                  {(p) => (
                    <Select
                      {...p}
                      value={String(value ?? "")}
                      onChange={(e) => onChange(e.target.value)}
                      placeholder="Select a state"
                      options={withCurrent(INVOICE_STATES, String(value ?? ""))}
                    />
                  )}
                </Field>
              ),
            }}
          />
          {errors.form && (
            <p role="alert" className="text-[13px] font-semibold text-danger">
              {errors.form}
            </p>
          )}
          <DialogFooter>
            <Button variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending}>
              {company ? "Save changes" : `Add ${names.one}`}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
