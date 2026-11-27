import { INTEREST_LEVELS, STAGES } from "@crm/shared/enums";
import { shortDate } from "@crm/shared/time";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { Download, KanbanSquare, Loader2, Phone, Plus, Search, Upload, UserRound, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { AnimatedList, ListItem, motion, spring } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Avatar, EmptyState, Panel, Skeleton, StageBadge } from "@/components/ui/display";
import { Input, Select } from "@/components/ui/field";
import { useMe } from "@/lib/auth";
import { cn, plural } from "@/lib/utils";
import { ImportDialog } from "./import-dialog";
import { DueLabel, HandoffChip, InterestBadge, OwnerLabel } from "./lead-bits";
import { orUndef, useDebounced, useSentinel } from "./lib";
import { type LeadFilters, type LeadRow, leadsListQuery } from "./queries";

/** Desktop table columns; header and rows share it. */
const ROW_GRID =
  "lg:grid lg:grid-cols-[minmax(0,2.3fr)_minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,0.7fr)_minmax(0,1.3fr)_minmax(0,1fr)] xl:grid-cols-[minmax(0,2.3fr)_minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,0.7fr)_minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,0.7fr)] lg:items-center lg:gap-4";

export function LeadListPage() {
  const search = useSearch({ from: "/_app/leads/" });
  const navigate = useNavigate({ from: "/leads/" });
  const me = useMe();
  const [importing, setImporting] = useState(false);

  const filters: LeadFilters = {
    stage: search.stage,
    q: search.q,
    tag: search.tag,
    interest: search.interest,
    mine: !!search.mine,
  };
  const query = useInfiniteQuery({ ...leadsListQuery(filters), placeholderData: keepPreviousData });
  const first = query.data?.pages[0];
  const rows = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);
  const sentinel = useSentinel(() => {
    if (query.hasNextPage && !query.isFetchingNextPage) query.fetchNextPage();
  }, !!query.hasNextPage);

  const filtered = !!(search.q || search.stage || search.tag || search.interest || search.mine);
  const clear = () => navigate({ search: {} });

  return (
    <>
      <PageHeader
        title="Leads"
        subtitle={
          first
            ? `${plural(first.total, "lead")}${filtered ? " with filters applied" : ""}.`
            : "Loading your leads…"
        }
        actions={
          <>
            <Button asChild variant="secondary" size="sm">
              <Link to="/leads/kanban">
                <KanbanSquare /> Board
              </Link>
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setImporting(true)}>
              <Upload /> Import
            </Button>
            <Button asChild variant="secondary" size="sm">
              <a href="/api/leads/export" download>
                <Download /> Export CSV
              </a>
            </Button>
            <Button asChild size="sm">
              <Link to="/leads/add">
                <Plus /> Add lead
              </Link>
            </Button>
          </>
        }
      />

      <StagePills
        search={search}
        counts={first?.stageCounts}
        totalAll={first?.totalAll}
        handedToMe={first?.handedToMe ?? 0}
      />
      <Filters search={search} filtered={filtered} onClear={clear} />

      <Panel className="mt-4 overflow-hidden">
        <div
          className={cn(
            "hidden border-b border-line px-4 py-2.5 text-[12px] font-semibold text-faint",
            ROW_GRID,
          )}
          aria-hidden
        >
          <span>Lead</span>
          <span>Phone</span>
          <span>Stage</span>
          <span>Interest</span>
          <span>Follow-up</span>
          <span>Owner</span>
          <span className="hidden xl:block">Added</span>
        </div>

        {query.isPending ? (
          <ListSkeleton />
        ) : query.isError && !rows.length ? (
          <EmptyState
            title="Couldn't load leads"
            action={
              <Button variant="secondary" onClick={() => query.refetch()}>
                Try again
              </Button>
            }
          >
            Check your connection and try again.
          </EmptyState>
        ) : rows.length === 0 ? (
          filtered ? (
            <EmptyState
              icon={<Search />}
              title="No leads match these filters"
              action={
                <Button variant="secondary" onClick={clear}>
                  Clear filters
                </Button>
              }
            >
              Try a different stage, or clear the filters to see every lead.
            </EmptyState>
          ) : (
            <EmptyState
              icon={<UserRound />}
              title="No leads yet"
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Button asChild>
                    <Link to="/leads/add">
                      <Plus /> Add lead
                    </Link>
                  </Button>
                  <Button variant="secondary" onClick={() => setImporting(true)}>
                    <Upload /> Import
                  </Button>
                </div>
              }
            >
              Add your first lead, or import a list from a spreadsheet.
            </EmptyState>
          )
        ) : (
          <div className={cn("transition-opacity duration-200", query.isPlaceholderData && "opacity-60")}>
            <AnimatedList className="-mb-px grid grid-cols-[minmax(0,1fr)] sm:grid-cols-[repeat(2,minmax(0,1fr))] lg:grid-cols-[minmax(0,1fr)]">
              {rows.map((l) => (
                <ListItem
                  key={l.id}
                  className="relative border-b border-line bg-panel sm:odd:border-r lg:odd:border-r-0"
                >
                  <LeadRowView lead={l} meId={me.id} />
                </ListItem>
              ))}
            </AnimatedList>
            <div ref={sentinel} aria-hidden />
            {query.isFetchingNextPage && (
              <div className="flex items-center justify-center gap-2 border-t border-line py-4 text-[13px] text-soft">
                <Loader2 className="size-4 animate-spin" /> Loading more leads…
              </div>
            )}
            {!query.hasNextPage && rows.length > 20 && (
              <p className="border-t border-line py-3 text-center text-[12.5px] text-faint">
                That's every lead.
              </p>
            )}
          </div>
        )}
      </Panel>

      <ImportDialog open={importing} onOpenChange={setImporting} />
    </>
  );
}

function LeadRowView({ lead: l, meId }: { lead: LeadRow; meId: number }) {
  const link = (
    <Link
      to="/leads/$id"
      params={{ id: String(l.id) }}
      className="truncate font-bold after:absolute after:inset-0 after:content-[''] hover:text-link focus-visible:outline-none"
      style={{ viewTransitionName: `lead-title-${l.id}` }}
    >
      {l.name}
    </Link>
  );
  const phone = l.phone ? (
    <a
      href={`tel:${l.phone}`}
      className="relative z-10 inline-flex min-h-10 items-center gap-1.5 tabular text-soft hover:text-link lg:min-h-0"
      aria-label={`Call ${l.name} on ${l.phone}`}
    >
      <Phone className="size-3.5" aria-hidden />
      {l.phone}
    </a>
  ) : (
    <span className="text-faint">—</span>
  );

  return (
    <div className="group transition-colors duration-150 hover:bg-panel-tint focus-within:bg-panel-tint">
      {/* Laptop and up: table row */}
      <div className={cn("hidden px-4 py-2.5 text-[13.5px]", ROW_GRID)}>
        <div className="flex min-w-0 items-center gap-3">
          <Avatar name={l.name} id={l.id} size="sm" />
          <div className="min-w-0">
            <div className="flex min-w-0">{link}</div>
            <p className="truncate text-[12.5px] text-soft">{l.companyName ?? "No company"}</p>
          </div>
        </div>
        <div className="min-w-0 truncate">{phone}</div>
        <div className="min-w-0">
          <StageBadge stage={l.stage} />
        </div>
        <div className="min-w-0">
          <InterestBadge level={l.interestLevel} />
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <DueLabel date={l.followUpDate} stage={l.stage} className="text-[13px]" />
          <HandoffChip managerId={l.followupManagerId} managerName={l.followupManagerName} meId={meId} />
        </div>
        <OwnerLabel ownerId={l.ownerId} ownerName={l.ownerName} meId={meId} className="text-[13px]" />
        <span className="hidden tabular text-[13px] text-soft xl:block">
          {shortDate(l.createdAt.slice(0, 10))}
        </span>
      </div>

      {/* Phones and tablets: card */}
      <div className="flex min-w-0 gap-3 px-4 py-3 lg:hidden">
        <Avatar name={l.name} id={l.id} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-start gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0">{link}</div>
              <p className="truncate text-[13px] text-soft">{l.companyName ?? "No company"}</p>
            </div>
            <StageBadge stage={l.stage} className="shrink-0" />
          </div>
          <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px]">
            {l.phone && phone}
            {l.interestLevel && <InterestBadge level={l.interestLevel} className="h-5 text-[11px]" />}
            {l.followUpDate && <DueLabel date={l.followUpDate} stage={l.stage} />}
            <HandoffChip managerId={l.followupManagerId} managerName={l.followupManagerName} meId={meId} />
          </div>
          <div className="mt-1 flex min-w-0 items-center justify-between gap-2 text-[12px] text-faint">
            <OwnerLabel ownerId={l.ownerId} ownerName={l.ownerName} meId={meId} />
            <span className="tabular shrink-0">{shortDate(l.createdAt.slice(0, 10))}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

type PillSearch = { stage?: string; q?: string; tag?: string; interest?: string; mine?: boolean };

function StagePills({
  search,
  counts,
  totalAll,
  handedToMe,
}: {
  search: PillSearch;
  counts?: Record<string, number>;
  totalAll?: number;
  handedToMe: number;
}) {
  const keep = { q: search.q, tag: search.tag, interest: search.interest };
  const pills: Array<{
    key: string;
    label: string;
    count?: number;
    search: PillSearch;
    active: boolean;
    mine?: boolean;
  }> = [{ key: "all", label: "All", count: totalAll, search: keep, active: !search.stage && !search.mine }];
  if (handedToMe > 0 || search.mine)
    pills.push({
      key: "mine",
      label: "Handed to me",
      count: handedToMe,
      // Selecting it clears the other filters (SPEC 5.2); selecting it again turns it off.
      search: search.mine ? {} : { mine: true },
      active: !!search.mine,
      mine: true,
    });
  for (const s of STAGES)
    pills.push({
      key: s,
      label: s,
      count: counts?.[s],
      search: { ...keep, stage: s },
      active: search.stage === s,
    });

  return (
    <nav aria-label="Filter by stage" className="-mx-3 overflow-x-auto px-3 pb-1 sm:mx-0 sm:px-0">
      <ul className="flex w-max gap-1.5 sm:w-auto sm:flex-wrap">
        {pills.map((p) => (
          <li key={p.key}>
            <Link
              to="/leads"
              search={p.search}
              replace
              aria-current={p.active ? "true" : undefined}
              className={cn(
                "relative isolate flex h-9 items-center gap-1.5 whitespace-nowrap rounded-full border px-3.5 text-[13px] font-semibold transition-colors duration-150",
                p.active
                  ? "border-transparent text-primary-ink"
                  : "border-line bg-panel text-soft hover:border-line-strong hover:text-ink",
                p.mine && !p.active && "border-accent/40 text-accent",
              )}
            >
              {p.active && (
                <motion.span
                  layoutId="lead-stage-pill"
                  transition={spring}
                  className="absolute inset-0 -z-10 rounded-full bg-primary"
                />
              )}
              {p.label}
              <span className={cn("tabular text-[12px]", p.active ? "opacity-80" : "text-faint")}>
                {p.count ?? "–"}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function Filters({
  search,
  filtered,
  onClear,
}: {
  search: PillSearch;
  filtered: boolean;
  onClear: () => void;
}) {
  const navigate = useNavigate({ from: "/leads/" });
  const [q, setQ] = useState(search.q ?? "");
  const [tag, setTag] = useState(search.tag ?? "");
  const dq = useDebounced(q, 300);
  const dtag = useDebounced(tag, 300);

  // Follow the URL when it changes elsewhere (Clear filters, back button, a pill).
  useEffect(() => setQ(search.q ?? ""), [search.q]);
  useEffect(() => setTag(search.tag ?? ""), [search.tag]);

  useEffect(() => {
    if (orUndef(dq) === search.q && orUndef(dtag) === search.tag) return;
    navigate({
      search: (prev) => ({ ...prev, q: orUndef(dq), tag: orUndef(dtag), mine: undefined }),
      replace: true,
    });
  }, [dq, dtag]);

  return (
    <div className="mt-3 grid grid-cols-[minmax(0,1fr)] gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,11rem)_minmax(0,10rem)_auto] sm:items-center">
      <label className="relative min-w-0">
        <span className="sr-only">Search leads by company, contact, phone or email</span>
        <Search
          className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint"
          aria-hidden
        />
        <Input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search company, contact, phone, email"
          className="pl-9"
        />
      </label>
      <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-2 sm:contents">
        <Select
          aria-label="Filter by interest level"
          value={search.interest ?? ""}
          onChange={(e) =>
            navigate({
              search: (prev) => ({ ...prev, interest: orUndef(e.target.value), mine: undefined }),
              replace: true,
            })
          }
          placeholder="All interest levels"
          options={INTEREST_LEVELS}
        />
        <Input
          aria-label="Filter by tag"
          value={tag}
          onChange={(e) => setTag(e.target.value)}
          placeholder="Tag"
        />
      </div>
      {filtered ? (
        <Button variant="ghost" onClick={onClear} className="justify-self-start">
          <X /> Clear filters
        </Button>
      ) : (
        <span className="hidden sm:block" />
      )}
    </div>
  );
}

function ListSkeleton() {
  return (
    <ul aria-label="Loading leads" className="divide-y divide-line">
      {Array.from({ length: 8 }, (_, i) => (
        <li key={i} className="flex items-center gap-3 px-4 py-3.5">
          <Skeleton className="size-9 rounded-full" />
          <div className="grid flex-1 gap-2">
            <Skeleton className="h-3.5 w-1/3" />
            <Skeleton className="h-3 w-1/4" />
          </div>
          <Skeleton className="hidden h-6 w-20 rounded-full sm:block" />
          <Skeleton className="hidden h-3.5 w-24 lg:block" />
        </li>
      ))}
    </ul>
  );
}
