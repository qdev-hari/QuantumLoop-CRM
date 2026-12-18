// The first page: how the platform stands, and what needs doing.
import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "@/components/layout/app-shell";
import { Badge, Panel, PanelHeader, Skeleton } from "@/components/ui/display";
import { errorMessage } from "@/lib/api";
import { BILLING, day, megabytes, overviewQuery, rupees } from "./api";
import { detail, Stat, when } from "./bits";

export function Overview() {
  const { data, error } = useQuery(overviewQuery);
  if (error) return <p className="py-10 text-center text-danger">{errorMessage(error)}</p>;
  if (!data)
    return (
      <div className="grid gap-3">
        <Skeleton />
        <Skeleton />
      </div>
    );
  const { billing } = data;
  const due = [...billing.overdue, ...billing.dueSoon];
  return (
    <>
      <PageHeader title="Overview" subtitle="The platform today, and what needs doing." />
      <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3 lg:grid-cols-[repeat(4,minmax(0,1fr))]">
        <Stat
          label="Companies"
          value={data.companies}
          note={`${data.byStatus.active ?? 0} active · ${data.byStatus.suspended ?? 0} paused`}
          href="#companies"
        />
        <Stat label="Active users" value={data.users} note={`${megabytes(data.bytes)} of data`} />
        <Stat
          label="Each month"
          value={rupees(billing.monthlyIncome)}
          note={`${rupees(billing.receivedThisMonth)} received this month`}
          href="#billing"
        />
        <Stat
          label="Help requests"
          value={data.openHelp}
          note="Waiting for an answer"
          tone={data.openHelp ? "warning" : undefined}
          href="#help"
        />
      </div>

      <div className="mt-4 grid items-start gap-4 lg:grid-cols-[repeat(2,minmax(0,1fr))]">
        <Panel>
          <PanelHeader
            title="Payments due"
            description={`${billing.overdue.length} overdue · ${billing.dueSoon.length} due within a week · ${billing.trials} on trial`}
          />
          {due.length ? (
            <ul className="divide-y divide-line">
              {due.map((d) => (
                <li key={d.id}>
                  <a
                    href={`#company/${d.id}`}
                    className="flex flex-wrap items-center gap-2 px-4 py-2.5 text-[13.5px] no-underline hover:bg-panel-tint"
                  >
                    <span className="min-w-0 flex-1 truncate font-semibold">{d.name}</span>
                    <Badge tone={BILLING[d.state].tone}>{BILLING[d.state].label}</Badge>
                    <span className="tabular text-soft">{d.dueOn ? day(d.dueOn) : "never paid"}</span>
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-4 pb-4 text-[13.5px] text-soft">Nobody is due.</p>
          )}
        </Panel>

        <Panel>
          <PanelHeader title="Needs a look" />
          <ul className="grid gap-2 px-4 pb-4 text-[13.5px]">
            {data.failed.map((f) => (
              <li key={f.id}>
                <a href={`#company/${f.id}`} className="font-semibold text-danger">
                  {f.name} was not finished
                </a>
                {f.error && <span className="block break-words text-soft">{f.error}</span>}
              </li>
            ))}
            {data.waitingDeletion > 0 && (
              <li>
                <a href="#companies" className="font-semibold text-warning">
                  {data.waitingDeletion} {data.waitingDeletion === 1 ? "company is" : "companies are"} waiting
                  to be deleted
                </a>
              </li>
            )}
            {data.newThisMonth > 0 && (
              <li className="text-soft">
                {data.newThisMonth} new {data.newThisMonth === 1 ? "company" : "companies"} in the last 30
                days
              </li>
            )}
            {!data.failed.length && !data.waitingDeletion && !data.newThisMonth && (
              <li className="text-soft">Nothing.</li>
            )}
          </ul>
        </Panel>
      </div>

      <Panel className="mt-4">
        <PanelHeader title="Latest activity" actions={<a href="#activity">All activity</a>} />
        <ul className="divide-y divide-line">
          {data.recent.map((e) => (
            <li key={e.id} className="flex min-w-0 flex-wrap gap-x-4 gap-y-0.5 px-4 py-2 text-[13.5px]">
              <span className="tabular w-44 shrink-0 text-faint">{when(e.createdAt)}</span>
              <span className="min-w-0 flex-1 basis-64 break-words">
                <b>{e.adminName}</b> · {e.action}
                {e.tenantName && ` · ${e.tenantName}`}
                {detail(e.details) && <span className="text-soft"> · {detail(e.details)}</span>}
              </span>
            </li>
          ))}
        </ul>
      </Panel>
    </>
  );
}
