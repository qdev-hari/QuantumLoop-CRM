// Kept in its own module: route validateSearch runs in the main bundle, so it must not import
// the task screens.
export type TaskSearch = { assignee?: string; project?: number; closed?: "0"; task?: number };

/** validateSearch for /tasks and every view under it. */
export function parseTaskSearch(s: Record<string, unknown>): TaskSearch {
  const out: TaskSearch = {};
  const a = s.assignee === undefined || s.assignee === null ? "" : String(s.assignee);
  if (a === "me" || /^\d+$/.test(a)) out.assignee = a;
  const p = Number(s.project);
  if (Number.isInteger(p) && p > 0) out.project = p;
  if (String(s.closed ?? "") === "0") out.closed = "0";
  const t = Number(s.task);
  if (Number.isInteger(t) && t > 0) out.task = t;
  return out;
}
