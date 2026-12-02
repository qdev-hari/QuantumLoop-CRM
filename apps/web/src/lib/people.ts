import { timeAgo } from "@crm/shared/time";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { api, call } from "./api";

const fetchDirectory = () => call(api.users.directory.$get());

export const DIRECTORY_KEY = ["directory"] as const;
/** Active employees with their picture and whether they are online. Loaded once by the app shell. */
export const directoryQuery = queryOptions({
  queryKey: DIRECTORY_KEY,
  queryFn: fetchDirectory,
  staleTime: 5 * 60_000,
});

export type Directory = Awaited<ReturnType<typeof fetchDirectory>>;
export type Person = Directory["users"][number];

/**
 * An employee from the directory already in the cache. It never starts a request of its own, so
 * it is safe in any component, signed in or not.
 */
export function usePerson(id: number | null | undefined): Person | undefined {
  const { data } = useQuery({ ...directoryQuery, enabled: false });
  return id ? data?.users.find((u) => u.id === id) : undefined;
}

export const avatarUrl = (id: number, file: string) => `/api/profiles/${id}/avatar/${file}`;

export function presenceLabel(p: { online: boolean; lastSeenAt: string | null } | undefined) {
  if (!p) return null;
  if (p.online) return "Online";
  return p.lastSeenAt ? `Last seen ${timeAgo(p.lastSeenAt)}` : null;
}
