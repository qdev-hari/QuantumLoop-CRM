// The first page: how the platform stands, and what needs doing.
import { useQuery } from "@tanstack/react-query";
import { CircleCheck } from "lucide-react";
import { PageHeader } from "@/components/layout/shell-frame";
import { Badge, EmptyState, Panel, PanelHeader } from "@/components/ui/display";
import { errorMessage } from "@/lib/api";
import { plural } from "@/lib/utils";
import { BILLING, day, megabytes, overviewQuery, rupees } from "./api";
import { ActivityRows, CompanyPicture, LoadingRows, More, Stat } from "./bits";

export function Overview() {
  const { data, error } = useQuery(overviewQuery);
  if (error) return <p className="py-10 text-center text-danger">{errorMessage(error)}</p>;
  if (!data)
    return (
      <Panel className="overflow-hidden">
        <LoadingRows />
      </Panel>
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
          note={`${data.byStatus.active ?? 0} active · ${data.byStatus.suspended ?? 0} paused · ${data.newThisMonth} new`}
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
                    className="flex min-w-0 items-center gap-3 px-4 py-2.5 text-[13.5px] transition-colors hover:bg-panel-tint"
                  >
                    <CompanyPicture id={d.id} name={d.name} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-bold">{d.name}</span>
                      <span className="tabular block text-[12.5px] text-soft">
                        {d.dueOn ? day(d.dueOn) : "Never paid"}
                      </span>
                    </span>
                    <Badge tone={BILLING[d.state].tone}>{BILLING[d.state].label}</Badge>
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState className="py-8" icon={<CircleCheck />} title="Nobody is due" />
          )}
        </Panel>

        <Panel>
          <PanelHeader title="Needs a look" />
          {data.failed.length || data.waitingDeletion ? (
            <ul className="divide-y divide-line text-[13.5px]">
              {data.failed.map((f) => (
                <li key={f.id} className="px-4 py-2.5">
                  <a href={`#company/${f.id}`} className="font-bold hover:text-link">
                    {f.name}
                  </a>{" "}
                  <Badge tone="danger">Not finished</Badge>
                  {f.error && <span className="block break-words text-[12.5px] text-soft">{f.error}</span>}
                </li>
              ))}
              {data.waitingDeletion > 0 && (
                <li className="px-4 py-2.5">
                  <a href="#companies" className="font-bold hover:text-link">
                    {plural(data.waitingDeletion, "company", "companies")} waiting to be deleted
                  </a>
                </li>
              )}
            </ul>
          ) : (
            <EmptyState className="py-8" icon={<CircleCheck />} title="Nothing needs attention" />
          )}
        </Panel>
      </div>

      <Panel className="mt-4 overflow-hidden">
        <PanelHeader title="Latest activity" actions={<More href="#activity">All activity</More>} />
        <ActivityRows entries={data.recent} empty="Nothing yet" />
      </Panel>
    </>
  );
}
