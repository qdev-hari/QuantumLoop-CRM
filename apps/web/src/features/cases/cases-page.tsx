// Recovery work: today's visits first for the people who make them, all cases for those who manage them.
import { findField, hasOptions, isBlank, isShown, offered } from "@crm/shared/records";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import {
  CalendarCheck,
  Check,
  ChevronLeft,
  ChevronRight,
  MapPin,
  Phone,
  Plus,
  Search,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { type Ask, AskDialog } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { Badge, EmptyState, Panel, Skeleton, StageBadge } from "@/components/ui/display";
import { Input, Select } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { FieldText } from "@/features/customize/record-fields";
import { orUndef, useDebounced } from "@/features/leads/lib";
import { errorMessage } from "@/lib/api";
import { can, oversees, useMe } from "@/lib/auth";
import { useNames, useSetup } from "@/lib/setup";
import { cn, formatMoney, plural } from "@/lib/utils";
import { AddVisit } from "./add-visit";
import { doneFollowUpAsk, moveFollowUpAsk, PlaceBadge, shortDay, VisitStatus, whenText } from "./bits";
import { ImportCases } from "./import-cases";
import {
  type CaseFilters,
  type CaseRow,
  caseOptionsQuery,
  casesQuery,
  type FollowUpView,
  followUpsQuery,
  type VisitView,
  visitsQuery,
} from "./queries";

export const CASE_TABS = ["visits", "cases", "followups"] as const;

export function CasesPage() {
  const search = useSearch({ from: "/_app/cases/" });
  const navigate = useNavigate({ from: "/cases/" });
  const me = useMe();
  const names = useNames("case");
  const manages = can(me, "cases.manage");
  const others = oversees(me, "cases");
  const tab = search.tab ?? (others ? "cases" : "visits");
  const { data: due } = useQuery(followUpsQuery("due"));
  const [importing, setImporting] = useState(false);
  const adding = (add: boolean) =>
    navigate({ search: (s) => ({ ...s, add: add || undefined }), replace: true });
  return (
    <>
      <PageHeader
        title={names.Many}
        actions={
          <>
            {/* Only someone who can be given a visit, or who plans them (D2). */}
            {(me.worksCases || manages) && (
              <Button variant={manages ? "secondary" : "primary"} onClick={() => adding(true)}>
                <MapPin /> Add visit
              </Button>
            )}
            {manages && (
              <>
                <Button variant="secondary" onClick={() => setImporting(true)}>
                  <Upload /> Import
                </Button>
                <Button asChild>
                  <Link to="/cases/add">
                    <Plus /> Add {names.one}
                  </Link>
                </Button>
              </>
            )}
          </>
        }
      />
      <Segmented
        label="Recovery work"
        value={tab}
        // A new tab starts on its own default list (`view` is cleared with the rest).
        onChange={(t) => navigate({ search: { tab: t }, replace: true })}
        options={[
          { value: "visits", label: others ? "Visits" : "My visits" },
          { value: "cases", label: names.Many },
          { value: "followups", label: "Follow-ups", count: due?.items.length || undefined },
        ]}
      />
      <div className="mt-4">
        {tab === "visits" && <VisitsTab others={others} />}
        {tab === "cases" && <CasesTab />}
        {tab === "followups" && <FollowUpsTab others={others} />}
      </div>
      <AddVisit open={!!search.add} onClose={() => adding(false)} />
      <ImportCases open={importing} onClose={() => setImporting(false)} />
    </>
  );
}

function LoadError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <Panel>
      <EmptyState title="Couldn't load this" action={<Button onClick={retry}>Try again</Button>}>
        {errorMessage(error)}
      </EmptyState>
    </Panel>
  );
}

// ---------- visits ----------

/** The sub-list in the address, so a dashboard card can open one; today's default otherwise. */
function useView<T extends string>(views: readonly T[], fallback: T): T {
  const { view } = useSearch({ from: "/_app/cases/" });
  return views.includes(view as T) ? (view as T) : fallback;
}
function useSetView() {
  const navigate = useNavigate({ from: "/cases/" });
  return (view: string) => navigate({ search: (s) => ({ ...s, view: view as never }), replace: true });
}

function VisitsTab({ others }: { others: boolean }) {
  const view = useView<VisitView>(["today", "upcoming", "overdue", "done"], "today");
  const setView = useSetView();
  const { data, error, refetch } = useQuery(visitsQuery(view));
  const empty = {
    today: "No visits today",
    upcoming: "Nothing planned after today",
    overdue: "No missed visits",
    done: "No visits in the last 60 days",
  }[view];
  return (
    <div className="grid gap-3">
      <Segmented
        size="sm"
        label="Which visits"
        value={view}
        onChange={setView}
        className="justify-self-start"
        options={[
          { value: "today", label: "Today" },
          { value: "upcoming", label: "Upcoming" },
          { value: "overdue", label: "Missed" },
          { value: "done", label: "Done" },
        ]}
      />
      {error && !data ? (
        <LoadError error={error} retry={refetch} />
      ) : !data ? (
        <Skeleton className="h-56" />
      ) : !data.items.length ? (
        <Panel>
          <EmptyState icon={<MapPin />} title={empty} />
        </Panel>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-[repeat(2,minmax(0,1fr))] xl:grid-cols-[repeat(3,minmax(0,1fr))]">
          {data.items.map((v) => (
            <Panel
              as="li"
              key={v.id}
              className="relative grid content-start gap-1.5 p-4 transition-colors hover:bg-panel-tint"
            >
              <div className="flex min-w-0 items-start gap-2">
                <Link
                  to="/cases/visits/$id"
                  params={{ id: String(v.id) }}
                  className="min-w-0 flex-1 truncate text-[15.5px] font-bold after:absolute after:inset-0 after:content-['']"
                >
                  {v.borrowerName}
                </Link>
                <VisitStatus status={v.status} day={v.day} />
              </div>
              <p className="text-[13.5px] font-semibold">{whenText(v)}</p>
              <p className="truncate text-[13px] text-soft">
                {[v.area, v.lenderName].filter(Boolean).join(" · ")}
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                {others && <span className="text-[12.5px] text-faint">{v.assigneeName ?? "Nobody"}</span>}
                {v.priority && <Badge>{v.priority}</Badge>}
                {v.startCheck && v.startCheck !== "no_pin" && (
                  <PlaceBadge check={v.startCheck} metres={v.startMetres} />
                )}
              </div>
            </Panel>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------- follow-ups ----------

function FollowUpsTab({ others }: { others: boolean }) {
  const view = useView<FollowUpView>(["due", "upcoming", "done"], "due");
  const setView = useSetView();
  const [ask, setAsk] = useState<Ask | null>(null);
  const { data, error, refetch } = useQuery(followUpsQuery(view));
  return (
    <div className="grid gap-3">
      <Segmented
        size="sm"
        label="Which follow-ups"
        value={view}
        onChange={setView}
        className="justify-self-start"
        options={[
          { value: "due", label: "Due" },
          { value: "upcoming", label: "Upcoming" },
          { value: "done", label: "Done" },
        ]}
      />
      {error && !data ? (
        <LoadError error={error} retry={refetch} />
      ) : !data ? (
        <Skeleton className="h-56" />
      ) : (
        <Panel>
          {data.items.length ? (
            <ul className="divide-y divide-line">
              {data.items.map((f) => (
                <li key={f.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
                  <div className="min-w-0 flex-1 basis-60">
                    <Link
                      to="/cases/$id"
                      params={{ id: String(f.caseId) }}
                      className="block truncate text-[14.5px] font-bold hover:text-link"
                    >
                      {f.borrowerName}
                    </Link>
                    <p className="break-words text-[13.5px]">{f.reason}</p>
                    {f.result && <p className="break-words text-[13px] text-soft">Result: {f.result}</p>}
                    <p
                      className={cn(
                        "text-[12.5px]",
                        f.status === "open" && f.day < data.today
                          ? "font-semibold text-danger"
                          : "text-faint",
                      )}
                    >
                      {shortDay(f.day)}
                      {f.status === "open" && f.day < data.today && " · overdue"}
                      {others && ` · ${f.ownerName ?? "Nobody"}`}
                    </p>
                  </div>
                  {f.status === "open" && (
                    <div className="flex flex-wrap gap-2">
                      {f.phone && (
                        <Button asChild variant="secondary" size="lg">
                          <a href={`tel:${f.phone}`}>
                            <Phone /> Call
                          </a>
                        </Button>
                      )}
                      <Button variant="secondary" size="lg" onClick={() => setAsk(moveFollowUpAsk(f))}>
                        Move
                      </Button>
                      <Button size="lg" onClick={() => setAsk(doneFollowUpAsk(f))}>
                        <Check /> Done
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState
              icon={<CalendarCheck />}
              title={view === "due" ? "Nothing to follow up on" : "Nothing here"}
            />
          )}
        </Panel>
      )}
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </div>
  );
}

// ---------- cases ----------

function CasesTab() {
  const search = useSearch({ from: "/_app/cases/" });
  const navigate = useNavigate({ from: "/cases/" });
  const names = useNames("case");
  const me = useMe();
  const config = useSetup("case");
  const { tab: _t, add: _a, ...filters } = search;
  const { data, error, refetch, isPlaceholderData } = useQuery(casesQuery(filters));
  const { data: options } = useQuery(caseOptionsQuery);
  const set = (patch: Partial<CaseFilters>) =>
    navigate({ search: (prev) => ({ ...prev, page: undefined, ...patch }), replace: true });
  const [q, setQ] = useState(search.q ?? "");
  const dq = useDebounced(q, 300);
  useEffect(() => setQ(search.q ?? ""), [search.q]);
  useEffect(() => {
    if (orUndef(dq) !== search.q) set({ q: orUndef(dq) });
  }, [dq]);

  const filtered = Object.entries(filters).some(([k, v]) => k !== "page" && v);
  const priority = isShown(config, "priority") ? findField(config, "priority") : undefined;
  const more = config.fields.filter(
    (f) => f.inList && !f.hidden && f.key !== "priority" && hasOptions(f.type),
  );
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="grid gap-3">
      <div className="flex min-w-0 flex-wrap gap-2">
        <label className="relative min-w-0 flex-1 basis-64">
          <span className="sr-only">Search {names.many}</span>
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint"
            aria-hidden
          />
          <Input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Name, phone, address, guarantor, reference, account or number"
            className="pl-9"
          />
        </label>
        <Select
          aria-label="Filter by stage"
          className="w-[calc(50%-0.25rem)] sm:w-48"
          value={search.stage ?? ""}
          onChange={(e) => set({ stage: orUndef(e.target.value) })}
          placeholder={`All open (${data?.totalOpen ?? "…"})`}
          options={config.stages.map((s) => ({
            value: s.key,
            label: `${s.label} (${data?.stageCounts[s.key] ?? 0})`,
          }))}
        />
        {(options?.lenders.length ?? 0) > 1 && (
          <Select
            aria-label="Filter by lender"
            className="w-[calc(50%-0.25rem)] sm:w-44"
            value={String(search.lender ?? "")}
            onChange={(e) => set({ lender: Number(e.target.value) || undefined })}
            placeholder="All lenders"
            options={options!.lenders.map((l) => ({ value: String(l.id), label: l.name }))}
          />
        )}
        {oversees(me, "cases") && (options?.branches.length ?? 0) > 1 && (
          <Select
            aria-label="Filter by branch"
            className="w-[calc(50%-0.25rem)] sm:w-44"
            value={String(search.branch ?? "")}
            onChange={(e) => set({ branch: Number(e.target.value) || undefined })}
            placeholder="All branches"
            options={options!.branches.map((b) => ({ value: String(b.id), label: b.name }))}
          />
        )}
        {(options?.people.length ?? 0) > 0 && (
          <Select
            aria-label="Filter by person"
            className="w-[calc(50%-0.25rem)] sm:w-44"
            value={search.assignee ?? ""}
            onChange={(e) => set({ assignee: orUndef(e.target.value) })}
            placeholder="Anyone"
            options={[
              { value: "none", label: "Not assigned" },
              ...options!.people.map((p) => ({ value: String(p.id), label: p.name })),
            ]}
          />
        )}
        <Select
          aria-label="Filter by money"
          className="w-[calc(50%-0.25rem)] sm:w-44"
          value={search.money ?? ""}
          onChange={(e) => set({ money: (e.target.value || undefined) as CaseFilters["money"] })}
          placeholder="Money: all"
          options={[
            { value: "verify", label: "Payment to verify" },
            { value: "promises", label: "Promise due" },
          ]}
        />
        {priority && (
          <Select
            aria-label={`Filter by ${priority.label}`}
            className="w-[calc(50%-0.25rem)] sm:w-40"
            value={search.priority ?? ""}
            onChange={(e) => set({ priority: orUndef(e.target.value) })}
            placeholder={`${priority.label}: all`}
            options={offered(priority.options, search.priority)}
          />
        )}
        {more.map((f) => (
          <Select
            key={f.key}
            aria-label={`Filter by ${f.label}`}
            className="w-[calc(50%-0.25rem)] sm:w-44"
            value={search.where?.[f.key] ?? ""}
            onChange={(e) => {
              const { [f.key]: _, ...rest } = search.where ?? {};
              const where = e.target.value ? { ...rest, [f.key]: e.target.value } : rest;
              set({ where: Object.keys(where).length ? where : undefined });
            }}
            placeholder={`${f.label}: all`}
            options={offered(f.options, search.where?.[f.key])}
          />
        ))}
        {filtered && (
          <Button
            variant="ghost"
            size="lg"
            onClick={() => navigate({ search: { tab: "cases" }, replace: true })}
          >
            <X /> Clear
          </Button>
        )}
      </div>

      {error && !data ? (
        <LoadError error={error} retry={refetch} />
      ) : !data ? (
        <Skeleton className="h-72" />
      ) : (
        <Panel className={cn("overflow-hidden transition-opacity", isPlaceholderData && "opacity-60")}>
          <p className="border-b border-line px-4 py-2 text-[12.5px] text-soft">
            {plural(data.total, names.one, names.many)}
          </p>
          {data.items.length ? (
            <ul className="divide-y divide-line">
              {data.items.map((c) => (
                <CaseItem key={c.id} c={c} today={data.today} />
              ))}
            </ul>
          ) : (
            <EmptyState
              icon={<Search />}
              title={filtered ? `No ${names.many} match` : `No open ${names.many}`}
            />
          )}
          {pages > 1 && (
            <div className="flex items-center justify-center gap-2 border-t border-line p-2 text-[13px] text-soft">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Previous page"
                disabled={data.page <= 1}
                onClick={() => set({ page: data.page - 1 })}
              >
                <ChevronLeft />
              </Button>
              Page {data.page} of {pages}
              <Button
                variant="ghost"
                size="icon"
                aria-label="Next page"
                disabled={data.page >= pages}
                onClick={() => set({ page: data.page + 1 })}
              >
                <ChevronRight />
              </Button>
            </div>
          )}
        </Panel>
      )}
    </div>
  );
}

function CaseItem({ c, today }: { c: CaseRow; today: string }) {
  const config = useSetup("case");
  const late = (day: string | null) => day !== null && day < today;
  const extra = Object.entries(c.extra).filter(
    ([k, v]) =>
      !["reference", "priority", "amountDue", "area"].includes(k) && findField(config, k) && !isBlank(v),
  );
  return (
    <li className="relative grid min-w-0 gap-x-4 gap-y-1 px-4 py-3 transition-colors hover:bg-panel-tint lg:grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1.2fr)] lg:items-center">
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-2">
          <Link
            to="/cases/$id"
            params={{ id: String(c.id) }}
            className="truncate text-[14.5px] font-bold after:absolute after:inset-0 after:content-['']"
          >
            {c.borrowerName}
          </Link>
          <span className="shrink-0 text-[12px] tabular text-faint">{c.number}</span>
        </div>
        <p className="truncate text-[12.5px] text-soft">
          {[c.lenderName, c.reference, c.area].filter(Boolean).join(" · ")}
        </p>
        {extra.length > 0 && (
          <p className="flex flex-wrap gap-x-3 text-[12.5px] text-soft">
            {extra.map(([k, v]) => {
              const f = findField(config, k)!;
              return (
                <span key={k}>
                  <span className="text-faint">{f.label}:</span> <FieldText field={f} value={v} plain />
                </span>
              );
            })}
          </p>
        )}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <StageBadge type="case" stage={c.stage} />
        {c.priority && <Badge>{c.priority}</Badge>}
        {c.toVerify && <Badge tone="warning">Payment to verify</Badge>}
        {c.promiseDue && <Badge tone="blue">Promise due</Badge>}
      </div>
      <p className="text-[13.5px] tabular">{formatMoney(c.amountDue)}</p>
      <div className="min-w-0 text-[12.5px] text-soft">
        <p className="truncate">
          {c.assigneeName ? (
            c.assigneeLeft ? (
              <span className="font-semibold text-warning">{c.assigneeName} (left)</span>
            ) : (
              c.assigneeName
            )
          ) : (
            <span className="font-semibold text-warning">Not assigned</span>
          )}
          {c.branchName && <span className="text-faint"> · {c.branchName}</span>}
        </p>
        {(c.nextVisit || c.nextFollowUp) && (
          <p className="truncate">
            {c.nextVisit && (
              <span className={cn(late(c.nextVisit) && "font-semibold text-danger")}>
                Visit {shortDay(c.nextVisit)}
              </span>
            )}
            {c.nextVisit && c.nextFollowUp && " · "}
            {c.nextFollowUp && (
              <span className={cn(late(c.nextFollowUp) && "font-semibold text-danger")}>
                Follow up {shortDay(c.nextFollowUp)}
              </span>
            )}
          </p>
        )}
      </div>
    </li>
  );
}
