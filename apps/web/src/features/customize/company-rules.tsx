// Two company settings that save on their own: strict task rules, and letting the platform's support look in.
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader, Skeleton } from "@/components/ui/display";
import { Checkbox, Field, Select } from "@/components/ui/field";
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
