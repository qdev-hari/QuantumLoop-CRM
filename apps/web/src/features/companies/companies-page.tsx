import { COMPANY_STATUSES } from "@crm/shared/enums";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { Building2, Loader2, Phone, Plus, Search, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { AnimatedList, ListItem } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Badge, EmptyState, Panel, Skeleton } from "@/components/ui/display";
import { Input } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { OwnerLabel } from "@/features/leads/lead-bits";
import { orUndef, useDebounced, useSentinel } from "@/features/leads/lib";
import { useMe } from "@/lib/auth";
import { cn, plural } from "@/lib/utils";
import { CompanyFormDialog } from "./company-form";
import { type CompanyRow, companiesListQuery, STATUS_TONES } from "./queries";

const ROW_GRID =
  "lg:grid lg:grid-cols-[minmax(0,2.4fr)_minmax(0,0.9fr)_minmax(0,0.6fr)_minmax(0,0.6fr)_minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1.1fr)] lg:items-center lg:gap-4";

export function CompaniesPage() {
  const search = useSearch({ from: "/_app/contacts/" });
  const navigate = useNavigate({ from: "/contacts/" });
  const me = useMe();
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState(search.q ?? "");
  const dq = useDebounced(q, 300);
  useEffect(() => setQ(search.q ?? ""), [search.q]);
  useEffect(() => {
    if (orUndef(dq) !== search.q)
      navigate({ search: (prev) => ({ ...prev, q: orUndef(dq) }), replace: true });
  }, [dq]);

  const query = useInfiniteQuery({
    ...companiesListQuery({ status: search.status, q: search.q }),
    placeholderData: keepPreviousData,
  });
  const first = query.data?.pages[0];
  const rows = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);
  const sentinel = useSentinel(() => {
    if (query.hasNextPage && !query.isFetchingNextPage) query.fetchNextPage();
  }, !!query.hasNextPage);
  const filtered = !!(search.q || search.status);

  return (
    <>
      <PageHeader
        title="Companies"
        subtitle={
          first
            ? `${plural(first.total, "company", "companies")} shown. Contacts, leads and invoices all live under a company.`
            : "Contacts, leads and invoices all live under a company."
        }
        actions={
          <Button size="sm" onClick={() => setAdding(true)}>
            <Plus /> Add company
          </Button>
        }
      />

      <div className="grid grid-cols-[minmax(0,1fr)] gap-2 md:grid-cols-[auto_minmax(0,1fr)] md:items-center">
        <Segmented
          label="Filter by status"
          value={search.status ?? "all"}
          onChange={(v) =>
            navigate({ search: (prev) => ({ ...prev, status: v === "all" ? undefined : v }), replace: true })
          }
          options={[
            { value: "all", label: "All", count: first?.totalAll },
            ...COMPANY_STATUSES.map((s) => ({ value: s, label: s, count: first?.statusCounts[s] })),
          ]}
        />
        <div className="flex min-w-0 items-center gap-2">
          <label className="relative min-w-0 flex-1 md:max-w-md">
            <span className="sr-only">Search companies by name, industry or city</span>
            <Search
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint"
              aria-hidden
            />
            <Input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search name, industry, city"
              className="pl-9"
            />
          </label>
          {filtered && (
            <Button variant="ghost" onClick={() => navigate({ search: {} })}>
              <X /> Clear
            </Button>
          )}
        </div>
      </div>

      <Panel className="mt-4 overflow-hidden">
        <div
          className={cn(
            "hidden border-b border-line px-4 py-2.5 text-[12px] font-semibold text-faint",
            ROW_GRID,
          )}
          aria-hidden
        >
          <span>Company</span>
          <span>Status</span>
          <span className="text-right">Contacts</span>
          <span className="text-right">Leads</span>
          <span>Phone</span>
          <span>City</span>
          <span>Account owner</span>
        </div>
        {query.isPending ? (
          <ul aria-label="Loading companies" className="divide-y divide-line">
            {Array.from({ length: 8 }, (_, i) => (
              <li key={i} className="flex items-center gap-3 px-4 py-3.5">
                <Skeleton className="size-9 rounded-lg" />
                <div className="grid flex-1 gap-2">
                  <Skeleton className="h-3.5 w-1/3" />
                  <Skeleton className="h-3 w-1/5" />
                </div>
                <Skeleton className="h-6 w-20 rounded-full" />
              </li>
            ))}
          </ul>
        ) : rows.length === 0 ? (
          filtered ? (
            <EmptyState
              icon={<Search />}
              title="No companies match"
              action={
                <Button variant="secondary" onClick={() => navigate({ search: {} })}>
                  Clear filters
                </Button>
              }
            >
              Try a different search or status.
            </EmptyState>
          ) : (
            <EmptyState
              icon={<Building2 />}
              title="No companies yet"
              action={
                <Button onClick={() => setAdding(true)}>
                  <Plus /> Add company
                </Button>
              }
            >
              Add the first company to start keeping contacts, leads and invoices together.
            </EmptyState>
          )
        ) : (
          <div className={cn("transition-opacity duration-200", query.isPlaceholderData && "opacity-60")}>
            <AnimatedList className="-mb-px grid grid-cols-[minmax(0,1fr)] sm:grid-cols-[repeat(2,minmax(0,1fr))] lg:grid-cols-[minmax(0,1fr)]">
              {rows.map((c) => (
                <ListItem
                  key={c.id}
                  className="relative border-b border-line bg-panel sm:odd:border-r lg:odd:border-r-0"
                >
                  <CompanyRowView c={c} meId={me.id} />
                </ListItem>
              ))}
            </AnimatedList>
            <div ref={sentinel} aria-hidden />
            {query.isFetchingNextPage && (
              <div className="flex items-center justify-center gap-2 border-t border-line py-4 text-[13px] text-soft">
                <Loader2 className="size-4 animate-spin" /> Loading more companies…
              </div>
            )}
          </div>
        )}
      </Panel>
      <CompanyFormDialog company={null} open={adding} onOpenChange={setAdding} />
    </>
  );
}

export function CompanyInitials({ name, large }: { name: string; large?: boolean }) {
  const words = name.split(/\s+/).filter(Boolean);
  const text = ((words[0]?.[0] ?? "") + (words[1]?.[0] ?? "")).toUpperCase() || "?";
  return (
    <span
      className={cn(
        "grid shrink-0 place-items-center rounded-lg bg-accent-soft font-bold text-accent",
        large ? "size-12 text-[15px]" : "size-9 text-[12.5px]",
      )}
      aria-hidden
    >
      {text}
    </span>
  );
}

function CompanyRowView({ c, meId }: { c: CompanyRow; meId: number }) {
  const link = (
    <Link
      to="/contacts/companies/$id"
      params={{ id: String(c.id) }}
      className="truncate font-bold after:absolute after:inset-0 after:content-[''] hover:text-link focus-visible:outline-none"
    >
      {c.name}
    </Link>
  );
  const status = <Badge tone={STATUS_TONES[c.status] ?? "neutral"}>{c.status}</Badge>;
  const phone = c.phone ? (
    <a
      href={`tel:${c.phone}`}
      className="relative z-10 inline-flex min-h-10 items-center gap-1.5 tabular text-soft hover:text-link lg:min-h-0"
    >
      <Phone className="size-3.5" aria-hidden /> {c.phone}
    </a>
  ) : null;
  return (
    <div className="transition-colors duration-150 hover:bg-panel-tint focus-within:bg-panel-tint">
      <div className={cn("hidden px-4 py-2.5 text-[13.5px]", ROW_GRID)}>
        <div className="flex min-w-0 items-center gap-3">
          <CompanyInitials name={c.name} />
          <div className="min-w-0">
            <div className="flex min-w-0">{link}</div>
            <p className="truncate text-[12.5px] text-soft">{c.industry || "No industry set"}</p>
          </div>
        </div>
        <div>{status}</div>
        <span className="tabular text-right">{c.contactCount}</span>
        <span className="tabular text-right">{c.leadCount}</span>
        <div className="min-w-0 truncate">{phone ?? <span className="text-faint">—</span>}</div>
        <span className="truncate text-soft">{c.city || "—"}</span>
        <OwnerLabel ownerId={c.ownerId} ownerName={c.ownerName} meId={meId} className="text-[13px]" />
      </div>
      <div className="flex min-w-0 gap-3 px-4 py-3 lg:hidden">
        <CompanyInitials name={c.name} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-start gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0">{link}</div>
              <p className="truncate text-[13px] text-soft">
                {[c.industry || "No industry set", c.city].filter(Boolean).join(" · ")}
              </p>
            </div>
            {status}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-soft">
            <span>{plural(c.contactCount, "contact")}</span>
            <span>{plural(c.leadCount, "lead")}</span>
            {phone}
          </div>
          <OwnerLabel
            ownerId={c.ownerId}
            ownerName={c.ownerName}
            meId={meId}
            className="mt-1 text-[12px] text-faint"
          />
        </div>
      </div>
    </div>
  );
}
