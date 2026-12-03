import { useQuery } from "@tanstack/react-query";
import { CalendarClock, Plus } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge, EmptyState, Panel, PanelHeader } from "@/components/ui/display";
import { useMe } from "@/lib/auth";
import { renewalsQuery } from "./queries";
import { RenewalFormDialog } from "./renewal-form";
import { RenewalRow } from "./renewals-page";

/** Everything a client renews with us. Shown only to people whose roles include Renewals. */
export function CompanyRenewals({ companyId }: { companyId: number }) {
  const me = useMe();
  const allowed = me.modules.includes("renewals");
  const { data } = useQuery({ ...renewalsQuery({ companyId }), enabled: allowed });
  const [adding, setAdding] = useState(false);
  if (!allowed) return null;
  const items = data?.items ?? [];
  return (
    <Panel>
      <PanelHeader
        title="Renewals"
        actions={
          <>
            <Badge>{items.length}</Badge>
            <Button variant="secondary" size="sm" onClick={() => setAdding(true)}>
              <Plus /> Add
            </Button>
          </>
        }
      />
      {items.length === 0 ? (
        <EmptyState icon={<CalendarClock />} title="Nothing renews for this company yet" className="py-8" />
      ) : (
        <ul className="divide-y divide-line">
          {items.map((r) => (
            <li key={r.id}>
              <RenewalRow renewal={r} today={data!.today} hideClient />
            </li>
          ))}
        </ul>
      )}
      {adding && <RenewalFormDialog companyId={companyId} onClose={() => setAdding(false)} />}
    </Panel>
  );
}
