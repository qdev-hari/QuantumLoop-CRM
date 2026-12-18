// The filters shared by the dashboard and the reports: a branch or region, a person or a manager's team,
// a lender and a priority. They only ever narrow what someone already sees.
import { type ModuleKey, seesOthers } from "@crm/shared/access";
import { isIsoDate } from "@crm/shared/time";
import { and, asc, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../../db/client";
import {
  branches,
  type caseFollowups,
  cases,
  type caseVisits,
  lenders,
  users,
  type workTasks,
} from "../../db/schema";
import type { CurrentUser, Viewer } from "../../lib/context";
import { both, type Ids, peopleIn, seenIn } from "../../lib/scope";

const id = z.coerce.number().int().positive().optional().catch(undefined);
export const filterFields = {
  /** "b:3" for a branch, "r:Krishna" for a region. */
  place: z.string().max(140).optional(),
  /** "7" for a person, "team:7" for everyone reporting to them, however deep. */
  person: z.string().max(20).optional(),
  lender: id,
  priority: z.string().max(120).optional(),
};
export type FilterInput = { place?: string; person?: string; lender?: number; priority?: string };

export type Filters = {
  /** Null: not filtered by branch. */
  branchIds: number[] | null;
  /** The people chosen by name or team. Null: not filtered by person. */
  chosen: Ids;
  /** Chosen people, and people of the chosen branches. Null: everyone they may see. */
  people: Ids;
  lender: number | null;
  priority: string | null;
};

export async function readFilters(q: FilterInput): Promise<Filters> {
  let branchIds: number[] | null = null;
  if (q.place?.startsWith("b:")) branchIds = [Number(q.place.slice(2)) || 0];
  else if (q.place?.startsWith("r:"))
    branchIds = (
      await db
        .select({ id: branches.id })
        .from(branches)
        .where(sql`lower(${branches.region}) = ${q.place.slice(2).toLowerCase()}`)
    ).map((b) => b.id);

  let chosen: Ids = null;
  const person = /^(team:)?(\d{1,9})$/.exec(q.person ?? "");
  if (person?.[1]) {
    // Everyone under them. Their reach is not used: this follows reporting lines only.
    const lead = { id: Number(person[2]), role: "telecaller", grants: { see: {}, can: {} }, branchIds: [] };
    const rows = await db.execute<{ id: number }>(peopleIn(lead as Viewer, "team")!);
    chosen = new Set(rows.map((r) => r.id));
  } else if (person) chosen = new Set([Number(person[2])]);

  let placed: Ids = null;
  if (branchIds)
    placed = new Set(
      branchIds.length
        ? (await db.select({ id: users.id }).from(users).where(inArray(users.branchId, branchIds))).map(
            (u) => u.id,
          )
        : [],
    );
  return {
    branchIds,
    chosen,
    people: both(chosen, placed),
    lender: q.lender ?? null,
    priority: q.priority || null,
  };
}

const listOf = (ids: Iterable<number>) => {
  const all = [...ids];
  return all.length
    ? sql`(${sql.join(
        all.map((n) => sql`${n}`),
        sql`, `,
      )})`
    : sql`(NULL)`;
};
type Column =
  | typeof cases.assigneeId
  | typeof caseVisits.assigneeId
  | typeof caseFollowups.ownerId
  | typeof users.id
  | typeof workTasks.createdBy;
export const isOneOf = (column: Column, ids: Ids): SQL =>
  ids === null ? sql`true` : sql`${column} IN ${listOf(ids)}`;

/** Conditions on cases. `person`: whose column the person filter is about. */
export const caseMatches = (f: Filters, person: Column): SQL =>
  and(
    f.branchIds ? sql`${cases.branchId} IN ${listOf(f.branchIds)}` : undefined,
    isOneOf(person, f.chosen),
    f.lender ? eq(cases.lenderId, f.lender) : undefined,
    f.priority ? eq(cases.priority, f.priority) : undefined,
  ) ?? sql`true`;

/** What someone may filter by: the branches, people and lenders within their reach. */
export async function filterOptions(me: CurrentUser) {
  const modules = (["cases", "attendance", "tasks"] as ModuleKey[]).filter((m) => seesOthers(me.grants, m));
  let seen: Ids = new Set<number>([me.id]);
  for (const m of modules) {
    const ids = await seenIn(me, m);
    seen = ids === null || seen === null ? null : new Set([...seen, ...ids]);
  }
  const everyone = await db
    .select({ id: users.id, name: users.name, branchId: users.branchId, reportsTo: users.reportsTo })
    .from(users)
    .where(isNull(users.deactivatedAt))
    .orderBy(asc(users.name));
  const people = everyone.filter((p) => seen === null || seen.has(p.id));
  const leads = new Set(everyone.map((p) => p.reportsTo));
  const used = new Set([...people.map((p) => p.branchId), ...me.branchIds]);
  const places = (
    await db.select().from(branches).where(isNull(branches.closedAt)).orderBy(asc(branches.name))
  ).filter((b) => seen === null || used.has(b.id));
  const regions = [...new Set(places.map((b) => b.region.trim()).filter(Boolean))];
  return {
    people: people.map((p) => ({ id: p.id, name: p.name })),
    teams: people.filter((p) => leads.has(p.id)).map((p) => ({ id: p.id, name: p.name })),
    branches: places.map((b) => ({ id: b.id, name: b.name })),
    // A region of one branch says nothing more than the branch.
    regions: regions.filter((r) => places.filter((b) => b.region.trim() === r).length > 1),
    lenders: me.modules.includes("cases")
      ? await db.select({ id: lenders.id, name: lenders.name }).from(lenders).orderBy(asc(lenders.name))
      : [],
  };
}

export const day = z.string().refine(isIsoDate, "Choose a day.").optional().catch(undefined);
