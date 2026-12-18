// Who may see a lead (SPEC 5.1, app.py L792). One function, reused by the lead list, kanban,
// detail, every lead action, export, dashboard, search and the company page.
import { type SQL, sql } from "drizzle-orm";
import { fieldVisits, leadShares, leads, users } from "../../db/schema";
import type { Viewer } from "../../lib/context";
import { peopleIn } from "../../lib/scope";

export function visibleLeads(user: Viewer): SQL {
  const owner = sql`${leads.ownerId} = ${user.id}`;
  const shared = sql`${leads.id} IN (SELECT ${leadShares.leadId} FROM ${leadShares} WHERE ${leadShares.userId} = ${user.id})`;
  if (user.role === "manager") {
    // Own leads, every non-manager's leads, unassigned leads, and leads shared with them.
    // Another manager's leads stay private unless shared.
    return sql`(${owner} OR ${leads.ownerId} IN (SELECT ${users.id} FROM ${users} WHERE ${users.role} IN ('telecaller','field_sales')) OR ${leads.ownerId} IS NULL OR ${shared})`;
  }
  // Leads of the people their role reaches. Unassigned leads stay with managers.
  const reach = user.grants.see.leads ?? "own";
  const people = peopleIn(user, reach);
  const theirs =
    reach === "own"
      ? sql``
      : people
        ? sql` OR ${leads.ownerId} IN ${people}`
        : sql` OR ${leads.ownerId} IS NOT NULL`;
  if (user.role === "field_sales") {
    return sql`(${owner}${theirs} OR ${shared} OR ${leads.id} IN (SELECT ${fieldVisits.leadId} FROM ${fieldVisits} WHERE ${fieldVisits.assignedTo} = ${user.id} AND ${fieldVisits.leadId} IS NOT NULL))`;
  }
  return sql`(${owner}${theirs} OR ${shared})`;
}
