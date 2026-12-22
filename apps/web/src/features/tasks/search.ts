// Kept in its own module: route validateSearch runs in the main bundle, so it must not import
// the task screens.
export const WHENS = ["today", "upcoming", "overdue", "completed"] as const;
export type When = (typeof WHENS)[number];
export type TaskSearch = { assignee?: string; project?: number; closed?: "1"; task?: number; when?: When };

/** validateSearch for /tasks and every view under it. */
export function parseTaskSearch(s: Record<string, unknown>): TaskSearch {
  const out: TaskSearch = {};
  const a = s.assignee === undefined || s.assignee === null ? "" : String(s.assignee);
  if (a === "me" || /^\d+$/.test(a)) out.assignee = a;
  const p = Number(s.project);
  if (Number.isInteger(p) && p > 0) out.project = p;
  // Finished tasks are hidden unless asked for.
  if (String(s.closed ?? "") === "1") out.closed = "1";
  const t = Number(s.task);
  if (Number.isInteger(t) && t > 0) out.task = t;
  if ((WHENS as readonly unknown[]).includes(s.when)) out.when = s.when as When;
  return out;
}
