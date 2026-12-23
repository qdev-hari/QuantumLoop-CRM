// Who may manage whom. The Manager level manages everyone. Someone with "Add and manage people"
// manages the people they reach, and never anyone whose roles are stronger than their own: setting
// the password or email of a stronger account would be a way to become it.
import { roleWithin } from "@crm/shared/access";
import type { Role } from "@crm/shared/enums";
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { db, type Tx } from "../../db/client";
import { branches, userBranches, users } from "../../db/schema";
import type { CurrentUser } from "../../lib/context";
import { badRequest, conflict, forbidden, notFound } from "../../lib/errors";
import { allowedFor, within } from "../../lib/scope";
import { rolesOf } from "../roles/service";

type UserRow = typeof users.$inferSelect;
type Actor = CurrentUser;

/** May this person manage that one? Never themself: their own details have their own rules. */
export async function canManagePerson(me: Actor, target: UserRow, reader: Tx = db) {
  if (me.role === "manager") return true;
  if (me.id === target.id || !me.grants.can["people.manage"]) return false;
  if (!within(await allowedFor(me, "people.manage", reader), target.id)) return false;
  const held = await rolesOf(reader, target.id, target.role as Role);
  return held.every((r) => roleWithin(me, { ...r, level: r.level as Role }));
}

/** The person, if this actor may manage them. Someone out of reach looks like nobody. */
export async function manageable(me: Actor, id: number, reader: Tx = db): Promise<UserRow> {
  const [target] = await reader.select().from(users).where(eq(users.id, id));
  if (!target) throw notFound("Employee not found.");
  if (await canManagePerson(me, target, reader)) return target;
  if (me.grants.can["people.manage"] && !within(await allowedFor(me, "people.manage", reader), id))
    throw notFound("Employee not found.");
  throw forbidden(
    me.id === id
      ? "Ask a manager to change that on your own account."
      : "You can't manage this person: their role is stronger than yours, or yours doesn't allow it.",
  );
}

/** After a change of branch or reporting line, the person must still be one the actor reaches. */
export async function assertStillReached(me: Actor, id: number, tx: Tx) {
  if (me.role === "manager") return;
  if (!within(await allowedFor(me, "people.manage", tx), id))
    throw badRequest("Choose a branch and a manager from among the people you look after.");
}

export async function checkBranch(tx: Tx, id: number | null) {
  if (id === null) return;
  const [row] = await tx.select().from(branches).where(eq(branches.id, id));
  if (!row)
    throw badRequest("Choose a branch from the list.", { branchId: "Choose a branch from the list." });
  if (row.closedAt)
    throw badRequest(`${row.name} is closed. Choose another branch.`, { branchId: `${row.name} is closed.` });
}

/** The manager someone reports to: an active colleague who does not, however indirectly, report to them. */
export async function checkReportsTo(me: Actor, tx: Tx, managerId: number | null, personId: number | null) {
  if (managerId === null) return;
  const fail = (message: string) => badRequest(message, { reportsTo: message });
  const [manager] = await tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.id, managerId), isNull(users.deactivatedAt)));
  if (!manager) throw fail("Choose an active colleague.");
  if (
    me.role !== "manager" &&
    managerId !== me.id &&
    !within(await allowedFor(me, "people.manage", tx), managerId)
  )
    throw fail("Choose someone you look after, or yourself.");
  if (personId === null) return;
  if (personId === managerId) throw fail("Someone cannot report to themself.");
  const [loop] = await tx.execute(sql`
    WITH RECURSIVE up AS (
      SELECT id, reports_to FROM ${users} WHERE id = ${managerId}
      UNION SELECT u.id, u.reports_to FROM ${users} u JOIN up ON u.id = up.reports_to
    ) SELECT 1 FROM up WHERE id = ${personId}`);
  if (loop) throw fail(`${manager.name} already reports to this person.`);
}

export const digitsOf = (phone: string) => phone.replace(/\D/g, "").slice(-10);
const phoneDigits = sql`right(regexp_replace(coalesce(${users.phone}, ''), '\\D', '', 'g'), 10)`;

/**
 * People sign in with their employee ID or phone, so two people may not share one. Checked here and
 * not by an index, because older data may already repeat. Call inside the transaction that saves.
 */
export async function assertFreeLogins(
  tx: Tx,
  input: { employeeCode?: string | null; phone?: string | null },
  exceptId: number | null,
) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('user-logins'))`);
  const others = exceptId === null ? undefined : ne(users.id, exceptId);
  if (input.employeeCode) {
    const [taken] = await tx
      .select({ name: users.name })
      .from(users)
      .where(and(sql`lower(btrim(${users.employeeCode})) = ${input.employeeCode.toLowerCase()}`, others));
    if (taken) {
      const message = `Employee ID ${input.employeeCode} belongs to ${taken.name}.`;
      throw conflict(message, { fields: { employeeCode: message } });
    }
  }
  const digits = input.phone ? digitsOf(input.phone) : "";
  if (digits.length === 10) {
    const [taken] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(sql`${phoneDigits} = ${digits}`, others));
    // No name: this is also asked by people editing their own phone.
    if (taken)
      throw conflict("That phone number is already used by someone else.", {
        fields: { phone: "That phone number is already used by someone else." },
      });
  }
}

/**
 * The one active person an employee ID, phone number or email belongs to. Null when it is nobody or
 * more than one person, so a repeated value never signs anyone in.
 */
export async function findByLogin(login: string): Promise<UserRow | null> {
  const id = login.trim().toLowerCase();
  if (!id || id.length > 200) return null;
  const digits = /^[\d\s()+-]+$/.test(id) ? digitsOf(id) : "";
  const rows = await db
    .select()
    .from(users)
    .where(
      and(
        isNull(users.deactivatedAt),
        sql`(lower(btrim(coalesce(${users.employeeCode}, ''))) = ${id}
          OR lower(coalesce(${users.email}, '')) = ${id}
          ${digits.length === 10 ? sql`OR ${phoneDigits} = ${digits}` : sql``})`,
      ),
    )
    .limit(2);
  return rows.length === 1 ? rows[0]! : null;
}

/** Set which other branches someone looks after. That widens their reach, so only managers may. */
export async function setExtraBranches(tx: Tx, userId: number, branchIds: number[]) {
  const ids = [...new Set(branchIds)];
  if (ids.length) {
    const rows = await tx.select({ id: branches.id }).from(branches).where(inArray(branches.id, ids));
    if (rows.length !== ids.length) throw badRequest("Choose branches from the list.");
  }
  await tx.delete(userBranches).where(eq(userBranches.userId, userId));
  if (ids.length) await tx.insert(userBranches).values(ids.map((branchId) => ({ userId, branchId })));
}

// No 0/O, 1/l/I: it is read out or copied by hand.
const READABLE = "abcdefghjkmnpqrstuvwxyz23456789";
export function temporaryPassword() {
  const out: string[] = [];
  while (out.length < 12)
    // Bytes past the last full round are dropped, so every letter is equally likely.
    for (const b of crypto.getRandomValues(new Uint8Array(24)))
      if (b < 248 && out.length < 12) out.push(READABLE[b % READABLE.length]!);
  return `${out.slice(0, 4).join("")}-${out.slice(4, 8).join("")}-${out.slice(8).join("")}`;
}
export const TEMPORARY_DAYS = 7;
export const MIN_PASSWORD = 8;

const COMMON = new Set(["password", "password1", "qwertyui", "qwerty12", "abcd1234", "iloveyou", "welcome1"]);
const RUNS = ["0123456789", "abcdefghijklmnopqrstuvwxyz", "qwertyuiopasdfghjklzxcvbnm"];
/** One character over and over, a plain run up or down, or one of the commonest passwords. */
export function tooEasy(password: string) {
  const p = password.trim().toLowerCase();
  if (new Set(p).size === 1 || COMMON.has(p)) return true;
  const back = [...p].reverse().join("");
  return RUNS.some((run) => run.includes(p) || run.includes(back));
}
