// Every key starts with "cases": the server's live "invalidate cases" refreshes them all.
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { api, call } from "@/lib/api";

export const caseOptionsQuery = queryOptions({
  queryKey: ["cases", "options"],
  queryFn: () => call(api.cases.options.$get()),
});

export type CaseFilters = {
  stage?: string;
  q?: string;
  lender?: number;
  branch?: number;
  assignee?: string;
  priority?: string;
  money?: "verify" | "promises";
  where?: Record<string, string>;
  page?: number;
};
const fetchCases = (f: CaseFilters) =>
  call(
    api.cases.$get({
      query: {
        ...(f.stage ? { stage: f.stage } : {}),
        ...(f.q ? { q: f.q } : {}),
        ...(f.lender ? { lender: String(f.lender) } : {}),
        ...(f.branch ? { branch: String(f.branch) } : {}),
        ...(f.assignee ? { assignee: f.assignee } : {}),
        ...(f.priority ? { priority: f.priority } : {}),
        ...(f.money ? { money: f.money } : {}),
        ...(f.where ? { where: JSON.stringify(f.where) } : {}),
        page: String(f.page ?? 1),
      },
    }),
  );
export type CaseRow = Awaited<ReturnType<typeof fetchCases>>["items"][number];
export const casesQuery = (f: CaseFilters) =>
  queryOptions({
    queryKey: ["cases", "list", f],
    queryFn: () => fetchCases(f),
    placeholderData: keepPreviousData,
  });

const fetchCase = (id: number) => call(api.cases[":id"].$get({ param: { id: String(id) } }));
export type CaseDetail = Awaited<ReturnType<typeof fetchCase>>;
export const caseQuery = (id: number) =>
  queryOptions({ queryKey: ["cases", "one", id], queryFn: () => fetchCase(id) });

export type VisitView = "today" | "upcoming" | "overdue" | "done";
export const visitsQuery = (view: VisitView) =>
  queryOptions({
    queryKey: ["cases", "visits", view],
    queryFn: () => call(api.cases.visits.$get({ query: { view } })),
  });

const fetchVisit = (id: number) => call(api.cases.visits[":id"].$get({ param: { id: String(id) } }));
export type VisitDetail = Awaited<ReturnType<typeof fetchVisit>>;
export const visitQuery = (id: number) =>
  queryOptions({ queryKey: ["cases", "visit", id], queryFn: () => fetchVisit(id) });

export type FollowUpView = "due" | "upcoming" | "done";
export const followUpsQuery = (view: FollowUpView) =>
  queryOptions({
    queryKey: ["cases", "followups", view],
    queryFn: () => call(api.cases.followups.$get({ query: { view } })),
  });
