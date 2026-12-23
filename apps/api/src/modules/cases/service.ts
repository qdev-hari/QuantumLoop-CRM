// Recovery cases: creating, editing, assigning, moving between stages and closing.
import { seesOthers } from "@crm/shared/access";
import {
  BORROWER_FIELDS,
  type CustomValues,
  caseNumber,
  closedStages,
  customFields,
  DEFAULT_VISIT_RULES,
  findField,
  findStage,
  firstStage,
  isClosed,
  maskAccount,
  missingFields,
  moveProblem,
  offered,
  optionLabel,
  type RecordConfig,
  showValue,
  stageFor,
  stageLabel,
  type VisitRules,
} from "@crm/shared/records";
import { isIsoDate, longDate, todayIst } from "@crm/shared/time";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "../../db/client";
import {
  borrowers,
  branches,
  caseEvents,
  caseFollowups,
  casePayments,
  caseSettings,
  cases,
  caseVisits,
  lenders,
  users,
  workTaskAssignees,
  workTasks,
} from "../../db/schema";
import { changesIn, logActivity } from "../../lib/audit";
import type { CurrentUser } from "../../lib/context";
import { badRequest, conflict } from "../../lib/errors";
import { isJpeg, reencodePhoto } from "../../lib/images";
import { broadcast } from "../../lib/realtime";
import { sameText } from "../../lib/sqlx";
import { storage } from "../../lib/storage";
import { afterCommit, transaction } from "../../lib/tx";
import { caseConfig, cleanBuiltIn, cleanCustom, taskConfig } from "../customize/service";
import { tieFiles } from "../files/service";
import { notify } from "../notifications/service";
import {
  assertAssignable,
  assertBranchAllowed,
  assignable,
  type CaseRow,
  caseFor,
  mayOnCase,
  mayWork,
  visibleCase,
} from "./policy";
import { withdrawPaymentIn } from "./visits";

export const changed = () => afterCommit(() => broadcast({ type: "invalidate", keys: ["cases", "tasks"] }));

export async function visitRules(reader: Tx = db): Promise<VisitRules> {
  const [row] = await reader.select().from(caseSettings).where(eq(caseSettings.id, 1));
  return { ...DEFAULT_VISIT_RULES, ...row?.rules };
}

/** One line of the case's history. No borrower details: the case itself has those. */
export async function logCase(
  tx: Tx,
  who: { id: number; name: string } | null,
  caseId: number,
  event: string,
  detail = "",
) {
  await tx
    .insert(caseEvents)
    .values({ caseId, userId: who?.id ?? null, userName: who?.name ?? "System", event, detail });
}

/** In the case's history and in the company's activity log. */
export async function record(
  tx: Tx,
  me: CurrentUser,
  caseId: number,
  event: string,
  detail = "",
  more: Parameters<typeof logActivity>[7] = {},
) {
  await logCase(
    tx,
    me,
    caseId,
    event,
    more.reason ? `${detail}${detail ? " · " : ""}“${more.reason}”` : detail,
  );
  await logActivity(tx, me, event, "case", caseId, caseNumber(caseId), detail, more);
}

/** Tell someone about a case by its number only: notifications show on lock screens. */
export async function tell(
  tx: Tx,
  userId: number | null,
  me: { id: number } | null,
  caseId: number,
  kind: string,
  title: string,
  body = "",
  dueOn: string | null = null,
) {
  if (!userId || userId === me?.id) return;
  await notify(tx, { userId, kind, caseId, actorId: me?.id ?? null, title, body, dueOn });
}

// ---------- values ----------

const CASE_COLUMNS = [
  "reference",
  "loanAccount",
  "loanCategory",
  "priority",
  "amountDue",
  "bankBranch",
  "mandateRef",
  "instructions",
] as const;
const ALL = [...CASE_COLUMNS, ...BORROWER_FIELDS] as const;

export type CaseInput = Partial<Record<(typeof ALL)[number], unknown>> & {
  lenderId?: number | null;
  borrowerName?: string;
  branchId?: number | null;
  noticeOn?: string | null;
  custom?: Record<string, unknown>;
};

/** A case and its borrower as one flat record, the way the setup and the screens see it. */
export const flatten = (c: CaseRow, b: typeof borrowers.$inferSelect) => {
  const own = Object.fromEntries(CASE_COLUMNS.map((k) => [k, c[k]]));
  const theirs = Object.fromEntries(BORROWER_FIELDS.map((k) => [k, b[k]]));
  return { ...own, ...theirs, custom: c.custom } as Record<(typeof ALL)[number], unknown> & {
    custom: CustomValues;
  };
};

const MAX: Partial<Record<string, number>> = { instructions: 10_000 };
async function cleanValues(
  tx: Tx,
  me: CurrentUser,
  config: RecordConfig,
  input: CaseInput,
  existing: ReturnType<typeof flatten> | undefined,
) {
  const given: Record<string, unknown> = {};
  for (const k of ALL) {
    const raw = k in input ? input[k] : (existing?.[k] ?? null);
    given[k] = typeof raw === "string" ? raw.trim().slice(0, MAX[k] ?? 500) : raw;
  }
  const values = cleanBuiltIn("case", config, given, existing);
  // Nothing is owed on a case with nothing due: leave it empty rather than 0.
  if (typeof values.amountDue === "number" && values.amountDue <= 0) {
    const message = "Amount due: enter an amount above 0, or leave it empty.";
    throw badRequest(message, { amountDue: message });
  }
  const custom = await cleanCustom(tx, config, input.custom, existing?.custom, { me, type: "case" });
  // Someone has to be able to reach the borrower: a new case needs one of the two, an edit keeps one.
  const blank = (k: string) => !String(values[k] ?? "").trim();
  const had = existing && (!!String(existing.phone ?? "").trim() || !!String(existing.address ?? "").trim());
  if (blank("phone") && blank("address") && (!existing || had)) {
    const message = "Enter a phone number or an address, so the borrower can be reached.";
    throw badRequest(message, { phone: message, address: message });
  }
  const missing = missingFields("case", config, (k) => values[k] ?? custom[k], !existing);
  const first = Object.values(missing)[0];
  if (first) throw badRequest(first, missing);
  const pick = (keys: readonly string[]) =>
    Object.fromEntries(keys.map((k) => [k, values[k] === "" ? null : values[k]]));
  return { own: pick(CASE_COLUMNS), theirs: pick(BORROWER_FIELDS), custom };
}

async function openLender(tx: Tx, id: number | null | undefined) {
  const [row] = id ? await tx.select().from(lenders).where(eq(lenders.id, id)) : [];
  if (!row || row.closedAt) throw badRequest("Choose a lender.", { lenderId: "Choose a lender." });
  return row;
}

async function openBranch(tx: Tx, id: number | null) {
  if (id === null) return;
  const [row] = await tx.select().from(branches).where(eq(branches.id, id));
  if (!row || row.closedAt)
    throw badRequest("Choose an open branch.", { branchId: "Choose an open branch." });
}

async function assertNewReference(tx: Tx, lenderId: number, reference: unknown, exceptId: number | null) {
  if (!reference) return;
  const [twin] = await tx
    .select({ id: cases.id })
    .from(cases)
    .where(
      and(
        eq(cases.lenderId, lenderId),
        sameText(cases.reference, String(reference)),
        exceptId === null ? undefined : sql`${cases.id} <> ${exceptId}`,
      ),
    );
  if (twin) {
    const message = `This lender already has a case with that reference: ${caseNumber(twin.id)}.`;
    throw conflict(message, { fields: { reference: message } });
  }
}

function cleanNotice(value: string | null | undefined) {
  if (!value) return null;
  if (!isIsoDate(value) || value > todayIst())
    throw badRequest("Enter the day the borrower was told, up to today.", {
      noticeOn: "Enter a day up to today.",
    });
  return value;
}

// ---------- create and edit ----------

export async function createCase(
  me: CurrentUser,
  input: CaseInput & { borrowerId?: number | null; assigneeId?: number | null; managerId?: number | null },
  /** From a spreadsheet: one notice and one refresh at the end, not one for each. */
  { quiet = false, trial = false } = {},
) {
  return transaction(async (tx) => {
    const config = await caseConfig(tx);
    const lender = await openLender(tx, input.lenderId);
    const name = (input.borrowerName ?? "").trim().slice(0, 200);
    if (!input.borrowerId && !name)
      throw badRequest("Enter the borrower's name.", { borrowerName: "Enter the borrower's name." });
    // Someone who looks after one branch adds cases to it unless they say otherwise.
    const branchId =
      input.branchId === undefined && me.role !== "manager"
        ? (me.branchIds[0] ?? null)
        : (input.branchId ?? null);
    await openBranch(tx, branchId);

    let borrower: typeof borrowers.$inferSelect | undefined;
    if (input.borrowerId) {
      // Only a borrower of a case they can already see: names and phones are not for browsing.
      const [link] = await tx
        .select({ caseId: cases.id })
        .from(cases)
        .where(eq(cases.borrowerId, input.borrowerId))
        .limit(1);
      if (link) await visibleCase(tx, me, link.caseId);
      [borrower] = await tx.select().from(borrowers).where(eq(borrowers.id, input.borrowerId));
      if (!link || !borrower) throw badRequest("Choose the borrower again.");
    }
    const known = borrower && Object.fromEntries(BORROWER_FIELDS.map((k) => [k, borrower![k]]));
    const { own, theirs, custom } = await cleanValues(tx, me, config, { ...known, ...input }, undefined);
    await assertNewReference(tx, lender.id, own.reference, null);
    if (borrower) await tx.update(borrowers).set(theirs).where(eq(borrowers.id, borrower.id));
    else
      [borrower] = await tx
        .insert(borrowers)
        .values({ name, ...theirs })
        .returning();

    const managerId = input.managerId ?? (await supervisorOf(tx, me, input.assigneeId)) ?? me.id;
    const [row] = await tx
      .insert(cases)
      .values({
        // Only being checked, and undone afterwards: do not use up a case number.
        ...(trial ? { id: -1 } : {}),
        ...own,
        custom,
        lenderId: lender.id,
        borrowerId: borrower!.id,
        branchId,
        managerId,
        stage: firstStage(config),
        noticeOn: cleanNotice(input.noticeOn),
        createdBy: me.id,
      })
      .returning();
    const id = row!.id;
    if (input.managerId && input.managerId !== me.id) await assertAssignable(tx, me, input.managerId);
    await assertBranchAllowed(tx, me, id);
    await tieFiles(tx, "case", id, config, custom);
    await record(tx, me, id, "Case Created", lender.name);
    if (input.assigneeId)
      await assign(tx, me, row!, config, { assigneeId: input.assigneeId, reason: "" }, quiet);
    if (!quiet) changed();
    return { id, message: `${config.names.one} ${caseNumber(id)} added.` };
  });
}

/**
 * Who manages a new case nobody named a manager for (D8): the person its assignee reports to, when
 * that person may manage cases and is someone the adder looks after. Otherwise null.
 */
async function supervisorOf(tx: Tx, me: CurrentUser, assigneeId: number | null | undefined) {
  if (!assigneeId) return null;
  const [person] = await tx
    .select({ reportsTo: users.reportsTo })
    .from(users)
    .where(eq(users.id, assigneeId));
  if (!person?.reportsTo) return null;
  const boss = (await assignable(me, tx)).find((p) => p.id === person.reportsTo);
  return boss?.manages ? boss.id : null;
}

export async function updateCase(me: CurrentUser, id: number, input: CaseInput) {
  return transaction(async (tx) => {
    const config = await caseConfig(tx);
    const row = await caseFor(tx, me, id, "cases.manage", true);
    assertOpen(config, row);
    const [borrower] = await tx.select().from(borrowers).where(eq(borrowers.id, row.borrowerId));
    const old = flatten(row, borrower!);
    const { own, theirs, custom } = await cleanValues(tx, me, config, input, old);
    const lenderId = input.lenderId ? await openLenderOr(tx, input.lenderId, row.lenderId) : row.lenderId;
    if (own.reference !== row.reference || lenderId !== row.lenderId)
      await assertNewReference(tx, lenderId, own.reference, id);
    const branchId = input.branchId === undefined ? row.branchId : input.branchId;
    if (branchId !== row.branchId) await openBranch(tx, branchId);
    const noticeOn = input.noticeOn === undefined ? row.noticeOn : cleanNotice(input.noticeOn);
    const name = input.borrowerName === undefined ? borrower!.name : input.borrowerName.trim().slice(0, 200);
    if (!name) throw badRequest("Enter the borrower's name.", { borrowerName: "Enter the borrower's name." });

    // A new address is somewhere else: the saved place no longer says where it is.
    const moved = theirs.address !== borrower!.address;
    if (moved && !theirs.address) {
      const [planned] = await tx
        .select({ id: caseVisits.id })
        .from(caseVisits)
        .innerJoin(cases, eq(cases.id, caseVisits.caseId))
        .where(and(eq(cases.borrowerId, borrower!.id), eq(caseVisits.status, "scheduled")))
        .limit(1);
      if (planned) {
        const message = "Visits are planned to this address. Cancel them, or enter the new address.";
        throw badRequest(message, { address: message });
      }
    }
    await tx
      .update(borrowers)
      .set({ ...theirs, name, ...(moved ? { lat: null, lng: null, pinnedBy: null, pinnedAt: null } : {}) })
      .where(eq(borrowers.id, borrower!.id));
    // Visits still to be made go to the new address. One made or under way keeps where it was.
    if (moved && typeof theirs.address === "string" && theirs.address)
      await tx
        .update(caseVisits)
        .set({ address: theirs.address })
        .where(
          and(
            eq(caseVisits.status, "scheduled"),
            sql`${caseVisits.caseId} IN (SELECT c.id FROM ${cases} c WHERE c.borrower_id = ${borrower!.id})`,
          ),
        );
    await tx
      .update(cases)
      .set({ ...own, custom, lenderId, branchId, noticeOn, updatedAt: new Date() })
      .where(eq(cases.id, id));
    if (branchId !== row.branchId) await assertBranchAllowed(tx, me, id);
    await tieFiles(tx, "case", id, config, custom);

    const read = (v: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries(v).map(([k, value]) => {
          const f = findField(config, k);
          // The account number stays out of the log; that it changed does not.
          const shown = k === "loanAccount" ? maskAccount(value as string) : f ? showValue(f, value) : value;
          return [f?.label ?? k, shown ?? ""];
        }),
      );
    const blank = Object.fromEntries(customFields(config).map((f) => [f.key, null]));
    const { custom: oldCustom, ...oldFlat } = old;
    const changes = changesIn(
      { ...read({ ...blank, ...oldFlat, ...oldCustom }), Borrower: borrower!.name, "Told on": row.noticeOn },
      { ...read({ ...blank, ...own, ...theirs, ...custom }), Borrower: name, "Told on": noticeOn },
    );
    if (changes || lenderId !== row.lenderId || branchId !== row.branchId)
      await record(tx, me, id, "Case Edited", Object.keys(changes?.after ?? {}).join(", "), changes ?? {});
    changed();
    return { ok: true, message: "Saved." };
  });
}
/** The lender a case already has may stay even when it is closed to new ones. */
const openLenderOr = async (tx: Tx, id: number, current: number) =>
  id === current ? current : (await openLender(tx, id)).id;

// ---------- assign ----------

/** Move on by itself only from where the setup still has that stage, and never out of a finished one. */
async function autoMove(
  tx: Tx,
  me: CurrentUser,
  row: CaseRow,
  config: RecordConfig,
  to: string,
  from?: string[],
) {
  if (row.stage === to || !findStage(config, to) || isClosed(config, row.stage)) return;
  if (from && !from.includes(row.stage) && row.stage !== firstStage(config)) return;
  await tx.update(cases).set({ stage: to, updatedAt: new Date() }).where(eq(cases.id, row.id));
  await logCase(
    tx,
    me,
    row.id,
    "Stage Changed",
    `${stageLabel(config, row.stage)} → ${stageLabel(config, to)}`,
  );
}
export const stageOnAssign = (tx: Tx, me: CurrentUser, row: CaseRow, config: RecordConfig) =>
  autoMove(tx, me, row, config, "Assigned", ["New", "Verified"]);
export const stageOnVisit = (tx: Tx, me: CurrentUser, row: CaseRow, config: RecordConfig) =>
  autoMove(tx, me, row, config, "In Progress", ["New", "Verified", "Assigned"]);
export const stageOnFollowUp = (tx: Tx, me: CurrentUser, row: CaseRow, config: RecordConfig) =>
  config.followUpStage ? autoMove(tx, me, row, config, config.followUpStage) : Promise.resolve();

/**
 * A case waiting in the setup's follow-up stage goes back to In Progress once nothing is left to follow
 * up. Not `autoMove`: its list of stages to move from also lets the first stage through.
 */
export async function stageAfterFollowUps(tx: Tx, me: CurrentUser, caseId: number, config: RecordConfig) {
  const to = "In Progress";
  if (!config.followUpStage || !findStage(config, to)) return;
  const [row] = await tx.select().from(cases).where(eq(cases.id, caseId));
  if (!row || row.stage !== config.followUpStage) return;
  const [open] = await tx
    .select({ id: caseFollowups.id })
    .from(caseFollowups)
    .where(and(eq(caseFollowups.caseId, caseId), eq(caseFollowups.status, "open")))
    .limit(1);
  if (open) return;
  await tx.update(cases).set({ stage: to, updatedAt: new Date() }).where(eq(cases.id, caseId));
  await logCase(
    tx,
    me,
    caseId,
    "Stage Changed",
    `${stageLabel(config, row.stage)} → ${stageLabel(config, to)}`,
  );
}

const nameOf = async (tx: Tx, id: number | null) =>
  id
    ? ((await tx.select({ name: users.name }).from(users).where(eq(users.id, id)))[0]?.name ?? "Former user")
    : "Nobody";

export async function assign(
  tx: Tx,
  me: CurrentUser,
  row: CaseRow,
  config: RecordConfig,
  input: { assigneeId: number | null; reason: string },
  quiet = false,
) {
  if (isClosed(config, row.stage)) throw badRequest("This is finished. Reopen it first.");
  const before = row.assigneeId;
  if (before === input.assigneeId) return;
  if (before && !input.reason)
    throw badRequest("Say why it is being given to someone else.", { reason: "Say why." });
  if (input.assigneeId) await assertAssignable(tx, me, input.assigneeId);
  await tx
    .update(cases)
    .set({ assigneeId: input.assigneeId, updatedAt: new Date() })
    .where(eq(cases.id, row.id));
  // What the last person still had open goes to the new one; a visit already under way stays theirs.
  if (before && input.assigneeId) {
    await tx
      .update(caseVisits)
      .set({ assigneeId: input.assigneeId })
      .where(
        and(
          eq(caseVisits.caseId, row.id),
          eq(caseVisits.assigneeId, before),
          eq(caseVisits.status, "scheduled"),
        ),
      );
    await tx
      .update(caseFollowups)
      .set({ ownerId: input.assigneeId })
      .where(
        and(
          eq(caseFollowups.caseId, row.id),
          eq(caseFollowups.ownerId, before),
          eq(caseFollowups.status, "open"),
        ),
      );
    const theirs = sql`${workTaskAssignees.userId} = ${before} AND ${workTaskAssignees.taskId} IN (
      SELECT t.id FROM ${workTasks} t WHERE t.case_id = ${row.id} AND t.closed_as IS NULL)`;
    await tx
      .insert(workTaskAssignees)
      .select(
        tx
          .select({
            taskId: workTaskAssignees.taskId,
            userId: sql<number>`${input.assigneeId}::int`.as("user_id"),
          })
          .from(workTaskAssignees)
          .where(theirs),
      )
      .onConflictDoNothing();
    await tx.delete(workTaskAssignees).where(theirs);
  }
  // Nobody has it now: what was planned waits for whoever gets the case next. Tasks are given on their own.
  if (before && !input.assigneeId) {
    await tx
      .update(caseVisits)
      .set({ assigneeId: null })
      .where(
        and(
          eq(caseVisits.caseId, row.id),
          eq(caseVisits.assigneeId, before),
          eq(caseVisits.status, "scheduled"),
        ),
      );
    await tx
      .update(caseFollowups)
      .set({ ownerId: null })
      .where(
        and(
          eq(caseFollowups.caseId, row.id),
          eq(caseFollowups.ownerId, before),
          eq(caseFollowups.status, "open"),
        ),
      );
  }
  // Someone has it again: what was waiting with nobody is theirs.
  if (input.assigneeId) {
    await tx
      .update(caseVisits)
      .set({ assigneeId: input.assigneeId })
      .where(
        and(eq(caseVisits.caseId, row.id), isNull(caseVisits.assigneeId), eq(caseVisits.status, "scheduled")),
      );
    await tx
      .update(caseFollowups)
      .set({ ownerId: input.assigneeId })
      .where(
        and(
          eq(caseFollowups.caseId, row.id),
          isNull(caseFollowups.ownerId),
          eq(caseFollowups.status, "open"),
        ),
      );
  }
  const [from, to] = [await nameOf(tx, before), await nameOf(tx, input.assigneeId)];
  await record(
    tx,
    me,
    row.id,
    before ? "Case Reassigned" : "Case Assigned",
    before ? `${from} → ${to}` : to,
    {
      before: { assignee: before ? from : null },
      after: { assignee: input.assigneeId ? to : null },
      reason: input.reason || null,
    },
  );
  const no = caseNumber(row.id);
  if (!quiet) await tell(tx, input.assigneeId, me, row.id, "case_assigned", `${no} was assigned to you`);
  await tell(tx, before, me, row.id, "case_assigned", `${no} was given to ${to}`);
  if (input.assigneeId) await stageOnAssign(tx, me, row, config);
}

export async function assignCase(
  me: CurrentUser,
  id: number,
  input: { assigneeId: number | null; managerId?: number | null; reason: string },
) {
  return transaction(async (tx) => {
    const config = await caseConfig(tx);
    const row = await caseFor(tx, me, id, "cases.manage", true);
    await assign(tx, me, row, config, input);
    if (input.managerId !== undefined && input.managerId !== row.managerId) {
      if (input.managerId && !(await assertAssignable(tx, me, input.managerId)).manages)
        throw badRequest("Choose someone whose role can manage cases.");
      await tx.update(cases).set({ managerId: input.managerId }).where(eq(cases.id, id));
      const [from, to] = [await nameOf(tx, row.managerId), await nameOf(tx, input.managerId)];
      await record(tx, me, id, "Case Manager Changed", `${from} → ${to}`, {
        before: { manager: from },
        after: { manager: to },
        reason: input.reason || null,
      });
      await tell(tx, input.managerId, me, id, "case_assigned", `You now manage ${caseNumber(id)}`);
    }
    // Nobody may give away their own sight of a case: it would be out of reach until someone else found it.
    if (me.role !== "manager" && !(await mayOnCase(tx, me, id, "cases.manage")))
      throw badRequest(
        "You would no longer see this case once nobody has it. Give it to someone you look after, or ask its manager to unassign it.",
      );
    changed();
    return { ok: true, message: "Assignment saved." };
  });
}

// ---------- stages ----------

export const mover = (me: CurrentUser) => ({
  manager: me.role === "manager",
  oversees: seesOthers(me.grants, "cases"),
});

export async function moveCase(
  me: CurrentUser,
  id: number,
  input: { stage: string; reason: string; note: string },
) {
  return transaction(async (tx) => {
    const config = await caseConfig(tx);
    const row = await visibleCase(tx, me, id, true);
    if (row.stage === input.stage) return { ok: true, message: "" };
    const problem = moveProblem(config, row.stage, input.stage, mover(me));
    if (problem) throw badRequest(problem);
    const target = findStage(config, input.stage)!;
    const was = isClosed(config, row.stage);
    const closing = target.kind !== "open";
    // Finishing and reopening need their own permission, whatever the setup allows.
    if (closing || was) await caseFor(tx, me, id, "cases.close");
    else if (row.assigneeId !== me.id && row.managerId !== me.id) await caseFor(tx, me, id, "cases.manage");

    const note = input.note.trim().slice(0, 2000);
    let closeReason: string | null = null;
    if (closing) {
      if (!note) throw badRequest("Say how it was resolved.", { note: "Say how it was resolved." });
      const reasons = offered(config.lists.lostReasons, null);
      // Resolved and Closed alike (D4): "Paid in full" is a reason either way.
      if (reasons.length) {
        if (!reasons.some((r) => r.value === input.reason))
          throw badRequest("Choose a closing reason.", { reason: "Choose a closing reason." });
        closeReason = input.reason;
      }
      const [busy] = await tx
        .select({ id: caseVisits.id })
        .from(caseVisits)
        .where(and(eq(caseVisits.caseId, id), eq(caseVisits.status, "started")));
      if (busy) throw badRequest("Someone is on a visit for this case. Wait until it is submitted.");
      await tx
        .update(caseVisits)
        .set({ status: "cancelled", cancelReason: "The case was finished" })
        .where(and(eq(caseVisits.caseId, id), eq(caseVisits.status, "scheduled")));
      await tx
        .update(caseFollowups)
        .set({ status: "cancelled", result: "The case was finished", doneAt: new Date(), doneBy: me.id })
        .where(and(eq(caseFollowups.caseId, id), eq(caseFollowups.status, "open")));
      // A promise still open would go on counting as due. Reported payments stay: they can be verified.
      const promises = await tx
        .select()
        .from(casePayments)
        .where(
          and(eq(casePayments.caseId, id), eq(casePayments.kind, "promise"), eq(casePayments.status, "open")),
        )
        .for("update");
      for (const p of promises) await withdrawPaymentIn(tx, me, p, "The case was finished");
      await tx
        .update(workTasks)
        .set({
          status: stageFor(await taskConfig(tx), "stopped"),
          closedAs: "stopped",
          closeReason: "The case was finished",
          completedAt: new Date(),
        })
        .where(and(eq(workTasks.caseId, id), isNull(workTasks.closedAs)));
    } else if (was && !note) throw badRequest("Say why it is being reopened.", { note: "Say why." });

    await tx
      .update(cases)
      .set({
        stage: input.stage,
        updatedAt: new Date(),
        ...(closing
          ? { closedAt: new Date(), closeReason, closeNote: note }
          : was
            ? { closedAt: null, closeReason: null, closeNote: null }
            : {}),
      })
      .where(eq(cases.id, id));
    const why = closeReason ? ` (${optionLabel(config.lists.lostReasons, closeReason)})` : "";
    const detail = `${stageLabel(config, row.stage)} → ${target.label}${why}`;
    const event = closing ? "Case Finished" : was ? "Case Reopened" : "Stage Changed";
    await record(tx, me, id, event, detail, {
      before: { stage: stageLabel(config, row.stage) },
      after: { stage: target.label },
      reason: note || null,
    });
    if (closing || was)
      await tell(
        tx,
        row.assigneeId,
        me,
        id,
        "case_stage",
        `${caseNumber(id)} was ${closing ? "finished" : "reopened"}`,
      );
    changed();
    return { ok: true, message: `Moved to ${target.label}.` };
  });
}

/** Refuse work on a finished case. */
export function assertOpen(config: RecordConfig, row: CaseRow) {
  if (closedStages(config).includes(row.stage)) throw badRequest("This case is finished. Reopen it first.");
}

// ---------- borrower ----------

/** Where the address is on the map. Set by its managers, or by someone standing there (visits.ts). */
export async function setPin(
  tx: Tx,
  me: CurrentUser,
  row: CaseRow,
  pin: { lat: number; lng: number } | null,
  how: string,
) {
  await tx
    .update(borrowers)
    .set({ lat: pin?.lat ?? null, lng: pin?.lng ?? null, pinnedBy: me.id, pinnedAt: new Date() })
    .where(eq(borrowers.id, row.borrowerId));
  await record(tx, me, row.id, pin ? "Address Place Saved" : "Address Place Removed", how);
}

export const borrowerPhotoKey = (file: string) => `borrowers/${file}`;

/** A picture to recognise the borrower by, from anyone working on the case. Null takes it away. */
export async function setBorrowerPhoto(me: CurrentUser, id: number, jpeg: Uint8Array | null) {
  if (jpeg && !isJpeg(jpeg)) throw badRequest("That picture could not be read. Choose another.");
  const allowed = async (tx: Tx) => {
    const row = await visibleCase(tx, me, id, true);
    if (!(await mayWork(tx, me, id)))
      throw badRequest("Only people working on this case can change the photo.");
    if (jpeg) assertOpen(await caseConfig(tx), row);
    return row;
  };
  await transaction(allowed); // before spending time on the picture
  const photo = jpeg && (await reencodePhoto(jpeg)); // also removes what the phone wrote into the file
  const file = photo && `${crypto.randomUUID()}${photo.ext}`;
  if (photo && file) await storage.put(borrowerPhotoKey(file), photo.bytes);
  try {
    return await transaction(async (tx) => {
      const row = await allowed(tx);
      const [had] = await tx
        .select({ photo: borrowers.photo })
        .from(borrowers)
        .where(eq(borrowers.id, row.borrowerId))
        .for("update");
      await tx
        .update(borrowers)
        .set({ photo: file, photoMime: photo?.mime ?? null })
        .where(eq(borrowers.id, row.borrowerId));
      const old = had?.photo;
      if (old) afterCommit(() => void storage.delete(borrowerPhotoKey(old)));
      if (old || file)
        await record(tx, me, id, `Borrower Photo ${file ? (old ? "Changed" : "Added") : "Removed"}`, "");
      changed();
      return { ok: true, message: file ? "Photo saved." : "Photo removed." };
    });
  } catch (err) {
    if (file) await storage.delete(borrowerPhotoKey(file));
    throw err;
  }
}

export async function pauseVisits(me: CurrentUser, id: number, until: string | null, reason: string) {
  return transaction(async (tx) => {
    const row = await visibleCase(tx, me, id);
    if (row.assigneeId !== me.id) await caseFor(tx, me, id, "cases.manage");
    if (until && (!isIsoDate(until) || until < todayIst())) throw badRequest("Choose a day from today on.");
    if (until && !reason) throw badRequest("Say why, for example a bereavement in the family.");
    await tx
      .update(borrowers)
      .set({ noVisitUntil: until, noVisitReason: until ? reason : null })
      .where(eq(borrowers.id, row.borrowerId));
    await record(
      tx,
      me,
      id,
      until ? "Visits Paused" : "Visits Resumed",
      until ? `Until ${longDate(until)}` : "",
      {
        reason: until ? reason : null,
      },
    );
    changed();
    return { ok: true, message: until ? "No visits until then." : "Visits can go ahead." };
  });
}

/** What this person may do here, for drawing buttons. The server checks again on each action. */
export async function capabilities(
  tx: Tx,
  me: CurrentUser,
  row: CaseRow,
  config: RecordConfig,
  works: boolean,
) {
  const open = !isClosed(config, row.stage);
  const manage = await mayOnCase(tx, me, row.id, "cases.manage");
  const close = await mayOnCase(tx, me, row.id, "cases.close");
  // Between open stages: its people and its managers. Finishing and reopening: `close`.
  const stage = row.assigneeId === me.id || row.managerId === me.id || manage;
  return { manage, close, work: works && open, open, stage, move: stage || close };
}
