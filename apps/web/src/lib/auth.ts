import { type ModuleKey, type PermissionKey, seesOthers } from "@crm/shared/access";
import type { Role } from "@crm/shared/enums";
import { queryOptions, useSuspenseQuery } from "@tanstack/react-query";
import { api, call } from "./api";

const fetchMe = () => call(api.auth.me.$get());

export const meQuery = queryOptions({ queryKey: ["me"], queryFn: fetchMe, staleTime: 5 * 60_000 });

export type Me = NonNullable<Awaited<ReturnType<typeof fetchMe>>["user"]>;

/** The signed-in user. Only use under the authenticated layout. */
export function useMe(): Me {
  const { data } = useSuspenseQuery(meQuery);
  if (!data.user) throw new Error("useMe outside an authenticated route");
  return data.user;
}

/** The company this address belongs to. */
export function useCompany() {
  return useSuspenseQuery(meQuery).data.company;
}

export const isManager = (u: { role: Role } | null | undefined) => u?.role === "manager";
export const isFieldOrManager = (u: { role: Role } | null | undefined) =>
  u?.role === "manager" || u?.role === "field_sales";

/** May they do this for anyone at all? The server decides for whom. */
export const can = (u: Pick<Me, "grants"> | null | undefined, permission: PermissionKey) =>
  Boolean(u?.grants.can[permission]);
/** Does this module show them anyone besides themself? */
export const oversees = (u: Pick<Me, "grants"> | null | undefined, module: ModuleKey) =>
  Boolean(u && seesOthers(u.grants, module));
