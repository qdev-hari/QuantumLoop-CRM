// Billing across every company: who is due, and the payments written down.
import { useQuery } from "@tanstack/react-query";
import { Building2, IndianRupee } from "lucide-react";
import { PageHeader } from "@/components/layout/shell-frame";
import { AnimatedList, ListItem } from "@/components/motion";
import { Badge, EmptyState, Panel, PanelHeader } from "@/components/ui/display";
import { errorMessage } from "@/lib/api";
import { cn } from "@/lib/utils";
import { BILLING, billingLine, day, overviewQuery, paymentsQuery, rupees, tenantsQuery } from "./api";
import { CompanyPicture, LoadingRows, Stat } from "./bits";

const TH = "px-4 py-2.5 text-left text-[12px] font-bold uppercase tracking-wide text-faint";

export function BillingPage() {
  const overview = useQuery(overviewQuery);
  const tenants = useQuery(tenantsQuery);
  const paid = useQuery(paymentsQuery);
  const error = overview.error ?? tenants.error ?? paid.error;
  if (error) return <p className="py-10 text-center text-danger">{errorMessage(error)}</p>;
  if (!overview.data || !tenants.data || !paid.data)
    return (
      <Panel className="overflow-hidden">
        <LoadingRows />
      </Panel>
    );
  const b = overview.data.billing;
  const order = ["overdue", "unpaid", "due_soon", "trial", "paid", "free", "none"];
  const billed = tenants.data.tenants
    .filter((t) => t.billing.state !== "none")
    .sort((x, y) => order.indexOf(x.billing.state) - order.indexOf(y.billing.state));
  return (
    <>
      <PageHeader
        title="Billing"
        subtitle="Payments are written down by hand on each company's page. Managers are reminded inside their CRM a week before their time ends."
      />
      <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3 lg:grid-cols-[repeat(4,minmax(0,1fr))]">
        <Stat label="Each month" value={rupees(b.monthlyIncome)} note="From active paying companies" />
        <Stat label="Received this month" value={rupees(b.receivedThisMonth)} />
        <Stat label="Overdue" value={b.overdue.length} tone={b.overdue.length ? "danger" : undefined} />
        <Stat label="On trial" value={b.trials} />
      </div>

      <Panel className="mt-4 overflow-hidden">
        <PanelHeader title="Companies" description="Overdue and due first." />
        {billed.length ? (
          <AnimatedList className="divide-y divide-line">
            {billed.map((t) => (
              <ListItem key={t.id}>
                <a
                  href={`#company/${t.id}`}
                  className="flex min-w-0 items-center gap-3 px-4 py-2.5 text-[13.5px] transition-colors hover:bg-panel-tint"
                >
                  <CompanyPicture id={t.id} name={t.name} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-bold">{t.name}</span>
                    <span className="tabular block text-[12.5px] text-soft">
                      {billingLine(t.billing)}
                      {t.billing.autoPause && " · pauses when unpaid"}
                    </span>
                  </span>
                  <Badge tone={BILLING[t.billing.state].tone}>{BILLING[t.billing.state].label}</Badge>
                </a>
              </ListItem>
            ))}
          </AnimatedList>
        ) : (
          <EmptyState icon={<Building2 />} title="No company has a plan yet">
            Choose a plan or a price on a company's page.
          </EmptyState>
        )}
      </Panel>

      <Panel className="mt-4 overflow-hidden">
        <PanelHeader title="Payments" description="The latest 200." />
        {paid.data.payments.length ? (
          <>
            <table className="hidden w-full table-fixed text-[14px] sm:table">
              <thead className="border-b border-line bg-panel-tint">
                <tr>
                  <th className={cn(TH, "w-[14%]")}>Paid on</th>
                  <th className={TH}>Company</th>
                  <th className={cn(TH, "w-[14%] text-right")}>Amount</th>
                  <th className={cn(TH, "w-[18%]")}>Covers until</th>
                  <th className={cn(TH, "hidden lg:table-cell")}>How</th>
                  <th className={cn(TH, "hidden w-[16%] xl:table-cell")}>Recorded by</th>
                </tr>
              </thead>
              <AnimatedList as="tbody" className="divide-y divide-line">
                {paid.data.payments.map((p) => (
                  <ListItem
                    key={p.id}
                    as="tr"
                    className="group relative transition-colors hover:bg-panel-tint"
                  >
                    <td className="tabular truncate px-4 py-3 text-soft">{day(p.paidOn)}</td>
                    <td className="truncate px-4 py-3 font-bold">
                      <a href={`#company/${p.tenantId}`} className="after:absolute after:inset-0">
                        {p.tenantName}
                      </a>
                    </td>
                    <td className="tabular px-4 py-3 text-right font-semibold">{rupees(p.amount)}</td>
                    <td className="tabular truncate px-4 py-3 text-soft">{day(p.coversUntil)}</td>
                    <td className="hidden truncate px-4 py-3 text-soft lg:table-cell">
                      {[p.method, p.reference].filter(Boolean).join(" · ") || "—"}
                    </td>
                    <td className="hidden truncate px-4 py-3 text-soft xl:table-cell">{p.recordedBy}</td>
                  </ListItem>
                ))}
              </AnimatedList>
            </table>
            <ul className="divide-y divide-line sm:hidden">
              {paid.data.payments.map((p) => (
                <li key={p.id}>
                  <a href={`#company/${p.tenantId}`} className="flex gap-3 px-4 py-3 text-[13.5px]">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-bold">{p.tenantName}</span>
                      <span className="tabular block text-[12.5px] text-soft">
                        {day(p.paidOn)} · covers until {day(p.coversUntil)}
                      </span>
                    </span>
                    <span className="tabular font-semibold">{rupees(p.amount)}</span>
                  </a>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <EmptyState icon={<IndianRupee />} title="No payments yet">
            Record one on a company's page.
          </EmptyState>
        )}
      </Panel>
    </>
  );
}
