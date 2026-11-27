import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { api, call } from "@/lib/api";

export type CompanyFilters = { status?: string; q?: string };
const PAGE_SIZE = 50;

const fetchCompanyPage = (f: CompanyFilters, page: number) =>
  call(
    api.companies.$get({
      query: {
        ...(f.status ? { status: f.status } : {}),
        ...(f.q ? { q: f.q } : {}),
        page: String(page),
        pageSize: String(PAGE_SIZE),
      },
    }),
  );
export type CompanyPage = Awaited<ReturnType<typeof fetchCompanyPage>>;
export type CompanyRow = CompanyPage["items"][number];

export const companiesListQuery = (f: CompanyFilters) =>
  infiniteQueryOptions({
    queryKey: ["companies", "list", f],
    queryFn: ({ pageParam }) => fetchCompanyPage(f, pageParam),
    initialPageParam: 1,
    getNextPageParam: (last: CompanyPage) =>
      last.page * last.pageSize < last.total ? last.page + 1 : undefined,
  });

const fetchCompany = (id: number) => call(api.companies[":id"].$get({ param: { id: String(id) } }));
export type CompanyDetail = Awaited<ReturnType<typeof fetchCompany>>;
export type Company = CompanyDetail["company"];
export const companyQuery = (id: number) =>
  queryOptions({ queryKey: ["company", id], queryFn: () => fetchCompany(id) });

const fetchSuggest = (q: string) => call(api.companies.suggest.$get({ query: { q } }));
export type CompanyMatch = Awaited<ReturnType<typeof fetchSuggest>>["matches"][number];
export const suggestQuery = (q: string) =>
  queryOptions({ queryKey: ["companies", "suggest", q], queryFn: () => fetchSuggest(q), staleTime: 15_000 });

const fetchCompanyContacts = (id: number) =>
  call(api.companies[":id"].contacts.$get({ param: { id: String(id) } }));
export type CompanyContactOption = Awaited<ReturnType<typeof fetchCompanyContacts>>["contacts"][number];
export const companyContactsQuery = (id: number) =>
  queryOptions({ queryKey: ["companies", "contacts", id], queryFn: () => fetchCompanyContacts(id) });

const fetchDirectory = () => call(api.users.directory.$get());
export const directoryQuery = queryOptions({
  queryKey: ["directory"],
  queryFn: fetchDirectory,
  staleTime: 5 * 60_000,
});

export const STATUS_TONES: Record<string, "accent" | "success" | "neutral"> = {
  Prospect: "accent",
  Customer: "success",
  Inactive: "neutral",
};
