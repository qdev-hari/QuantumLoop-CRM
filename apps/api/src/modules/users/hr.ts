// What is recorded when someone joins: the job, a second number, the home address, an emergency contact
// and which documents were checked. Saved from Users (add and edit) and from the profile.
import { DOCUMENT_KEYS, EMPLOYMENT_KEYS } from "@crm/shared/people";
import { todayIst } from "@crm/shared/time";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, type Tx } from "../../db/client";
import { companySettings, type users } from "../../db/schema";
import { badRequest } from "../../lib/errors";
import { optDate, str } from "../../lib/validate";
import { getSettings } from "../invoices/service";

type UserRow = typeof users.$inferSelect;

/** Fields the person may change on their own profile too. */
export const ownHrBody = {
  altPhone: str(30).optional(),
  homeAddress: str(500).optional(),
  emergencyName: str(120).optional(),
  emergencyPhone: str(30).optional(),
};
/** Fields only someone who manages the person may change. */
export const managedHrBody = {
  joinedOn: optDate.optional(),
  department: str(80).optional(),
  designation: str(80).optional(),
  employmentType: str(20).optional(),
  docsChecked: z.array(z.string().max(20)).max(10).optional(),
  docsOther: str(120).optional(),
};
export const MANAGED_HR_KEYS = Object.keys(managedHrBody);

/** Kept out of the activity log: it names the field, never the value. */
const PRIVATE = ["dob", "bloodGroup", "emergencyName", "emergencyPhone", "altPhone", "homeAddress"];
export const hidePrivate = (side: Record<string, unknown> | undefined) =>
  side &&
  Object.fromEntries(
    Object.entries(side).map(([k, value]) => [k, PRIVATE.includes(k) ? "(private)" : value]),
  );

export function validDate(value: string | null, label: string) {
  if (value === null) return null;
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value)
    throw badRequest(`Enter a valid ${label}.`);
  if (value > todayIst()) throw badRequest(`The ${label} cannot be in the future.`);
  if (value < "1900-01-01") throw badRequest(`Enter a valid ${label}.`);
  return value;
}

/** The company's departments and designations. */
export async function staffLists(reader: Tx = db) {
  const [row] = await reader
    .select({ departments: companySettings.departments, designations: companySettings.designations })
    .from(companySettings)
    .where(eq(companySettings.id, 1));
  return { departments: row?.departments ?? [], designations: row?.designations ?? [] };
}

export async function saveStaffLists(tx: Tx, lists: { departments: string[]; designations: string[] }) {
  await getSettings(tx);
  await tx.update(companySettings).set(lists).where(eq(companySettings.id, 1));
}

type Body = Partial<Record<keyof typeof ownHrBody | keyof typeof managedHrBody, unknown>>;

/**
 * What to save. A department or designation must come from the company's list, or be the one the person
 * already has (a name taken off the list stays until someone changes it). Ticking documents records who
 * checked them and when.
 */
export async function hrSet(body: Body, before: UserRow | null, meId: number, reader: Tx = db) {
  const set: Partial<UserRow> = {};
  const text = (v: unknown) => (typeof v === "string" && v ? v : null);
  for (const k of ["altPhone", "homeAddress", "emergencyName", "emergencyPhone"] as const)
    if (body[k] !== undefined) set[k] = text(body[k]);
  if (body.joinedOn !== undefined) set.joinedOn = validDate(text(body.joinedOn), "date of joining");
  if (body.department !== undefined || body.designation !== undefined) {
    const lists = await staffLists(reader);
    for (const [k, list, label] of [
      ["department", lists.departments, "department"],
      ["designation", lists.designations, "designation"],
    ] as const) {
      if (body[k] === undefined) continue;
      const value = text(body[k]);
      if (value && value !== before?.[k] && !list.includes(value)) {
        const message = `Choose a ${label} from the list.`;
        throw badRequest(message, { [k]: message });
      }
      set[k] = value;
    }
  }
  if (body.employmentType !== undefined) {
    const value = text(body.employmentType);
    if (value && !(EMPLOYMENT_KEYS as string[]).includes(value))
      throw badRequest("Choose the type of employment.", { employmentType: "Choose one of the three." });
    set.employmentType = value;
  }
  if (body.docsChecked !== undefined || body.docsOther !== undefined) {
    const given = (body.docsChecked as string[] | undefined) ?? before?.docsChecked ?? [];
    const checked = DOCUMENT_KEYS.filter((k) => given.includes(k));
    const other = checked.includes("other")
      ? text(body.docsOther === undefined ? before?.docsOther : body.docsOther)
      : null;
    if (checked.includes("other") && !other)
      throw badRequest("Say which other document was checked.", { docsOther: "Say which document." });
    const same =
      checked.join() === (before?.docsChecked ?? []).join() && other === (before?.docsOther ?? null);
    if (!same) {
      set.docsChecked = checked;
      set.docsOther = other;
      set.docsCheckedBy = checked.length ? meId : null;
      set.docsCheckedAt = checked.length ? new Date() : null;
    }
  }
  return set;
}
