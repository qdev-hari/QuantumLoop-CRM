// Lenders, and the rules for visiting borrowers. Saved on their own, not with the setup draft.
import type { VisitRules } from "@crm/shared/records";
import { useQuery } from "@tanstack/react-query";
import { Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { type Ask, AskDialog } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { Badge, Panel, PanelHeader, Skeleton } from "@/components/ui/display";
import { Checkbox, Field, FormGrid, Input } from "@/components/ui/field";
import { caseOptionsQuery } from "@/features/cases/queries";
import { api, call } from "@/lib/api";
import { useOptimistic } from "@/lib/query";

export function CaseRules() {
  const { data } = useQuery(caseOptionsQuery);
  if (!data) return <Skeleton className="h-64" />;
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[repeat(2,minmax(0,1fr))]">
      <Lenders lenders={data.lenders} />
      <Rules key={JSON.stringify(data.rules)} saved={data.rules} />
    </div>
  );
}

function Lenders({ lenders }: { lenders: Array<{ id: number; name: string; closed: boolean }> }) {
  const [ask, setAsk] = useState<Ask | null>(null);
  const name = (value = "") => ({ key: "name", label: "Name", required: true, value });
  return (
    <Panel className="overflow-hidden">
      <PanelHeader
        title="Lenders"
        description="The banks and companies you recover for."
        actions={
          <Button
            size="sm"
            onClick={() =>
              setAsk({
                title: "Add lender",
                fields: [name()],
                submit: "Add",
                invalidate: ["cases"],
                send: (v) => call(api.cases.lenders.$post({ json: { name: v.name! } })),
              })
            }
          >
            <Plus /> Add lender
          </Button>
        }
      />
      <ul className="divide-y divide-line">
        {lenders.map((l) => (
          <li key={l.id} className="flex min-h-12 items-center gap-2 px-4 py-2">
            <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">{l.name}</span>
            {l.closed && <Badge>Closed</Badge>}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Edit ${l.name}`}
              onClick={() =>
                setAsk({
                  title: `Edit ${l.name}`,
                  fields: [
                    name(l.name),
                    {
                      key: "closed",
                      label: "New cases",
                      type: "select",
                      value: l.closed ? "yes" : "no",
                      options: [
                        { value: "no", label: "Can be added" },
                        { value: "yes", label: "Closed to new cases" },
                      ],
                    },
                  ],
                  submit: "Save",
                  invalidate: ["cases"],
                  send: (v) =>
                    call(
                      api.cases.lenders[":id"].$patch({
                        param: { id: String(l.id) },
                        json: { name: v.name!, closed: v.closed === "yes" },
                      }),
                    ),
                })
              }
            >
              <Pencil />
            </Button>
          </li>
        ))}
        {!lenders.length && <li className="px-4 py-3 text-[13.5px] text-faint">No lenders yet.</li>}
      </ul>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </Panel>
  );
}

function Rules({ saved }: { saved: VisitRules }) {
  const [r, setR] = useState({
    windowFrom: saved.windowFrom,
    windowTo: saved.windowTo,
    mismatchMetres: String(saved.mismatchMetres),
    noticeDays: String(saved.noticeDays),
    remindAt: saved.remindAt,
    remindDaysBefore: String(saved.remindDaysBefore),
  });
  const [photo, setPhoto] = useState(saved.photo);
  const save = useOptimistic({
    mutationFn: () =>
      call(
        api.cases.rules.$put({
          json: {
            ...r,
            mismatchMetres: Number(r.mismatchMetres),
            noticeDays: Number(r.noticeDays),
            remindDaysBefore: Number(r.remindDaysBefore),
            photo,
          },
        }),
      ),
    invalidate: [["cases"]],
    success: (x) => x.message,
  });
  const input = (key: keyof typeof r, label: string, hint: string, type = "text") => (
    <Field label={label} hint={hint}>
      {(p) => (
        <Input
          {...p}
          type={type}
          inputMode={type === "text" ? "numeric" : undefined}
          value={r[key]}
          onChange={(e) => setR({ ...r, [key]: e.target.value })}
        />
      )}
    </Field>
  );
  return (
    <Panel>
      <PanelHeader
        title="Visit rules and reminders"
        description="The visit rules ask for a reason; only the notice rule blocks."
      />
      <form
        className="grid gap-4 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(undefined);
        }}
      >
        <FormGrid className="items-start">
          {input("windowFrom", "Contact borrowers from", "India time.", "time")}
          {input("windowTo", "Until", "A visit outside these hours needs a reason.", "time")}
          {input("mismatchMetres", "Away from the address after (metres)", "Compared with the saved place.")}
          {input("noticeDays", "Days' notice before the first visit", "0 turns this off.")}
          {input("remindAt", "Send reminders at", "For follow-ups and visits due that day.", "time")}
          {input(
            "remindDaysBefore",
            "Also remind this many days before",
            "For follow-ups. 0: only on the day; up to 7.",
          )}
        </FormGrid>
        <Checkbox
          label="Ask for a photo at every visit"
          checked={photo}
          onChange={(e) => setPhoto(e.target.checked)}
        />
        <div className="flex justify-end">
          <Button type="submit" loading={save.isPending}>
            Save rules
          </Button>
        </div>
      </form>
    </Panel>
  );
}
