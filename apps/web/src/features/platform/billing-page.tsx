// Billing across every company: who is due, and the payments written down.
import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "@/components/layout/app-shell";
import { Badge, Panel, PanelHeader, Skeleton } from "@/components/ui/display";
import { errorMessage } from "@/lib/api";
import { BILLING, billingLine, day, overviewQuery, paymentsQuery, rupees, tenantsQuery } from "./api";
import { Stat } from "./bits";

export function BillingPage() {
  const overview = useQuery(overviewQuery);
  const tenants = useQuery(tenantsQuery);
  const paid = useQuery(paymentsQuery);
  const error = overview.error ?? tenants.error ?? paid.error;
  if (error) return <p className="py-10 text-center text-danger">{errorMessage(error)}</p>;
  if (!overview.data || !tenants.data || !paid.data)
    return (
      <div className="grid gap-3">
        <Skeleton />
        <Skeleton />
      </div>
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

      <Panel className="mt-4">
        <PanelHeader title="Companies" description="Overdue and due first." />
        {billed.length ? (
          <ul className="divide-y divide-line">
            {billed.map((t) => (
              <li key={t.id}>
                <a
                  href={`#company/${t.id}`}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-[13.5px] no-underline hover:bg-panel-tint"
                >
                  <span className="min-w-0 basis-48 truncate font-semibold">{t.name}</span>
                  <Badge tone={BILLING[t.billing.state].tone}>{BILLING[t.billing.state].label}</Badge>
                  <span className="tabular min-w-0 flex-1 text-soft">{billingLine(t.billing)}</span>
                  {t.billing.autoPause && (
                    <span className="text-[12.5px] text-faint">pauses when unpaid</span>
                  )}
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-4 pb-4 text-[13.5px] text-soft">
            No company has a plan or price yet. Set one on a company's page.
          </p>
        )}
      </Panel>

      <Panel className="mt-4">
        <PanelHeader title="Payments" description="The latest 200." />
        {paid.data.payments.length ? (
          <ul className="divide-y divide-line">
            {paid.data.payments.map((p) => (
              <li key={p.id} className="flex flex-wrap gap-x-3 gap-y-0.5 px-4 py-2 text-[13.5px]">
                <span className="tabular w-24 shrink-0 text-soft">{day(p.paidOn)}</span>
                <a href={`#company/${p.tenantId}`} className="min-w-0 basis-44 truncate font-semibold">
                  {p.tenantName}
                </a>
                <span className="tabular w-24 font-semibold">{rupees(p.amount)}</span>
                <span className="min-w-0 flex-1 text-soft">
                  {[p.method, p.reference, `covers until ${day(p.coversUntil)}`, `by ${p.recordedBy}`]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-4 pb-4 text-[13.5px] text-soft">None yet.</p>
        )}
      </Panel>
    </>
  );
}
