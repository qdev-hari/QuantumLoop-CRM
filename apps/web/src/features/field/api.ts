import { queryOptions } from "@tanstack/react-query";
import { api, call } from "@/lib/api";

export type VisitsSearch = { status?: string; session?: number };

const fetchVisits = (search: VisitsSearch) =>
  call(
    api.field.visits.$get({
      query: { status: search.status ?? "", session: search.session ? String(search.session) : "" },
    }),
  );

export const visitsQuery = (search: VisitsSearch) =>
  queryOptions({
    // Status filtering happens on the client so switching animates without a round trip.
    queryKey: ["field", "visits", { session: search.session ?? null }],
    queryFn: () => fetchVisits({ session: search.session }),
  });

export type VisitsData = Awaited<ReturnType<typeof fetchVisits>>;
export type VisitItem = VisitsData["items"][number];
export type WorkSession = NonNullable<VisitsData["sessionToday"]>;
export type SessionRow = VisitsData["sessions"][number];

const fetchVisit = (id: number) => call(api.field.visits[":id"].$get({ param: { id: String(id) } }));

export const visitQuery = (id: number) =>
  queryOptions({ queryKey: ["field", "visit", id], queryFn: () => fetchVisit(id) });

export type VisitDetail = Awaited<ReturnType<typeof fetchVisit>>;
export type Visit = VisitDetail["visit"];
export type VisitPhoto = VisitDetail["photos"][number];

const fetchOptions = () => call(api.field.options.$get());

export const optionsQuery = queryOptions({ queryKey: ["field", "options"], queryFn: fetchOptions });

export type FieldOptions = Awaited<ReturnType<typeof fetchOptions>>;

export const photoUrl = (id: number) => `/api/field/photos/${id}`;
