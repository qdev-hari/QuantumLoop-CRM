import type { ModuleKey } from "@crm/shared/access";
import { keepPreviousData, queryOptions, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { Building2, FileText, Landmark, Loader2, Search, User, UserRound } from "lucide-react";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { Stagger, StaggerItem } from "@/components/motion";
import { Badge, EmptyState, Panel, PanelHeader, Skeleton, StageBadge } from "@/components/ui/display";
import { Input } from "@/components/ui/field";
import { useDebounced } from "@/features/leads/lib";
import { api, call } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { useLeadNames, useNames } from "@/lib/setup";
import { formatMoney } from "@/lib/utils";

const fetchSearch = (q: string) => call(api.search.$get({ query: { q } }));
type SearchResults = Awaited<ReturnType<typeof fetchSearch>>;
/** Same key and JSON as the Ctrl+K palette, so the two share their cache. */
export const searchQuery = (q: string) =>
  queryOptions({ queryKey: ["search", q], queryFn: () => fetchSearch(q), staleTime: 15_000 });

export function SearchPage() {
  const { q: urlQ = "" } = useSearch({ from: "/_app/search" });
  const navigate = useNavigate({ from: "/search" });
  const me = useMe();
  const [q, setQ] = useState(urlQ);
  const dq = useDebounced(q.trim(), 300);
  useEffect(() => setQ(urlQ), [urlQ]);
  useEffect(() => {
    if (dq !== urlQ.trim()) navigate({ search: { q: dq || undefined }, replace: true });
  }, [dq]);

  const term = urlQ.trim();
  const query = useQuery({
    ...searchQuery(term),
    enabled: term.length >= 2,
    placeholderData: keepPreviousData,
  });
  const data = term.length >= 2 ? query.data : undefined;
  const total = data
    ? data.leads.length +
      data.companies.length +
      data.contacts.length +
      data.invoices.length +
      data.cases.length
    : 0;

  return (
    <>
      <PageHeader
        title="Search"
        subtitle={term ? `Results for “${term}”` : "Find anything you can open by name, phone or number."}
      />
      <form
        className="mb-4"
        onSubmit={(e) => {
          e.preventDefault();
          navigate({ search: { q: q.trim() || undefined }, replace: true });
        }}
      >
        <label className="relative block max-w-2xl">
          <span className="sr-only">Search CRM records</span>
          <Search
            className="pointer-events-none absolute left-3.5 top-1/2 size-[18px] -translate-y-1/2 text-faint"
            aria-hidden
          />
          <Input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Name, phone, email or number"
            className="h-12 pl-10 text-[15px]"
            autoFocus
          />
          {query.isFetching && (
            <Loader2
              className="absolute right-3.5 top-1/2 size-4 -translate-y-1/2 animate-spin text-soft"
              aria-label="Searching"
            />
          )}
        </label>
      </form>

      {term.length > 0 && term.length < 2 ? (
        <Panel>
          <EmptyState icon={<Search />} title="Type at least 2 characters to search" />
        </Panel>
      ) : !term ? (
        <Panel>
          <EmptyState icon={<Search />} title="Search across the CRM">
            Tip: press Ctrl K anywhere to search without leaving the page.
          </EmptyState>
        </Panel>
      ) : !data ? (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[repeat(2,minmax(0,1fr))]">
          {[0, 1].map((i) => (
            <Panel key={i} className="grid gap-3 p-4">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-3.5 w-3/4" />
              <Skeleton className="h-3.5 w-2/3" />
              <Skeleton className="h-3.5 w-1/2" />
            </Panel>
          ))}
        </div>
      ) : total === 0 ? (
        <Panel>
          <EmptyState icon={<Search />} title={`No matches for “${term}”`}>
            Try a phone number or part of a name. Only what your role can open is searched.
          </EmptyState>
        </Panel>
      ) : (
        <Results data={data} modules={me.modules} key={term} />
      )}
    </>
  );
}

function Results({ data, modules }: { data: SearchResults; modules: readonly ModuleKey[] }) {
  const names = useLeadNames();
  const caseNames = useNames("case");
  const companyNames = useNames("company");
  const has = (m: ModuleKey) => modules.includes(m);
  const crm = has("companies") || has("leads");
  return (
    <Stagger className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[repeat(2,minmax(0,1fr))]">
      {has("cases") && (
        <StaggerItem>
          <Group title={caseNames.Many} count={data.cases.length} empty={`No matching ${caseNames.many}.`}>
            {data.cases.map((c) => (
              <Row key={c.id} icon={<Landmark />}>
                <Link to="/cases/$id" params={{ id: String(c.id) }} className={rowLink}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{c.borrowerName}</span>
                    <span className="block truncate text-[12.5px] text-soft">
                      {[c.number, c.lenderName, c.area].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  <StageBadge type="case" stage={c.stage} className="shrink-0" />
                </Link>
              </Row>
            ))}
          </Group>
        </StaggerItem>
      )}
      {has("leads") && (
        <StaggerItem>
          <Group title={names.Many} count={data.leads.length} empty={`No matching ${names.many}.`}>
            {data.leads.map((l) => (
              <Row key={l.id} icon={<UserRound />}>
                <Link to="/leads/$id" params={{ id: String(l.id) }} className={rowLink}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{l.name}</span>
                    <span className="block truncate text-[12.5px] text-soft">
                      {[l.companyName, l.phone].filter(Boolean).join(" · ") || "—"}
                    </span>
                  </span>
                  <StageBadge stage={l.stage} className="shrink-0" />
                </Link>
              </Row>
            ))}
          </Group>
        </StaggerItem>
      )}
      {crm && (
        <StaggerItem>
          <Group
            title={companyNames.Many}
            count={data.companies.length}
            empty={`No matching ${companyNames.many}.`}
          >
            {data.companies.map((c) => (
              <Row key={c.id} icon={<Building2 />}>
                <Link to="/contacts/companies/$id" params={{ id: String(c.id) }} className={rowLink}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{c.name}</span>
                    <span className="block truncate text-[12.5px] text-soft">
                      {[c.industry, c.city, c.phone].filter(Boolean).join(" · ") || "—"}
                    </span>
                  </span>
                  {c.gstin && (
                    <span className="hidden shrink-0 tabular text-[12px] text-faint sm:block">{c.gstin}</span>
                  )}
                </Link>
              </Row>
            ))}
          </Group>
        </StaggerItem>
      )}
      {crm && (
        <StaggerItem>
          <Group title="Contacts" count={data.contacts.length} empty="No matching contacts.">
            {data.contacts.map((c) => (
              <Row key={c.id} icon={<User />}>
                <Link to="/contacts/companies/$id" params={{ id: String(c.companyId) }} className={rowLink}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{c.name}</span>
                    <span className="block truncate text-[12.5px] text-soft">
                      {[c.companyName, c.designation].filter(Boolean).join(" · ") || "—"}
                    </span>
                  </span>
                  <span className="hidden shrink-0 truncate text-[12.5px] text-faint sm:block">
                    {c.phone || c.email}
                  </span>
                </Link>
              </Row>
            ))}
          </Group>
        </StaggerItem>
      )}
      {data.invoices.length > 0 && (
        <StaggerItem>
          <Group title="Invoices" count={data.invoices.length} empty="No matching invoices.">
            {data.invoices.map((i) => (
              <Row key={i.id} icon={<FileText />}>
                <Link to="/invoices/$id" params={{ id: String(i.id) }} className={rowLink}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold tabular">{i.invoiceNo}</span>
                    <span className="block truncate text-[12.5px] text-soft">
                      {i.billName} · {i.invoiceDate}
                    </span>
                  </span>
                  <span className="shrink-0 tabular text-[13px] font-semibold">
                    {formatMoney(Number(i.totalAmount ?? 0))}
                  </span>
                </Link>
              </Row>
            ))}
          </Group>
        </StaggerItem>
      )}
    </Stagger>
  );
}

const rowLink = "flex min-h-12 min-w-0 flex-1 items-center gap-3 py-2 pr-4";

function Group({
  title,
  count,
  empty,
  children,
}: {
  title: string;
  count: number;
  empty: string;
  children: React.ReactNode;
}) {
  return (
    <Panel>
      <PanelHeader title={title} actions={<Badge>{count === 25 ? "25+" : count}</Badge>} />
      {count === 0 ? (
        <p className="px-4 py-6 text-center text-[13.5px] text-faint">{empty}</p>
      ) : (
        <ul className="divide-y divide-line">{children}</ul>
      )}
    </Panel>
  );
}

function Row({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <li className="flex min-w-0 items-center gap-3 pl-4 transition-colors hover:bg-panel-tint [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-soft">
      {icon}
      {children}
    </li>
  );
}
