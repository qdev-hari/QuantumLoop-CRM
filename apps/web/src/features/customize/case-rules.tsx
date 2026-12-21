// The rules for visiting borrowers. Saved on their own, not with the setup draft.
import type { VisitRules } from "@crm/shared/records";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader, Skeleton } from "@/components/ui/display";
import { Checkbox, Field, FormGrid, Input } from "@/components/ui/field";
import { caseOptionsQuery } from "@/features/cases/queries";
import { api, call } from "@/lib/api";
import { useOptimistic } from "@/lib/query";

export function CaseRules() {
  const { data } = useQuery(caseOptionsQuery);
  if (!data) return <Skeleton className="h-64" />;
  return <Rules key={JSON.stringify(data.rules)} saved={data.rules} />;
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
