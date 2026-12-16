// Adding and editing a case. The borrower's details and the case's are one form here; the server keeps
// the borrower once, however many cases they have.
import { BORROWER_FIELDS, type RecordConfig } from "@crm/shared/records";
import { todayIst } from "@crm/shared/time";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { Button } from "@/components/ui/button";
import { EmptyState, Panel, Skeleton } from "@/components/ui/display";
import { Field, FormGrid, Input, Select } from "@/components/ui/field";
import { focusFirstProblem, formProblems, RecordSections } from "@/features/customize/record-fields";
import { ApiError, api, call, errorMessage } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import { useNames, useSetup } from "@/lib/setup";
import { type CaseDetail, caseOptionsQuery, caseQuery } from "./queries";

type Form = Record<string, unknown> & { custom: Record<string, unknown> };

function startValues(config: RecordConfig, from?: CaseDetail, borrowerOnly = false): Form {
  const out: Form = { custom: {} };
  const values = from?.values as (Record<string, unknown> & { custom: Record<string, unknown> }) | undefined;
  for (const f of config.fields) {
    if (f.builtIn) {
      const keep = !borrowerOnly || (BORROWER_FIELDS as readonly string[]).includes(f.key);
      out[f.key] = (keep && values?.[f.key]) ?? "";
      if (out[f.key] === false) out[f.key] = "";
    } else if (!borrowerOnly && values) out.custom[f.key] = values.custom[f.key];
  }
  return out;
}

/** `edit`: the case to change. `like`: another case of the same borrower, for a new one. */
export function CaseForm({
  edit,
  like,
  onDone,
  onCancel,
}: {
  edit?: CaseDetail;
  like?: CaseDetail;
  onDone: (id: number) => void;
  onCancel: () => void;
}) {
  const config = useSetup("case");
  const names = useNames("case");
  const me = useMe();
  const { data: options } = useQuery(caseOptionsQuery);
  const from = edit ?? like;
  const [values, setValues] = useState<Form>(() => startValues(config, from, !edit));
  const [top, setTop] = useState({
    lenderId: edit ? String(edit.case.lenderId) : "",
    borrowerName: from?.case.borrowerName ?? "",
    branchId: edit ? String(edit.case.branchId ?? "") : null,
    assigneeId: "",
    noticeOn: edit?.case.noticeOn ?? "",
  });
  const [errors, setErrors] = useState<Record<string, string>>({});

  const save = useOptimistic({
    mutationFn: async () => {
      const json = {
        ...values,
        lenderId: Number(top.lenderId),
        borrowerName: top.borrowerName,
        noticeOn: top.noticeOn || null,
        // Left out when untouched: the server then uses the adder's own branch.
        ...(top.branchId === null ? {} : { branchId: Number(top.branchId) || null }),
      };
      if (edit) {
        const r = await call(api.cases[":id"].$patch({ param: { id: String(edit.case.id) }, json }));
        return { id: edit.case.id, message: r.message };
      }
      return call(
        api.cases.$post({
          json: {
            ...json,
            borrowerId: like?.case.borrowerId ?? null,
            assigneeId: Number(top.assigneeId) || null,
          },
        }),
      );
    },
    invalidate: [["cases"]],
    silent: true,
    success: (r) => r.message,
    onSuccess: (r) => onDone(r.id),
  });
  const serverFields = save.error instanceof ApiError ? (save.error.fields ?? {}) : {};
  const shown = { ...serverFields, ...errors };

  if (!options) return <Skeleton className="h-96" />;
  const lenders = options.lenders.filter((l) => !l.closed || l.id === edit?.case.lenderId);
  if (!lenders.length)
    return (
      <EmptyState
        title="Add a lender first"
        action={
          me.role === "manager" && (
            <Button asChild>
              <Link to="/customize" search={{ tab: "visits", record: "case" }}>
                Add lenders
              </Link>
            </Button>
          )
        }
      >
        Every {names.one} belongs to a bank or company.
      </EmptyState>
    );
  const pick = (
    key: "lenderId" | "branchId" | "assigneeId",
    label: string,
    list: Array<{ id: number; name: string }>,
    empty: string,
    required = false,
  ) => (
    <Field label={label} required={required} error={shown[key]}>
      {(p) => (
        <Select
          {...p}
          value={top[key] ?? ""}
          onChange={(e) => setTop({ ...top, [key]: e.target.value })}
          placeholder={empty}
          options={list.map((x) => ({ value: String(x.id), label: x.name }))}
        />
      )}
    </Field>
  );

  return (
    <form
      noValidate
      className="grid gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        const found = formProblems("case", config, values, !edit);
        if (!top.lenderId) found.lenderId = "Choose a lender.";
        if (!top.borrowerName.trim()) found.borrowerName = "Enter the borrower's name.";
        setErrors(found);
        if (Object.keys(found).length) focusFirstProblem();
        else save.mutate(undefined, { onError: focusFirstProblem });
      }}
    >
      <FormGrid cols={3} className="items-start">
        {pick("lenderId", "Lender", lenders, "Choose a lender", true)}
        <Field
          label="Borrower"
          required
          error={shown.borrowerName}
          hint={like ? "Same borrower: changes here apply to all their cases." : undefined}
        >
          {(p) => (
            <Input
              {...p}
              value={top.borrowerName}
              maxLength={200}
              disabled={!!like}
              onChange={(e) => setTop({ ...top, borrowerName: e.target.value })}
            />
          )}
        </Field>
        {options.branches.length > 0 &&
          pick(
            "branchId",
            "Branch",
            options.branches,
            edit || me.role === "manager" ? "No branch" : "Your branch",
          )}
        {!edit && pick("assigneeId", "Assign to", options.people, "Nobody yet")}
        <Field
          label="Borrower told about us on"
          error={shown.noticeOn}
          hint="The day the notice reached them."
        >
          {(p) => (
            <Input
              {...p}
              type="date"
              max={todayIst()}
              value={top.noticeOn}
              onChange={(e) => setTop({ ...top, noticeOn: e.target.value })}
            />
          )}
        </Field>
      </FormGrid>
      <RecordSections
        type="case"
        config={config}
        values={values}
        onChange={setValues}
        errors={shown}
        adding={!edit}
      />
      {save.error && (
        <p
          role="alert"
          className="rounded-control bg-danger-soft px-3 py-2 text-[13px] font-semibold text-danger"
        >
          {errorMessage(save.error)}
        </p>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" size="lg" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="lg" loading={save.isPending}>
          {edit ? "Save" : `Add ${names.one}`}
        </Button>
      </div>
    </form>
  );
}

export function AddCasePage() {
  const { from } = useSearch({ from: "/_app/cases/add" });
  const navigate = useNavigate();
  const names = useNames("case");
  const { data: like, error } = useQuery({ ...caseQuery(from ?? 0), enabled: !!from });
  return (
    <>
      <PageHeader
        title={`Add ${names.one}`}
        back={
          <Link to="/cases" className="inline-flex items-center gap-1 text-[13px] text-link hover:underline">
            <ChevronLeft className="size-4" /> {names.Many}
          </Link>
        }
      />
      <Panel className="p-4 sm:p-5">
        {error ? (
          <p className="text-danger">{errorMessage(error)}</p>
        ) : from && !like ? (
          <Skeleton className="h-96" />
        ) : (
          <CaseForm
            like={like}
            onDone={(id) => navigate({ to: "/cases/$id", params: { id: String(id) } })}
            onCancel={() => navigate({ to: "/cases" })}
          />
        )}
      </Panel>
    </>
  );
}
