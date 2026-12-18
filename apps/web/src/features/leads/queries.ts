import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { api, call } from "@/lib/api";

export type LeadFilters = {
  stage?: string;
  q?: string;
  tag?: string;
  interest?: string;
  mine?: boolean;
  where?: Record<string, string>;
};

export const PAGE_SIZE = 50;

const fetchLeadPage = (f: LeadFilters, page: number) =>
  call(
    api.leads.$get({
      query: {
        ...(f.stage ? { stage: f.stage } : {}),
        ...(f.q ? { q: f.q } : {}),
        ...(f.tag ? { tag: f.tag } : {}),
        ...(f.interest ? { interest: f.interest } : {}),
        ...(f.mine ? { mine: "1" } : {}),
        ...(f.where && Object.keys(f.where).length ? { where: JSON.stringify(f.where) } : {}),
        page: String(page),
        pageSize: String(PAGE_SIZE),
      },
    }),
  );
export type LeadPage = Awaited<ReturnType<typeof fetchLeadPage>>;
export type LeadRow = LeadPage["items"][number];

export const leadsListQuery = (f: LeadFilters) =>
  infiniteQueryOptions({
    queryKey: ["leads", "list", f],
    queryFn: ({ pageParam }) => fetchLeadPage(f, pageParam),
    initialPageParam: 1,
    getNextPageParam: (last: LeadPage) =>
      last.page * last.pageSize < last.total ? last.page + 1 : undefined,
  });

const fetchKanban = () => call(api.leads.$get({ query: { view: "kanban" } }));
export type KanbanData = Awaited<ReturnType<typeof fetchKanban>>;
export const kanbanQuery = queryOptions({ queryKey: ["leads", "kanban"], queryFn: fetchKanban });

const fetchLead = (id: number) => call(api.leads[":id"].$get({ param: { id: String(id) } }));
export type LeadDetail = Awaited<ReturnType<typeof fetchLead>>;
export type Lead = LeadDetail["lead"];
export const leadQuery = (id: number) =>
  queryOptions({ queryKey: ["lead", id], queryFn: () => fetchLead(id) });

/** Keys every lead mutation refreshes. */
export const leadKeys = (id?: number) => [["leads"], ["dashboard"], ...(id ? [["lead", id]] : [])] as const;

/** The editable fields of a lead, in the shape PATCH /api/leads/:id expects (blanks included). */
export function leadFields(l: Lead) {
  const s = (v: string | null | undefined) => v ?? "";
  return {
    tags: s(l.tags),
    followUpDate: s(l.followUpDate),
    industry: s(l.industry),
    designation: s(l.designation),
    alternatePhone: s(l.alternatePhone),
    websiteStatus: s(l.websiteStatus),
    websiteUrl: s(l.websiteUrl),
    websiteQuality: s(l.websiteQuality),
    googlePresence: s(l.googlePresence),
    socialPresence: s(l.socialPresence),
    servicesRequired: [...(l.servicesRequired ?? [])],
    otherServiceDescription: s(l.otherServiceDescription),
    decisionMaker: s(l.decisionMaker),
    interestLevel: s(l.interestLevel),
    priority: s(l.priority),
    budgetRange: s(l.budgetRange),
    estimatedProjectValue: s(l.estimatedProjectValue),
    expectedTimeline: s(l.expectedTimeline),
    qualificationNotes: s(l.qualificationNotes),
    requirementNotes: s(l.requirementNotes),
    internalNotes: s(l.internalNotes),
    custom: { ...l.custom } as Record<string, unknown>,
  };
}
export type LeadFieldValues = ReturnType<typeof leadFields>;

export const EMPTY_LEAD_FIELDS: LeadFieldValues = {
  tags: "",
  followUpDate: "",
  industry: "",
  designation: "",
  alternatePhone: "",
  websiteStatus: "",
  websiteUrl: "",
  websiteQuality: "",
  googlePresence: "",
  socialPresence: "",
  servicesRequired: [],
  otherServiceDescription: "",
  decisionMaker: "",
  interestLevel: "",
  priority: "",
  budgetRange: "",
  estimatedProjectValue: "",
  expectedTimeline: "",
  qualificationNotes: "",
  requirementNotes: "",
  internalNotes: "",
  custom: {},
};

/** Update one lead's stage inside the kanban cache. */
export const setKanbanStage =
  (id: number, stage: string) =>
  (old: KanbanData): KanbanData => ({
    ...old,
    items: old.items.map((l) => (l.id === id ? { ...l, stage } : l)),
  });

/** Update one lead row inside every cached list page. */
export const patchListRows =
  (id: number, patch: Partial<LeadRow>) => (old: { pages: LeadPage[]; pageParams: unknown[] }) => ({
    ...old,
    pages: old.pages.map((p) => ({
      ...p,
      items: p.items.map((l) => (l.id === id ? { ...l, ...patch } : l)),
    })),
  });
