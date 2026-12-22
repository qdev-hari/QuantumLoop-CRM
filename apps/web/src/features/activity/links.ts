// Where an activity log entry leads: the record it is about, when the viewer has that module.
import type { ModuleKey } from "@crm/shared/access";

type Link = {
  to: "/cases/$id" | "/tasks/$id" | "/profile/$id" | "/leads/$id" | "/projects/$id";
  params: { id: string };
};

const PLACES: Record<string, [to: Link["to"], module: ModuleKey | null]> = {
  case: ["/cases/$id", "cases"],
  task: ["/tasks/$id", "tasks"],
  user: ["/profile/$id", null],
  auth: ["/profile/$id", null],
  lead: ["/leads/$id", "leads"],
  project: ["/projects/$id", "projects"],
};

export function entityLink(
  type: string | null,
  id: number | null,
  modules: readonly ModuleKey[],
): Link | null {
  const place = type ? PLACES[type] : undefined;
  if (!place || !id || (place[1] && !modules.includes(place[1]))) return null;
  return { to: place[0], params: { id: String(id) } };
}
