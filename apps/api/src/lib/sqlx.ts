import { type AnyColumn, type SQL, sql } from "drizzle-orm";

/** The IST calendar date of a timestamptz column, as YYYY-MM-DD text (SQLite's date(created_at)). */
export const istDate = (col: AnyColumn | SQL) => sql<string>`((${col}) AT TIME ZONE 'Asia/Kolkata')::date`;

/** Case-insensitive "contains" with LIKE wildcards in the term escaped. */
export function ilike(col: AnyColumn | SQL, term: string) {
  const escaped = term.replace(/[\\%_]/g, (m) => `\\${m}`);
  return sql`${col} ILIKE ${`%${escaped}%`}`;
}

/** lower(trim(col)) = lower(trim(value)) */
export function sameText(col: AnyColumn | SQL, value: string) {
  return sql`lower(btrim(${col})) = lower(btrim(${value}))`;
}

export const countInt = () => sql<number>`count(*)::int`;

/**
 * A column of the outer query, for use inside a subquery in a select list. Drizzle writes a column there
 * as a bare name when the query reads one table, so `${users.id}` becomes "id", and inside a subquery
 * that means the *inner* table's id. This always writes "users"."id".
 */
export const outer = (col: AnyColumn) => sql`${col.table}.${sql.identifier(col.name)}`;
