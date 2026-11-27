import {
  infiniteQueryOptions,
  keepPreviousData,
  queryOptions,
  useInfiniteQuery,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { ScrollText, X } from "lucide-react";
import { useMemo } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { AnimatedList, ListItem } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Avatar, Badge, EmptyState, Panel, Skeleton } from "@/components/ui/display";
import { Input, Select } from "@/components/ui/field";
import { api, call } from "@/lib/api";
import { cn, formatDateTime, num } from "@/lib/utils";

export type ActivityFilters = { user?: string; action?: string; date?: string };

const fetchFilters = () => call(api.activity.filters.$get());
export const activityFiltersQuery = queryOptions({ queryKey: ["activity-filters"], queryFn: fetchFilters });

const fetchPage = (f: ActivityFilters, page: number) =>
  call(
    api.activity.$get({
      query: {
        ...(f.user ? { user: f.user } : {}),
        ...(f.action ? { action: f.action } : {}),
        ...(f.date ? { date: f.date } : {}),
        page: String(page),
        pageSize: "50",
      },
    }),
  );
type ActivityPage = Awaited<ReturnType<typeof fetchPage>>;

export const activityQuery = (f: ActivityFilters) =>
  infiniteQueryOptions({
    queryKey: ["activity", f],
    queryFn: ({ pageParam }) => fetchPage(f, pageParam),
    initialPageParam: 1,
    getNextPageParam: (last: ActivityPage) =>
      last.page * last.pageSize < last.total ? last.page + 1 : undefined,
  });

const GRID =
  "lg:grid lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1.1fr)_minmax(0,1.6fr)_minmax(0,2fr)] lg:items-center lg:gap-4";

export function ActivityPage() {
  const search = useSearch({ from: "/_app/activity-logs" });
  const navigate = useNavigate({ from: "/activity-logs" });
  const { data: filters } = useSuspenseQuery(activityFiltersQuery);
  const f: ActivityFilters = { user: search.user, action: search.action, date: search.date };
  const query = useInfiniteQuery({ ...activityQuery(f), placeholderData: keepPreviousData });
  const rows = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);
  const total = query.data?.pages[0]?.total;
  const filtered = !!(search.user || search.action || search.date);
  const setFilter = (patch: ActivityFilters) =>
    navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });

  return (
    <>
      <PageHeader
        title="Activity logs"
        subtitle={
          total === undefined
            ? "Every login, lead, company, contact and invoice change across the team."
            : `${num.format(total)} ${total === 1 ? "entry" : "entries"}${filtered ? " match these filters" : ""}.`
        }
      />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-2 sm:grid-cols-[repeat(3,minmax(0,1fr))] lg:grid-cols-[repeat(3,minmax(0,14rem))_auto]">
        <Select
          aria-label="Filter by user"
          value={search.user ?? ""}
          onChange={(e) => setFilter({ user: e.target.value || undefined })}
          placeholder="All users"
          options={filters.users.map((u) => ({ value: String(u.id), label: u.name }))}
        />
        <Select
          aria-label="Filter by action"
          value={search.action ?? ""}
          onChange={(e) => setFilter({ action: e.target.value || undefined })}
          placeholder="All actions"
          options={filters.actions}
        />
        <Input
          aria-label="Filter by date"
          type="date"
          value={search.date ?? ""}
          onChange={(e) => setFilter({ date: e.target.value || undefined })}
        />
        {filtered && (
          <Button
            variant="ghost"
            className="justify-self-start"
            onClick={() => navigate({ search: {}, replace: true })}
          >
            <X /> Clear
          </Button>
        )}
      </div>

      <Panel className="mt-4 overflow-hidden">
        <div
          className={cn("hidden border-b border-line px-4 py-2.5 text-[12px] font-semibold text-faint", GRID)}
          aria-hidden
        >
          <span>Time</span>
          <span>User</span>
          <span>Action</span>
          <span>Entity</span>
          <span>Details</span>
        </div>
        {query.isPending ? (
          <ul aria-label="Loading activity" className="divide-y divide-line">
            {Array.from({ length: 10 }, (_, i) => (
              <li key={i} className="flex items-center gap-3 px-4 py-3.5">
                <Skeleton className="h-3.5 w-32" />
                <Skeleton className="h-3.5 w-24" />
                <Skeleton className="h-3.5 flex-1" />
              </li>
            ))}
          </ul>
        ) : rows.length === 0 ? (
          <EmptyState
            icon={<ScrollText />}
            title={filtered ? "No activity matches these filters" : "No activity recorded yet"}
          />
        ) : (
          <div className={cn("transition-opacity duration-200", query.isPlaceholderData && "opacity-60")}>
            <AnimatedList className="divide-y divide-line">
              {rows.map((a) => (
                <ListItem key={a.id} className="px-4 py-3 text-[13.5px] lg:py-2.5">
                  <div className={cn("hidden", GRID)}>
                    <time dateTime={a.createdAt} className="tabular text-soft">
                      {formatDateTime(a.createdAt)}
                    </time>
                    <span className="flex min-w-0 items-center gap-2">
                      <Avatar name={a.userName ?? "System"} id={a.userId} size="xs" />
                      <span className="truncate">{a.userName || "System"}</span>
                    </span>
                    <span className="min-w-0">
                      <Badge tone="accent">{a.action}</Badge>
                    </span>
                    <span className="min-w-0 truncate text-soft">
                      {a.entityType}
                      {a.entityLabel ? ` · ${a.entityLabel}` : ""}
                    </span>
                    <span className="min-w-0 break-words text-soft">{a.details || "—"}</span>
                  </div>
                  <div className="flex min-w-0 gap-3 lg:hidden">
                    <Avatar name={a.userName ?? "System"} id={a.userId} size="sm" className="mt-0.5" />
                    <div className="min-w-0 flex-1">
                      <p className="min-w-0 break-words">
                        <strong className="font-semibold">{a.userName || "System"}</strong>{" "}
                        <span className="text-soft">·</span>{" "}
                        <span className="font-semibold text-accent">{a.action}</span>
                      </p>
                      <p className="min-w-0 truncate text-[13px] text-soft">
                        {a.entityType}
                        {a.entityLabel ? ` · ${a.entityLabel}` : ""}
                      </p>
                      {a.details && <p className="min-w-0 break-words text-[13px] text-soft">{a.details}</p>}
                      <time dateTime={a.createdAt} className="tabular text-[12px] text-faint">
                        {formatDateTime(a.createdAt)}
                      </time>
                    </div>
                  </div>
                </ListItem>
              ))}
            </AnimatedList>
            {query.hasNextPage && (
              <div className="flex justify-center border-t border-line p-3">
                <Button
                  variant="secondary"
                  loading={query.isFetchingNextPage}
                  onClick={() => query.fetchNextPage()}
                >
                  Load more
                </Button>
              </div>
            )}
          </div>
        )}
      </Panel>
    </>
  );
}
