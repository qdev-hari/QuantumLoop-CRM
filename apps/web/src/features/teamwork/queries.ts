import { queryOptions } from "@tanstack/react-query";
import { api, call } from "@/lib/api";

// Every key starts with "team-work": the server's live "invalidate team-work" refreshes them all,
// and so do task and attendance changes (lib/realtime.ts).
const fetchBoard = () => call(api["team-work"].board.$get());
export const boardQuery = queryOptions({
  queryKey: ["team-work", "board"],
  queryFn: fetchBoard,
  // Elapsed times and "idle" move on even when nothing is pushed.
  refetchInterval: 60_000,
});
export type BoardPerson = Awaited<ReturnType<typeof fetchBoard>>["people"][number];

export const statusQuery = queryOptions({
  queryKey: ["team-work", "status"],
  queryFn: () => call(api["team-work"].status.$get()),
});

const fetchDay = (date: string, userId?: number) =>
  call(api["team-work"].day.$get({ query: { date, ...(userId ? { userId: String(userId) } : {}) } }));
export const dayQuery = (date: string, userId?: number) =>
  queryOptions({
    queryKey: ["team-work", "day", date, userId ?? "me"],
    queryFn: () => fetchDay(date, userId),
  });
export type DaySummary = Awaited<ReturnType<typeof fetchDay>>;

export const digestQuery = (date: string) =>
  queryOptions({
    queryKey: ["team-work", "digest", date],
    queryFn: () => call(api["team-work"].digest.$get({ query: { date } })),
  });

export const projectHoursQuery = (from: string, to: string, projectId?: number) =>
  queryOptions({
    queryKey: ["team-work", "projects", from, to, projectId ?? "all"],
    queryFn: () =>
      call(
        api["team-work"].projects.$get({
          query: { from, to, ...(projectId ? { projectId: String(projectId) } : {}) },
        }),
      ),
  });

export function hours(seconds: number) {
  if (!seconds) return "0m";
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  return h ? (m ? `${h}h ${m}m` : `${h}h`) : `${m}m`;
}

export function clock(at: string | Date | null | undefined) {
  if (!at) return "";
  return new Date(at).toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Kolkata",
  });
}
