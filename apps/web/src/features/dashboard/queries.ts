import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { api, call } from "@/lib/api";

// Every key starts with "dashboard": a live change to leads, cases, tasks or attendance refreshes them all.
const fetchSales = () => call(api.dashboard.sales.$get());
export const salesQuery = queryOptions({ queryKey: ["dashboard", "sales"], queryFn: fetchSales });
export type Sales = Awaited<ReturnType<typeof fetchSales>>;

export const layoutQuery = queryOptions({
  queryKey: ["dashboard", "layout"],
  queryFn: () => call(api.dashboard.layout.$get()),
});
export const dashboardRolesQuery = queryOptions({
  queryKey: ["dashboard", "roles"],
  queryFn: () => call(api.dashboard.roles.$get()),
});
export const roleLayoutQuery = (id: number) =>
  queryOptions({
    queryKey: ["dashboard", "roles", id],
    queryFn: () => call(api.dashboard.roles[":id"].$get({ param: { id: String(id) } })),
  });

export type DashboardFilters = {
  day?: string;
  place?: string;
  person?: string;
  lender?: number;
  priority?: string;
};
/** Filters as a query string object, leaving out the ones not set. */
export const asQuery = (f: Record<string, string | number | undefined>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(f)
      .filter(([, v]) => v)
      .map(([k, v]) => [k, String(v)]),
  );

const fetchNumbers = (keys: string[], f: DashboardFilters) =>
  call(api.dashboard.numbers.$get({ query: { keys: keys.join(","), ...asQuery(f) } }));
export const numbersQuery = (keys: string[], f: DashboardFilters) =>
  queryOptions({
    queryKey: ["dashboard", "numbers", [...keys].sort().join(), f],
    queryFn: () => fetchNumbers(keys, f),
    placeholderData: keepPreviousData,
  });
export type Figure = Awaited<ReturnType<typeof fetchNumbers>>["figures"][string];

const fetchRecovery = (f: DashboardFilters) => call(api.dashboard.recovery.$get({ query: asQuery(f) }));
export const recoveryQuery = (f: DashboardFilters) =>
  queryOptions({
    queryKey: ["dashboard", "recovery", f],
    queryFn: () => fetchRecovery(f),
    placeholderData: keepPreviousData,
  });
export type Recovery = Awaited<ReturnType<typeof fetchRecovery>>;

export const filterOptionsQuery = queryOptions({
  queryKey: ["dashboard", "filters"],
  queryFn: () => call(api.dashboard.filters.$get()),
  staleTime: 5 * 60_000,
});
