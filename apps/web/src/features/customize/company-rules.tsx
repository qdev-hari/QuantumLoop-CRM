// Company settings that save on their own: strict task rules, departments and designations, and letting
// the platform's support look in.
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader, Skeleton } from "@/components/ui/display";
import { Checkbox, Field, Select, Textarea } from "@/components/ui/field";
import { staffListsQuery } from "@/features/users/person-dialog";
import { api, call } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import { formatDateTime } from "@/lib/utils";

export function TaskRules() {
  const me = useMe();
  const on = me.modules.includes("tasks");
  const { data } = useQuery({
    queryKey: ["customize", "tasks"],
    queryFn: () => call(api.customize.tasks.$get()),
    enabled: on,
  });
  const save = useOptimistic({
    mutationFn: (strict: boolean) => call(api.customize.tasks.$put({ json: { strict } })),
    apply: (strict) => [[["customize", "tasks"], () => ({ strict })]],
    invalidate: [["customize", "tasks"], ["tasks"], ["task"]],
    success: (r) => r.message,
  });
  if (!on) return null;
  return (
    <Panel>
      <PanelHeader
        title="Task rules"
        description="With this on, only managers and the person who created a task can give it to someone else, move it, cancel it or reopen it, and they must say why. Tasks linked to a case always work this way."
      />
      <div className="p-4">
        {data ? (
          <Checkbox
            label="Use strict rules for every task"
            checked={data.strict}
            disabled={save.isPending}
            onChange={(e) => save.mutate(e.target.checked)}
          />
        ) : (
          <Skeleton className="h-8" />
        )}
      </div>
    </Panel>
  );
}

/** Offered when adding people. One per line; a name taken off stays on the people who have it. */
export function StaffLists() {
  const { data } = useQuery(staffListsQuery);
  if (!data) return <Skeleton className="h-48" />;
  return <StaffListsForm key={JSON.stringify(data)} saved={data} />;
}

function StaffListsForm({ saved }: { saved: { departments: string[]; designations: string[] } }) {
  const [departments, setDepartments] = useState(saved.departments.join("\n"));
  const [designations, setDesignations] = useState(saved.designations.join("\n"));
  const lines = (t: string) =>
    t
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
  const save = useOptimistic({
    mutationFn: () =>
      call(
        api.users.lists.$put({
          json: { departments: lines(departments), designations: lines(designations) },
        }),
      ),
    invalidate: [["staff-lists"]],
    success: (r) => r.message,
  });
  const dirty =
    departments !== saved.departments.join("\n") || designations !== saved.designations.join("\n");
  return (
    <Panel>
      <PanelHeader
        title="Departments and designations"
        description="Offered when adding people. One per line. Taking a name off leaves it on the people who have it."
      />
      <form
        className="grid gap-4 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(undefined);
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Departments">
            {(p) => (
              <Textarea
                {...p}
                rows={6}
                value={departments}
                placeholder={"Recovery\nAccounts\nHR"}
                onChange={(e) => setDepartments(e.target.value)}
              />
            )}
          </Field>
          <Field label="Designations">
            {(p) => (
              <Textarea
                {...p}
                rows={6}
                value={designations}
                placeholder={"Field Executive\nSupervisor\nBranch Manager"}
                onChange={(e) => setDesignations(e.target.value)}
              />
            )}
          </Field>
        </div>
        <div className="flex justify-end">
          <Button type="submit" loading={save.isPending} disabled={!dirty}>
            Save lists
          </Button>
        </div>
      </form>
    </Panel>
  );
}

const HOURS = [
  { value: "1", label: "1 hour" },
  { value: "4", label: "4 hours" },
  { value: "24", label: "1 day" },
  { value: "72", label: "3 days" },
];

export function SupportAccess() {
  const key = ["customize", "support"];
  const [hours, setHours] = useState("4");
  const { data } = useQuery({ queryKey: key, queryFn: () => call(api.customize.support.$get()) });
  const allow = useOptimistic({
    mutationFn: () => call(api.customize.support.$post({ json: { hours: Number(hours) } })),
    invalidate: [key],
    success: (r) => r.message,
  });
  const end = useOptimistic({
    mutationFn: () => call(api.customize.support.$delete()),
    invalidate: [key],
    success: (r) => r.message,
  });
  return (
    <Panel>
      <PanelHeader
        title="Support access"
        description="Let our support team look at your CRM for a while. They see the records you see, but not chats or reminders, and can't change or download anything."
      />
      {!data ? (
        <Skeleton className="m-4 h-16" />
      ) : (
        <div className="grid gap-3 p-4">
          {data.grant ? (
            <div className="flex flex-wrap items-center gap-3">
              <p className="min-w-0 flex-1 text-[14px]">
                <b>On until {formatDateTime(data.grant.until)}</b>, allowed by {data.grant.byName}.
              </p>
              <Button variant="danger" loading={end.isPending} onClick={() => end.mutate(undefined)}>
                End now
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-end gap-3">
              <Field label="For how long" className="w-40">
                {(p) => (
                  <Select {...p} value={hours} onChange={(e) => setHours(e.target.value)} options={HOURS} />
                )}
              </Field>
              <Button variant="secondary" loading={allow.isPending} onClick={() => allow.mutate(undefined)}>
                Let support in
              </Button>
            </div>
          )}
          {data.visits.length > 0 && (
            <ul className="grid gap-1 text-[13px] text-soft">
              {data.visits.map((v) => (
                <li key={v.id} className="break-words">
                  {formatDateTime(v.at)} · {v.who}: {v.why}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Panel>
  );
}
