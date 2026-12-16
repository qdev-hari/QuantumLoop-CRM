import { isModuleKey, type ModuleKey, presetFor } from "@crm/shared/access";
import type { Role } from "@crm/shared/enums";
import { currentTenant } from "../tenancy/context";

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
