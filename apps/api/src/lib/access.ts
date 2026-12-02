import { isModuleKey, type ModuleKey, presetFor } from "@crm/shared/access";
import type { Role } from "@crm/shared/enums";

/** What someone can open, from the roles they hold: the union of the roles' modules. */
export function accessOf(
  legacy: Role,
  held: Array<{ name: string; modules: string[] }>,
): { modules: ModuleKey[]; roleNames: string[] } {
  // Nobody has given this person roles yet: they hold the preset matching their original role.
  const source = held.length ? held : [presetFor(legacy)];
  const modules = new Set<string>(source.flatMap((r) => r.modules));
  return { modules: [...modules].filter(isModuleKey), roleNames: source.map((r) => r.name) };
}
