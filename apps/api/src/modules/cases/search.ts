import { type SQL, sql } from "drizzle-orm";
import { borrowers, cases } from "../../db/schema";
import { ilike } from "../../lib/sqlx";

/** By borrower, area, bank reference, part of a phone number, or the case's own number. */
export function caseMatchesText(term: string): SQL {
  const number = /^c-?0*(\d{1,9})$/i.exec(term)?.[1];
  const digits = term.replace(/\D/g, "");
  return sql`(${ilike(borrowers.name, term)} OR ${ilike(cases.reference, term)} OR ${ilike(borrowers.area, term)}
    ${digits.length >= 4 ? sql`OR regexp_replace(coalesce(${borrowers.phone}, ''), '\\D', '', 'g') LIKE ${`%${digits}%`}` : sql``}
    ${number ? sql`OR ${cases.id} = ${Number(number)}` : sql``})`;
}
