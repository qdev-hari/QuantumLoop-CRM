import { type AnyColumn, type SQL, sql } from "drizzle-orm";
import { borrowers, cases } from "../../db/schema";
import { ilike } from "../../lib/sqlx";

const digitsOf = (col: AnyColumn) => sql`regexp_replace(coalesce(${col}, ''), '\\D', '', 'g')`;

/**
 * By borrower (each word, in any order), area, address, guarantor, bank reference, part of any phone
 * number, the whole loan account, or the case's own number with or without its "C-".
 */
export function caseMatchesText(term: string): SQL {
  const number = /^(?:c-?)?0*(\d{1,9})$/i.exec(term)?.[1];
  const digits = term.replace(/\D/g, "");
  const words = term.split(/\s+/).filter(Boolean);
  const name =
    words.length > 1
      ? sql.join(
          words.map((w) => ilike(borrowers.name, w)),
          sql` AND `,
        )
      : ilike(borrowers.name, term);
  const phone = (col: AnyColumn) => sql`OR ${digitsOf(col)} LIKE ${`%${digits}%`}`;
  return sql`((${name}) OR ${ilike(cases.reference, term)} OR ${ilike(borrowers.area, term)}
    OR ${ilike(borrowers.address, term)} OR ${ilike(borrowers.guarantorName, term)}
    ${digits.length >= 4 ? sql`${phone(borrowers.phone)} ${phone(borrowers.alternatePhone)} ${phone(borrowers.guarantorPhone)}` : sql``}
    ${digits.length >= 6 ? sql`OR (${cases.loanAccount} IS NOT NULL AND ${digitsOf(cases.loanAccount)} = ${digits})` : sql``}
    ${number ? sql`OR ${cases.id} = ${Number(number)}` : sql``})`;
}
