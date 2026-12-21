// Recovery → Lenders: the banks and companies the company recovers for. Managers keep the list.
import { useQuery } from "@tanstack/react-query";
import { Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { type Ask, AskDialog } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { Badge, EmptyState, Panel, Skeleton } from "@/components/ui/display";
import { api, call, errorMessage } from "@/lib/api";
import { useNames } from "@/lib/setup";
import { caseOptionsQuery } from "./queries";

const nameField = (value = "") => ({ key: "name", label: "Name", required: true, value });

export function LendersPage() {
  const names = useNames("case");
  const { data, error } = useQuery(caseOptionsQuery);
  const [ask, setAsk] = useState<Ask | null>(null);
  const add = () =>
    setAsk({
      title: "Add lender",
      fields: [nameField()],
      submit: "Add",
      invalidate: ["cases"],
      send: (v) => call(api.cases.lenders.$post({ json: { name: v.name! } })),
    });
  const edit = (l: { id: number; name: string; closed: boolean }) =>
    setAsk({
      title: `Edit ${l.name}`,
      fields: [
        nameField(l.name),
        {
          key: "closed",
          label: `New ${names.many}`,
          type: "select",
          value: l.closed ? "yes" : "no",
          options: [
            { value: "no", label: "Can be added" },
            { value: "yes", label: `Closed to new ${names.many}` },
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
    });
  return (
    <>
      <PageHeader
        title="Lenders"
        subtitle="The banks and companies you recover for."
        actions={
          <Button onClick={add}>
            <Plus /> Add lender
          </Button>
        }
      />
      <Panel className="overflow-hidden">
        {error && <p className="px-4 py-6 text-center text-danger">{errorMessage(error)}</p>}
        {!data && !error && <Skeleton className="m-4 h-24" />}
        {data?.lenders.length === 0 && (
          <EmptyState title="No lenders yet">Every {names.one} belongs to one.</EmptyState>
        )}
        <ul>
          {data?.lenders.map((l) => (
            <li key={l.id} className="flex min-h-12 items-center gap-2 px-4 py-2 hover:bg-panel-tint">
              <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">{l.name}</span>
              {l.closed && <Badge>Closed</Badge>}
              <Button variant="ghost" size="icon-sm" aria-label={`Edit ${l.name}`} onClick={() => edit(l)}>
                <Pencil />
              </Button>
            </li>
          ))}
        </ul>
      </Panel>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}
