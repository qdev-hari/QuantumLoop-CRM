import {
  type Grants,
  grantsOf,
  isModuleKey,
  type ModuleKey,
  presetFor,
  type RoleAccess,
  worksCases,
} from "@crm/shared/access";
import type { Role } from "@crm/shared/enums";
import { currentTenant } from "../tenancy/context";

export type HeldRole = RoleAccess & { name: string };

/** What someone can open: the union of their roles' modules, within what their company has. */
export function accessOf(
  legacy: Role,
  held: Array<{ name: string; modules: string[] }>,
): { modules: ModuleKey[]; roleNames: string[] } {
  // Nobody has given this person roles yet: they hold the preset matching their original role.
  const source = held.length ? held : [presetFor(legacy)];
  const modules = new Set<string>(source.flatMap((r) => r.modules));
  const company = currentTenant().modules;
  return {
    modules: [...modules].filter(isModuleKey).filter((m) => company.includes(m)),
    roleNames: source.map((r) => r.name),
  };
}

/** How far their roles reach (packages/shared/src/access.ts). */
export const heldGrants = (legacy: Role, held: RoleAccess[]): Grants =>
  grantsOf(held.length ? held : [presetFor(legacy)], currentTenant().modules);

/** Can they be given cases (D2), with the same fallback to the preset as `heldGrants`. */
export const heldWorksCases = (legacy: Role, held: RoleAccess[]): boolean =>
  worksCases(held.length ? held : [presetFor(legacy)], currentTenant().modules);
