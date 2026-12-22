// Visits to a borrower. Location is fetched when the person taps the button and at no other time. It is
// compared with the borrower's saved place as something for a manager to look at: a mismatch or weak GPS
// asks for a reason and never blocks the visit (BR-06).
import {
  caseNumber,
  checkPlace,
  MAX_VISIT_PHOTOS,
  metresLabel,
  offered,
  optionLabel,
  outcomeAsks,
  PAID_EXTENTS,
  type PaidExtent,
  PLACE_CHECKS,
  type PlaceCheck,
  type VisitRules,
} from "@crm/shared/records";
import { addDays, isIsoDate, isTime, longDate, nowTimeIst, todayIst } from "@crm/shared/time";
import { and, count, eq, inArray, ne, sql } from "drizzle-orm";
import type { Tx } from "../../db/client";
import {
  borrowers,
  caseFollowups,
  casePayments,
  cases,
  caseVisitPhotos,
  caseVisits,
  users,
} from "../../db/schema";
import type { CurrentUser } from "../../lib/context";
import { AppError, badRequest, conflict, forbidden, notFound } from "../../lib/errors";
import { isJpeg, reencodePhoto, sha256Hex } from "../../lib/images";
import { storage } from "../../lib/storage";
import { afterCommit, transaction } from "../../lib/tx";
import { viewersWhere } from "../../lib/viewer";
import { currentTenant } from "../../tenancy/context";
import { activeManagerIds, leaveMap } from "../attendance/service";
import { caseConfig } from "../customize/service";
import { assertAssignable, type CaseRow, caseFor, mayOnCase, mayWork, visibleCase } from "./policy";
import {
  assertOpen,
  changed,
  record,
  setPin,
  stageAfterFollowUps,
  stageOnFollowUp,
  stageOnVisit,
  tell,
  visitRules,
} from "./service";

/** The module's clock. Tests replace `clock.now` to try other hours and days. */
export const clock = { now: () => new Date() };

export type VisitRow = typeof caseVisits.$inferSelect;
export type Fix = { lat: number; lng: number; accuracy: number };
export type Location = { fix: Fix | null; reason: string };

const clean = (s: string | null | undefined, max = 500) => (s ?? "").trim().slice(0, max);

export function cleanFix(fix: Fix | null): Fix | null {
  if (!fix) return null;
  const { lat, lng, accuracy } = fix;
  const ok =
    [lat, lng, accuracy].every(Number.isFinite) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180 &&
    accuracy >= 0 &&
    !(lat === 0 && lng === 0);
  if (!ok) throw badRequest("That location could not be read. Fetch it again.");
  return { lat, lng, accuracy: Math.round(accuracy) };
}

const outside = (rules: VisitRules, from: string, to = from) =>
  from < rules.windowFrom || to > rules.windowTo;

/** The visit and its case, for someone the case is open to or who has the visit. */
async function visitFor(tx: Tx, me: CurrentUser, id: number) {
  const [visit] = await tx.select().from(caseVisits).where(eq(caseVisits.id, id)).for("update");
  if (!visit) throw notFound("Visit not found, or it's not yours to see.");
  // Their own past visits stay readable after the case has moved on to someone else.
  if (visit.assigneeId === me.id) {
    const [row] = await tx.select().from(cases).where(eq(cases.id, visit.caseId));
    return { visit, row: row! };
  }
  return { visit, row: await visibleCase(tx, me, visit.caseId) };
}
export const readVisit = visitFor;

type Plan = {
  day: string;
  timeFrom: string | null;
  timeTo: string | null;
  windowReason: string;
};
function checkPlan(p: Plan, rules: VisitRules) {
  const today = todayIst(clock.now());
  if (!isIsoDate(p.day) || p.day < today)
    throw badRequest("Choose a day from today on.", { day: "Choose a day from today on." });
  if (p.day > `${Number(today.slice(0, 4)) + 1}${today.slice(4)}`)
    throw badRequest("Choose a day within a year.", { day: "Choose a day within a year." });
  if ((p.timeFrom && !isTime(p.timeFrom)) || (p.timeTo && !isTime(p.timeTo)) || (p.timeTo && !p.timeFrom))
    throw badRequest("Enter the times as HH:MM.", { timeFrom: "Enter the times as HH:MM." });
  if (p.timeFrom && p.timeTo && p.timeTo <= p.timeFrom)
    throw badRequest("The end must be after the start.", { timeTo: "The end must be after the start." });
  if (p.day === today && p.timeFrom && (p.timeTo ?? p.timeFrom) < nowTimeIst(clock.now())) {
    const message = "That time has already passed today. Choose a later time, or leave the time empty.";
    throw badRequest(message, { timeFrom: message });
  }
  const out = p.timeFrom ? outside(rules, p.timeFrom, p.timeTo ?? p.timeFrom) : false;
  const reason = clean(p.windowReason);
  if (out && !reason) {
    const message = `Borrowers may be contacted from ${rules.windowFrom} to ${rules.windowTo}. Say who asked for another time, and why.`;
    throw badRequest(message, { windowReason: message });
  }
  return out ? reason : null;
}

/** Approved leave is known when a visit is planned, not found out on the day. */
async function assertNotOnLeave(tx: Tx, person: { id: number; name: string }, day: string) {
  if (!currentTenant().modules.includes("attendance")) return;
  if (!(await leaveMap(day, day, person.id, tx)).has(`${person.id}:${day}`)) return;
  const message = `${person.name} is on approved leave on ${longDate(day)}. Choose another day or person.`;
  throw badRequest(message, { assigneeId: message });
}

const when = (v: Pick<VisitRow, "day" | "timeFrom" | "timeTo">) =>
  `${longDate(v.day)}${v.timeFrom ? ` ${v.timeFrom}${v.timeTo ? `–${v.timeTo}` : ""}` : ""}`;

export async function scheduleVisit(
  me: CurrentUser,
  caseId: number,
  input: Plan & { assigneeId: number; priority: string | null; instructions: string },
) {
  return transaction(async (tx) => {
    const config = await caseConfig(tx);
    // Someone working on the case may add a visit of their own; sending anyone else needs the permission.
    const own = input.assigneeId === me.id && (await mayWork(tx, me, caseId));
    const row = own
      ? await visibleCase(tx, me, caseId, true)
      : await caseFor(tx, me, caseId, "cases.manage", true);
    assertOpen(config, row);
    const person = own ? me : await assertAssignable(tx, me, input.assigneeId);
    await assertNotOnLeave(tx, person, input.day);
    const windowReason = checkPlan(input, await visitRules(tx));
    const [borrower] = await tx.select().from(borrowers).where(eq(borrowers.id, row.borrowerId));
    // Always the case's address. Correcting it there corrects the visits still to be made (service.ts).
    const address = borrower!.address?.trim();
    if (!address) throw badRequest("This case has no address yet. Add it to the case first.");
    if (borrower!.noVisitUntil && input.day <= borrower!.noVisitUntil)
      throw badRequest(`No visits until ${longDate(borrower!.noVisitUntil)}: ${borrower!.noVisitReason}.`);
    // Twice on one day is a slip, whoever plans it: they are shown the one there is.
    const [same] = await tx
      .select({ id: caseVisits.id })
      .from(caseVisits)
      .where(
        and(
          eq(caseVisits.caseId, caseId),
          eq(caseVisits.assigneeId, input.assigneeId),
          eq(caseVisits.day, input.day),
          inArray(caseVisits.status, ["scheduled", "started"]),
        ),
      );
    if (same)
      throw new AppError(
        409,
        own
          ? "You already have a visit for this that day."
          : `${person.name} already has a visit for this that day.`,
        undefined,
        { visitId: same.id },
      );
    const [visit] = await tx
      .insert(caseVisits)
      .values({
        caseId,
        assigneeId: input.assigneeId,
        day: input.day,
        timeFrom: input.timeFrom,
        timeTo: input.timeTo,
        priority: input.priority,
        address,
        instructions: clean(input.instructions, 2000) || null,
        windowReason,
        createdBy: me.id,
      })
      .returning();
    await record(tx, me, caseId, own ? "Visit Added" : "Visit Scheduled", `${person.name}, ${when(visit!)}`, {
      reason: windowReason,
    });
    if (own)
      await tell(
        tx,
        row.managerId,
        me,
        caseId,
        "case_visit",
        `${me.name} added a visit for ${caseNumber(caseId)}`,
        when(visit!),
      );
    await tell(
      tx,
      input.assigneeId,
      me,
      caseId,
      "case_visit",
      `Visit for ${caseNumber(caseId)}`,
      when(visit!),
    );
    changed();
    return { id: visit!.id, message: own ? "Visit added." : "Visit scheduled." };
  });
}

/** Another day, time or person. Only a visit that has not started. */
export async function changeVisit(
  me: CurrentUser,
  id: number,
  input: Plan & { assigneeId: number; reason: string },
) {
  return transaction(async (tx) => {
    const { visit, row } = await visitFor(tx, me, id);
    await caseFor(tx, me, row.id, "cases.manage");
    if (visit.status !== "scheduled") throw badRequest("Only a visit that has not started can be changed.");
    const reason = clean(input.reason);
    if (!reason) throw badRequest("Say why it is being changed.", { reason: "Say why it is being changed." });
    const goes =
      input.assigneeId === visit.assigneeId
        ? { id: input.assigneeId, name: "That person" }
        : await assertAssignable(tx, me, input.assigneeId);
    if (goes.id !== visit.assigneeId || input.day !== visit.day) await assertNotOnLeave(tx, goes, input.day);
    const windowReason = checkPlan(input, await visitRules(tx));
    const next = { day: input.day, timeFrom: input.timeFrom, timeTo: input.timeTo };
    await tx
      .update(caseVisits)
      .set({
        ...next,
        assigneeId: input.assigneeId,
        windowReason,
        ...(input.day === visit.day ? {} : { movedFrom: visit.day, moveReason: reason }),
      })
      .where(eq(caseVisits.id, id));
    const names = new Map(
      (
        await tx
          .select({ id: users.id, name: users.name })
          .from(users)
          .where(inArray(users.id, [visit.assigneeId ?? 0, input.assigneeId]))
      ).map((u) => [u.id, u.name]),
    );
    const moved = input.assigneeId !== visit.assigneeId;
    const who = (pid: number | null) => names.get(pid ?? 0) ?? "Nobody";
    await record(
      tx,
      me,
      row.id,
      moved ? "Visit Reassigned" : "Visit Rescheduled",
      `${when(visit)} → ${when(next)}`,
      {
        before: { when: when(visit), person: who(visit.assigneeId) },
        after: { when: when(next), person: who(input.assigneeId) },
        reason,
      },
    );
    const no = caseNumber(row.id);
    await tell(
      tx,
      input.assigneeId,
      me,
      row.id,
      "case_visit",
      moved ? `Visit for ${no}` : `Visit for ${no} moved`,
      `${when(next)}. ${reason}`,
    );
    if (moved)
      await tell(
        tx,
        visit.assigneeId,
        me,
        row.id,
        "case_visit",
        `Visit for ${no} went to ${who(input.assigneeId)}`,
        reason,
      );
    changed();
    return { ok: true, message: moved ? "Visit reassigned." : "Visit rescheduled." };
  });
}

export async function cancelVisit(me: CurrentUser, id: number, rawReason: string) {
  return transaction(async (tx) => {
    const { visit, row } = await visitFor(tx, me, id);
    await caseFor(tx, me, row.id, "cases.manage");
    if (visit.status !== "scheduled") throw badRequest("Only a visit that has not started can be cancelled.");
    const reason = clean(rawReason);
    if (!reason)
      throw badRequest("Say why it is being cancelled.", { reason: "Say why it is being cancelled." });
    await tx
      .update(caseVisits)
      .set({ status: "cancelled", cancelReason: reason })
      .where(eq(caseVisits.id, id));
    await record(tx, me, row.id, "Visit Cancelled", when(visit), { reason });
    await tell(
      tx,
      visit.assigneeId,
      me,
      row.id,
      "case_visit",
      `Visit for ${caseNumber(row.id)} cancelled`,
      reason,
    );
    changed();
    return { ok: true, message: "Visit cancelled." };
  });
}

// ---------- at the door ----------

const describePlace = (c: { check: PlaceCheck; metres: number | null }) =>
  `${PLACE_CHECKS[c.check]}${c.metres === null ? "" : `, ${metresLabel(c.metres)}`}`;

/** Why starting needs a word of explanation. The screen shows these and asks for one. */
async function concerns(
  tx: Tx,
  visit: VisitRow,
  row: CaseRow,
  place: { check: PlaceCheck; metres: number | null },
) {
  const rules = await visitRules(tx);
  const now = nowTimeIst(clock.now());
  const out: string[] = [];
  if (outside(rules, now) && !visit.windowReason)
    out.push(`It is ${now}. Borrowers may be contacted from ${rules.windowFrom} to ${rules.windowTo}.`);
  if (place.check === "far") out.push(`You are ${metresLabel(place.metres!)} from the saved address.`);
  if (place.check === "weak") out.push("The GPS signal is weak here, so the place is uncertain.");
  if (place.check === "none") out.push("Your location could not be fetched.");
  if (rules.noticeDays > 0) {
    const [earlier] = await tx
      .select({ id: caseVisits.id })
      .from(caseVisits)
      .where(and(eq(caseVisits.caseId, row.id), inArray(caseVisits.status, ["completed", "unsuccessful"])))
      .limit(1);
    const latest = addDays(todayIst(clock.now()), -rules.noticeDays);
    // Not a thing to explain away: it has to be done first.
    if (!earlier && (!row.noticeOn || row.noticeOn > latest))
      throw badRequest(
        `The borrower must be told about the agency at least ${rules.noticeDays} day${rules.noticeDays === 1 ? "" : "s"} before the first visit. Ask your manager to record it on the case.`,
      );
  }
  return out;
}

export async function startVisit(me: CurrentUser, id: number, at: Location) {
  return transaction(async (tx) => {
    const { visit, row } = await visitFor(tx, me, id);
    if (visit.assigneeId !== me.id) throw forbidden("This visit belongs to someone else.");
    // A repeat after a lost connection is not an error.
    if (visit.status === "started") return { ok: true, message: "Visit already started." };
    if (visit.status !== "scheduled") throw badRequest("This visit is already over.");
    const today = todayIst(clock.now());
    if (visit.day > today)
      throw badRequest(`This visit is planned for ${longDate(visit.day)}. Ask your manager to move it.`);
    const [other] = await tx
      .select({ id: caseVisits.id, caseId: caseVisits.caseId })
      .from(caseVisits)
      .where(and(eq(caseVisits.assigneeId, me.id), eq(caseVisits.status, "started"), ne(caseVisits.id, id)));
    // With the visit to go back to, so the screen can open it.
    if (other)
      throw new AppError(400, `Finish your visit for ${caseNumber(other.caseId)} first.`, undefined, {
        visitId: other.id,
      });
    const [borrower] = await tx.select().from(borrowers).where(eq(borrowers.id, row.borrowerId));
    if (borrower!.noVisitUntil && today <= borrower!.noVisitUntil)
      throw badRequest(`No visits until ${longDate(borrower!.noVisitUntil)}: ${borrower!.noVisitReason}.`);

    const fix = cleanFix(at.fix);
    const pin =
      borrower!.lat !== null && borrower!.lng !== null ? { lat: borrower!.lat, lng: borrower!.lng } : null;
    const place = checkPlace(fix, pin, (await visitRules(tx)).mismatchMetres);
    const asks = await concerns(tx, visit, row, place);
    const reason = clean(at.reason);
    if (asks.length && !reason)
      throw new AppError(409, "Add a reason to start this visit.", undefined, { concerns: asks, place });
    await tx
      .update(caseVisits)
      .set({
        status: "started",
        startedAt: clock.now(),
        startLat: fix?.lat,
        startLng: fix?.lng,
        startAccuracy: fix?.accuracy,
        startCheck: place.check,
        startMetres: place.metres,
        startReason: asks.length ? reason : null,
      })
      .where(eq(caseVisits.id, id));
    await record(tx, me, row.id, "Visit Started", describePlace(place), {
      reason: asks.length ? reason : null,
    });
    await stageOnVisit(tx, me, row, await caseConfig(tx));
    changed();
    return { ok: true, message: "Visit started." };
  });
}

export type Result = {
  clientId: string;
  status: "completed" | "unsuccessful";
  outcome: string;
  remark: string;
  failReason: string;
  at: Fix | null;
  /** Why there is no photo, when the company asks for one. */
  photoReason?: string;
  /** This is the borrower's address: keep the place for the next visit. */
  pinHere: boolean;
  followUp: { day: string; reason: string } | null;
  promise: { amount: number; day: string; note: string } | null;
  paid: Paid | null;
};
type Paid = {
  amount: number;
  /** Null from a phone that still has the screens from before this was asked. */
  extent?: PaidExtent | null;
  day: string;
  channel: string;
  reference: string;
  note: string;
};

export async function submitVisit(me: CurrentUser, id: number, r: Result) {
  return transaction(async (tx) => {
    const { visit, row } = await visitFor(tx, me, id);
    if (visit.assigneeId !== me.id) throw forbidden("This visit belongs to someone else.");
    if (visit.status === "completed" || visit.status === "unsuccessful") {
      if (r.clientId && visit.clientId === r.clientId)
        return { ok: true, message: "Visit already submitted." };
      throw conflict("This visit was already submitted. Ask your manager to correct it.");
    }
    if (visit.status !== "started") throw badRequest("Start the visit first.");
    const config = await caseConfig(tx);
    const today = todayIst(clock.now());
    const remark = clean(r.remark, 4000);
    const done = r.status === "completed";
    if (done && !offered(config.lists.visitOutcomes, null).some((o) => o.value === r.outcome))
      throw badRequest("Choose the outcome.", { outcome: "Choose the outcome." });
    if (done && !remark) throw badRequest("Write what happened.", { remark: "Write what happened." });
    if (!done && !offered(config.lists.failReasons, null).some((o) => o.value === r.failReason))
      throw badRequest("Choose why it failed.", { failReason: "Choose why it failed." });
    if (!done && r.failReason === "Other" && !remark)
      throw badRequest("Write what happened.", { remark: "Write what happened." });

    // An outcome about money says how much, or the office has nothing to check.
    const asks = done ? outcomeAsks(r.outcome) : null;
    if (asks === "paid" && !r.paid) {
      const message = "Enter how much they paid.";
      throw badRequest(message, { paidAmount: message });
    }
    if (asks === "promise" && !r.promise) {
      const message = "Enter how much they promised, and by when.";
      throw badRequest(message, { promiseAmount: message });
    }
    if (asks === "followUp" && !r.followUp) {
      const message = "Say when to contact them again.";
      throw badRequest(message, { followUpDay: message });
    }

    const rules = await visitRules(tx);
    const [photos] = await tx
      .select({ n: count() })
      .from(caseVisitPhotos)
      .where(eq(caseVisitPhotos.visitId, id));
    const photoReason = clean(r.photoReason);
    if (rules.photo && !photos!.n && !photoReason) {
      const message = "Take a photo, or say why you can't.";
      throw badRequest(message, { photoReason: message });
    }

    const fix = cleanFix(r.at);
    const [borrower] = await tx.select().from(borrowers).where(eq(borrowers.id, row.borrowerId));
    const pin =
      borrower!.lat !== null && borrower!.lng !== null ? { lat: borrower!.lat, lng: borrower!.lng } : null;
    const place = checkPlace(fix, pin, rules.mismatchMetres);
    const outcome = done
      ? optionLabel(config.lists.visitOutcomes, r.outcome)
      : optionLabel(config.lists.failReasons, r.failReason);
    await tx
      .update(caseVisits)
      .set({
        status: r.status,
        outcome: done ? r.outcome : null,
        failReason: done ? null : r.failReason,
        remark: remark || null,
        endedAt: clock.now(),
        endLat: fix?.lat,
        endLng: fix?.lng,
        endAccuracy: fix?.accuracy,
        endCheck: place.check,
        endMetres: place.metres,
        clientId: r.clientId || null,
        photoReason: rules.photo && !photos!.n ? photoReason : null,
      })
      .where(eq(caseVisits.id, id));
    await record(
      tx,
      me,
      row.id,
      done ? "Visit Completed" : "Visit Unsuccessful",
      `${outcome}. ${describePlace(place)}${photos!.n ? `. ${photos!.n} photo${photos!.n === 1 ? "" : "s"}` : ""}`,
    );
    // Only from a clear reading, and never over a place someone already confirmed.
    if (r.pinHere && fix && !pin && place.check === "no_pin") await setPin(tx, me, row, fix, "From a visit");

    if (r.promise) await addPromise(tx, me, row, id, r.promise, !r.followUp, today);
    if (r.paid) await addPaid(tx, me, row, id, r.paid, today);
    if (r.followUp)
      await addFollowUp(tx, me, row, {
        ...r.followUp,
        ownerId: me.id,
        visitId: id,
        priority: visit.priority,
      });
    const no = caseNumber(row.id);
    // Proof the company expects. The reason given stays on the visit: notifications show on lock screens.
    const missing = [
      rules.photo && !photos!.n && "photo",
      visit.startLat === null && !fix && "location",
    ].filter(Boolean);
    const without = missing.length ? `, no ${missing.join(" or ")}` : "";
    // With nobody else in charge of the case, missing proof goes to the company's managers.
    const tellTo =
      missing.length && (!row.managerId || row.managerId === me.id)
        ? await activeManagerIds(tx)
        : [row.managerId];
    for (const userId of tellTo)
      await tell(
        tx,
        userId,
        me,
        row.id,
        "case_result",
        `${no}: visit ${done ? "completed" : "unsuccessful"}${without}`,
        missing.length ? `${outcome}. Open the case to see why.` : outcome,
      );
    changed();
    return { ok: true, message: "Visit submitted." };
  });
}

export const visitPhotoKey = (file: string) => `case_visits/${file}`;

/** Their own visit while it is under way: before it there is nothing to show, and after it nothing changes. */
async function visitInHand(tx: Tx, me: CurrentUser, id: number) {
  const { visit } = await visitFor(tx, me, id);
  if (visit.assigneeId !== me.id) throw forbidden("This visit belongs to someone else.");
  if (visit.status !== "started")
    throw badRequest(
      visit.status === "scheduled"
        ? "Start the visit first."
        : "This visit is submitted. Its photos stay as they are.",
    );
}

export async function addVisitPhoto(me: CurrentUser, id: number, jpeg: Uint8Array) {
  if (!isJpeg(jpeg)) throw badRequest("Take the photo again.");
  await transaction((tx) => visitInHand(tx, me, id)); // before spending time on the picture
  const photo = await reencodePhoto(jpeg); // also removes what the phone wrote into the file
  const storedName = `${crypto.randomUUID()}${photo.ext}`;
  await storage.put(visitPhotoKey(storedName), photo.bytes);
  try {
    return await transaction(async (tx) => {
      await visitInHand(tx, me, id); // locks the visit, so two at once cannot pass the limit
      const [had] = await tx
        .select({ n: count() })
        .from(caseVisitPhotos)
        .where(eq(caseVisitPhotos.visitId, id));
      if (had!.n >= MAX_VISIT_PHOTOS) throw badRequest(`A visit keeps up to ${MAX_VISIT_PHOTOS} photos.`);
      const [row] = await tx
        .insert(caseVisitPhotos)
        .values({
          visitId: id,
          storedName,
          mimeType: photo.mime,
          byteSize: photo.bytes.byteLength,
          sha256: sha256Hex(photo.bytes),
          takenBy: me.id,
        })
        .returning({ id: caseVisitPhotos.id });
      changed();
      return { id: row!.id, message: "Photo added." };
    });
  } catch (err) {
    await storage.delete(visitPhotoKey(storedName));
    throw err;
  }
}

export async function dropVisitPhoto(me: CurrentUser, id: number, photoId: number) {
  return transaction(async (tx) => {
    await visitInHand(tx, me, id);
    const [gone] = await tx
      .delete(caseVisitPhotos)
      .where(and(eq(caseVisitPhotos.id, photoId), eq(caseVisitPhotos.visitId, id)))
      .returning();
    if (!gone) throw notFound("Photo not found.");
    afterCommit(() => void storage.delete(visitPhotoKey(gone.storedName)));
    changed();
    return { ok: true, message: "Photo removed." };
  });
}

/** For whoever may open the visit. */
export async function visitPhoto(me: CurrentUser, id: number, photoId: number) {
  return transaction(async (tx) => {
    await visitFor(tx, me, id);
    const [row] = await tx
      .select()
      .from(caseVisitPhotos)
      .where(and(eq(caseVisitPhotos.id, photoId), eq(caseVisitPhotos.visitId, id)));
    if (!row || !storage.exists(visitPhotoKey(row.storedName))) throw notFound("Photo not found.");
    return row;
  });
}

/** Fix a submitted visit. What it said before stays in the history, with who changed it and why. */
export async function correctVisit(
  me: CurrentUser,
  id: number,
  input: { outcome: string; failReason: string; remark: string; reason: string },
) {
  return transaction(async (tx) => {
    const { visit, row } = await visitFor(tx, me, id);
    await caseFor(tx, me, row.id, "cases.close");
    if (visit.assigneeId === me.id && me.role !== "manager")
      throw forbidden("Someone else has to correct your own visit.");
    if (visit.status !== "completed" && visit.status !== "unsuccessful")
      throw badRequest("Only a submitted visit can be corrected.");
    const reason = clean(input.reason);
    if (!reason)
      throw badRequest("Say why it is being corrected.", { reason: "Say why it is being corrected." });
    const { lists } = await caseConfig(tx);
    const done = visit.status === "completed";
    const list = done ? lists.visitOutcomes : lists.failReasons;
    const had = done ? visit.outcome : visit.failReason;
    const chosen = done ? input.outcome : input.failReason;
    if (!offered(list, had).some((o) => o.value === chosen)) throw badRequest("Choose one from the list.");
    const remark = clean(input.remark, 4000);
    if (done && !remark) throw badRequest("Write what happened.", { remark: "Write what happened." });
    await tx
      .update(caseVisits)
      .set({
        ...(done ? { outcome: chosen } : { failReason: chosen }),
        remark: remark || null,
        correctedAt: clock.now(),
        correctedBy: me.id,
      })
      .where(eq(caseVisits.id, id));
    await record(tx, me, row.id, "Visit Corrected", when(visit), {
      before: { result: optionLabel(list, had), remark: visit.remark },
      after: { result: optionLabel(list, chosen), remark: remark || null },
      reason,
    });
    // A promise or payment the corrected outcome no longer asks for was recorded by mistake.
    const asks = done ? outcomeAsks(chosen) : null;
    const stale = (
      await tx
        .select()
        .from(casePayments)
        .where(and(eq(casePayments.visitId, id), inArray(casePayments.status, ["open", "unverified"])))
        .for("update")
    ).filter((p) => (p.kind === "promise" ? asks !== "promise" : asks !== "paid"));
    for (const p of stale) await withdrawPaymentIn(tx, me, p, reason);
    await tell(
      tx,
      visit.assigneeId,
      me,
      row.id,
      "case_visit",
      `Your visit for ${caseNumber(row.id)} was corrected`,
      reason,
    );
    changed();
    const taken = stale.map((p) => (p.kind === "promise" ? "promise" : "reported payment"));
    return {
      ok: true,
      message: taken.length
        ? `Visit corrected. Its ${[...new Set(taken)].join(" and ")} ${taken.length === 1 ? "was" : "were"} withdrawn.`
        : "Visit corrected.",
    };
  });
}

// ---------- promises, payments and follow-ups ----------

const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
function amountOf(n: number, field: string) {
  const amount = Math.round(n * 100) / 100;
  if (!Number.isFinite(amount) || amount <= 0 || amount >= 1e12)
    throw badRequest("Enter the amount.", { [field]: "Enter the amount." });
  return amount;
}

/** Twice what is due: the lender's figure can lag behind interest, but an extra digit is caught. */
function assertNotTooMuch(row: CaseRow, amount: number, field: string) {
  if (!row.amountDue || amount <= row.amountDue * 2) return;
  const message = `That is more than twice the ${rupees(row.amountDue)} due. Check the amount. If it is right, ask the case's manager to correct the amount due first.`;
  throw badRequest(message, { [field]: message });
}

export async function addPromise(
  tx: Tx,
  me: CurrentUser,
  row: CaseRow,
  visitId: number | null,
  p: { amount: number; day: string; note: string },
  remind: boolean,
  today = todayIst(clock.now()),
) {
  const amount = amountOf(p.amount, "promiseAmount");
  assertNotTooMuch(row, amount, "promiseAmount");
  if (!isIsoDate(p.day) || p.day < today)
    throw badRequest("Enter the day they promised to pay by, from today on.", {
      promiseDay: "Enter a day from today on.",
    });
  const [made] = await tx
    .insert(casePayments)
    .values({
      caseId: row.id,
      visitId,
      kind: "promise",
      status: "open",
      amount,
      day: p.day,
      note: clean(p.note, 1000) || null,
      createdBy: me.id,
    })
    .returning({ id: casePayments.id });
  await record(tx, me, row.id, "Payment Promised", `${rupees(amount)} by ${longDate(p.day)}`);
  if (remind)
    await addFollowUp(tx, me, row, {
      day: p.day,
      reason: `Check the promised payment of ${rupees(amount)}`,
      ownerId: row.assigneeId ?? me.id,
      visitId,
      priority: row.priority,
      paymentId: made!.id,
    });
}

export async function addPaid(
  tx: Tx,
  me: CurrentUser,
  row: CaseRow,
  visitId: number | null,
  p: Paid,
  today = todayIst(clock.now()),
) {
  const amount = amountOf(p.amount, "paidAmount");
  assertNotTooMuch(row, amount, "paidAmount");
  if (p.extent === "partial" && row.amountDue && amount >= row.amountDue) {
    const message = `That is all of the ${rupees(row.amountDue)} due. Choose Full payment, or check the amount.`;
    throw badRequest(message, { paidAmount: message });
  }
  if (!isIsoDate(p.day) || p.day > today)
    throw badRequest("Enter the day they say they paid, up to today.", {
      paidDay: "Enter a day up to today.",
    });
  // The same day a year back, compared as text: 29 February still works.
  if (p.day < `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`) {
    const message = "Check the year: that is more than a year ago.";
    throw badRequest(message, { paidDay: message });
  }
  // A card number has no place here. Twelve digits is a bank reference (UTR); sixteen is a card.
  const texts = [p.reference, p.note, p.channel].join(" ");
  if (/(?:\d[ -]?){15,19}/.test(texts))
    throw badRequest("That looks like a card number. Never enter card, UPI PIN or password details.");
  await tx.insert(casePayments).values({
    caseId: row.id,
    visitId,
    kind: "reported",
    status: "unverified",
    amount,
    extent: p.extent ?? null,
    day: p.day,
    channel: clean(p.channel, 100) || null,
    reference: clean(p.reference, 100) || null,
    note: clean(p.note, 1000) || null,
    createdBy: me.id,
  });
  const extent = p.extent ? `, ${PAID_EXTENTS[p.extent].toLowerCase()}` : "";
  await record(
    tx,
    me,
    row.id,
    "Payment Reported",
    `${rupees(amount)} on ${longDate(p.day)}${extent}, not verified`,
  );
  // Whoever may verify it hears of it. Never the person who reported it: they cannot verify it.
  for (const v of await viewersWhere(undefined, tx))
    if (v.id !== me.id && (await mayOnCase(tx, v, row.id, "cases.close")))
      await tell(tx, v.id, me, row.id, "case_payment", `${caseNumber(row.id)}: payment reported, to verify`);
}

/** A manager checks what was reported; the person who reported it never verifies it themself. */
export async function decidePayment(
  me: CurrentUser,
  id: number,
  status: "kept" | "broken" | "verified" | "rejected",
  rawNote: string,
) {
  return transaction(async (tx) => {
    const [p] = await tx.select().from(casePayments).where(eq(casePayments.id, id)).for("update");
    if (!p) throw notFound("Payment not found.");
    const promise = p.kind === "promise";
    const row = await visibleCase(tx, me, p.caseId);
    if (promise !== (status === "kept" || status === "broken")) throw badRequest("Choose a valid answer.");
    if (promise) {
      if (row.assigneeId !== me.id) await caseFor(tx, me, row.id, "cases.manage");
      // Like a payment, a promise is confirmed by someone else. Broken needs no one else.
      if (status === "kept" && p.createdBy === me.id && me.role !== "manager")
        throw forbidden("Someone else confirms a promise you noted. If they paid, record the payment.");
    } else {
      await caseFor(tx, me, row.id, "cases.close");
      if (p.createdBy === me.id && me.role !== "manager")
        throw forbidden("Someone else has to verify a payment you reported.");
    }
    if (p.status !== "open" && p.status !== "unverified") throw badRequest("This was already decided.");
    const note = clean(rawNote);
    if (status === "rejected" && !note) throw badRequest("Say why it could not be verified.");
    await tx
      .update(casePayments)
      .set({ status, decidedBy: me.id, decidedAt: clock.now(), decisionNote: note || null })
      .where(eq(casePayments.id, id));
    const event = {
      kept: "Promise Kept",
      broken: "Promise Broken",
      verified: "Payment Verified",
      rejected: "Payment Not Verified",
    }[status];
    await record(tx, me, row.id, event, `${rupees(p.amount)}, ${longDate(p.day)}`, {
      before: { status: p.status },
      after: { status },
      reason: note || null,
    });
    if (promise) await closePromiseFollowUp(tx, me, p, status === "kept" ? "Promise kept" : "Promise broken");
    // The whole amount due verified: worth saying, and worth telling whoever runs the case.
    let all = "";
    if (status === "verified" && row.amountDue) {
      const [sum] = await tx
        .select({ n: sql<number>`coalesce(sum(${casePayments.amount}), 0)::float8` })
        .from(casePayments)
        .where(and(eq(casePayments.caseId, row.id), eq(casePayments.status, "verified")));
      if (sum!.n >= row.amountDue && sum!.n - p.amount < row.amountDue) {
        all = " The full amount due is now verified.";
        await tell(
          tx,
          row.managerId,
          me,
          row.id,
          "case_payment",
          `${caseNumber(row.id)}: the full amount is verified`,
        );
      }
    }
    changed();
    return { ok: true, message: `${event}.${all}` };
  });
}

/** The reminder to check a promise has nothing left to check once the promise is decided or withdrawn. */
async function closePromiseFollowUp(
  tx: Tx,
  me: CurrentUser,
  p: typeof casePayments.$inferSelect,
  result: string | null,
) {
  const closed = await tx
    .update(caseFollowups)
    .set({
      status: result ? "done" : "cancelled",
      result: result ?? "The promise was withdrawn",
      doneAt: clock.now(),
      doneBy: me.id,
    })
    .where(and(eq(caseFollowups.paymentId, p.id), eq(caseFollowups.status, "open")))
    .returning({ id: caseFollowups.id });
  if (closed.length) await stageAfterFollowUps(tx, me, p.caseId, await caseConfig(tx));
}

const undecided = (p: typeof casePayments.$inferSelect) => p.status === "open" || p.status === "unverified";

/** Who may take a promise or payment back as a mistake: whoever noted it, and those who decide it. */
async function mayDecide(tx: Tx, me: CurrentUser, p: typeof casePayments.$inferSelect) {
  return mayOnCase(tx, me, p.caseId, p.kind === "promise" ? "cases.manage" : "cases.close");
}

/** Mark a promise or payment as a mistake. It stays in the history and counts in no total. */
export async function withdrawPaymentIn(
  tx: Tx,
  me: CurrentUser,
  p: typeof casePayments.$inferSelect,
  reason: string,
) {
  await tx
    .update(casePayments)
    .set({ status: "withdrawn", decidedBy: me.id, decidedAt: clock.now(), decisionNote: reason })
    .where(eq(casePayments.id, p.id));
  const promise = p.kind === "promise";
  await record(
    tx,
    me,
    p.caseId,
    promise ? "Promise Withdrawn" : "Payment Withdrawn",
    `${rupees(p.amount)}, ${longDate(p.day)}`,
    { before: { status: p.status }, after: { status: "withdrawn" }, reason },
  );
  if (promise) await closePromiseFollowUp(tx, me, p, null);
}

export async function withdrawPayment(me: CurrentUser, id: number, rawReason: string) {
  return transaction(async (tx) => {
    const [p] = await tx.select().from(casePayments).where(eq(casePayments.id, id)).for("update");
    if (!p) throw notFound("Payment not found.");
    await visibleCase(tx, me, p.caseId);
    if (p.createdBy !== me.id && !(await mayDecide(tx, me, p)))
      throw forbidden("Only whoever noted it, or someone who decides it, can withdraw it.");
    if (!undecided(p)) throw badRequest("This was already decided. Undo the decision first.");
    const reason = clean(rawReason);
    if (!reason) throw badRequest("Say why it is being withdrawn.", { reason: "Say why." });
    await withdrawPaymentIn(tx, me, p, reason);
    changed();
    return { ok: true, message: p.kind === "promise" ? "Promise withdrawn." : "Payment withdrawn." };
  });
}

/** Put a decided or withdrawn promise or payment back to be decided again. */
export async function reopenPayment(me: CurrentUser, id: number, rawReason: string) {
  return transaction(async (tx) => {
    const [p] = await tx.select().from(casePayments).where(eq(casePayments.id, id)).for("update");
    if (!p) throw notFound("Payment not found.");
    const row = await visibleCase(tx, me, p.caseId);
    await caseFor(tx, me, row.id, p.kind === "promise" ? "cases.manage" : "cases.close");
    if (undecided(p)) throw badRequest("This has not been decided yet.");
    const reason = clean(rawReason);
    if (!reason) throw badRequest("Say why the decision is being undone.", { reason: "Say why." });
    const back = p.kind === "promise" ? "open" : "unverified";
    await tx
      .update(casePayments)
      .set({ status: back, decidedBy: null, decidedAt: null, decisionNote: null })
      .where(eq(casePayments.id, id));
    await record(tx, me, row.id, "Decision Undone", `${rupees(p.amount)}, ${longDate(p.day)}`, {
      before: { status: p.status },
      after: { status: back },
      reason,
    });
    changed();
    return { ok: true, message: "Decision undone." };
  });
}

export async function addFollowUp(
  tx: Tx,
  me: CurrentUser,
  row: CaseRow,
  f: {
    day: string;
    reason: string;
    ownerId: number;
    visitId: number | null;
    priority: string | null;
    paymentId?: number;
  },
) {
  const reason = clean(f.reason);
  if (!isIsoDate(f.day) || f.day < todayIst(clock.now()))
    throw badRequest("Choose a follow-up day from today on.", { followUpDay: "Choose a day from today on." });
  if (!reason) throw badRequest("Say what to follow up on.", { followUpReason: "Say what to follow up on." });
  await tx.insert(caseFollowups).values({ caseId: row.id, ...f, reason, createdBy: me.id });
  await record(tx, me, row.id, "Follow-up Added", `${longDate(f.day)}: ${reason}`);
  await tell(
    tx,
    f.ownerId,
    me,
    row.id,
    "case_followup",
    `Follow-up on ${caseNumber(row.id)}`,
    longDate(f.day),
  );
  const [fresh] = await tx.select().from(cases).where(eq(cases.id, row.id));
  await stageOnFollowUp(tx, me, fresh!, await caseConfig(tx));
}

/** Their own follow-up, or one on a case they manage. */
async function followUpFor(tx: Tx, me: CurrentUser, id: number) {
  const [f] = await tx.select().from(caseFollowups).where(eq(caseFollowups.id, id)).for("update");
  if (!f) throw notFound("Follow-up not found.");
  const row = await visibleCase(tx, me, f.caseId);
  if (f.ownerId !== me.id && !(await mayOnCase(tx, me, row.id, "cases.manage")))
    throw forbidden("This follow-up belongs to someone else.");
  if (f.status !== "open") throw badRequest("This follow-up is already done.");
  return { f, row };
}

export async function finishFollowUp(me: CurrentUser, id: number, rawResult: string) {
  return transaction(async (tx) => {
    const { f, row } = await followUpFor(tx, me, id);
    const result = clean(rawResult, 2000);
    if (!result) throw badRequest("Write what came of it.", { result: "Write what came of it." });
    await tx
      .update(caseFollowups)
      .set({ status: "done", result, doneAt: clock.now(), doneBy: me.id })
      .where(eq(caseFollowups.id, id));
    await record(tx, me, row.id, "Follow-up Done", f.reason, { reason: result });
    await stageAfterFollowUps(tx, me, row.id, await caseConfig(tx));
    changed();
    return { ok: true, message: "Follow-up done." };
  });
}

export async function moveFollowUp(me: CurrentUser, id: number, day: string, rawReason: string) {
  return transaction(async (tx) => {
    const { f, row } = await followUpFor(tx, me, id);
    const reason = clean(rawReason);
    if (!isIsoDate(day) || day < todayIst(clock.now()))
      throw badRequest("Choose a day from today on.", { day: "Choose a day from today on." });
    if (!reason) throw badRequest("Say why it is being moved.", { reason: "Say why it is being moved." });
    await tx.update(caseFollowups).set({ day }).where(eq(caseFollowups.id, id));
    await record(tx, me, row.id, "Follow-up Moved", `${longDate(f.day)} → ${longDate(day)}`, {
      before: { day: f.day },
      after: { day },
      reason,
    });
    if (f.ownerId !== me.id)
      await tell(
        tx,
        f.ownerId,
        me,
        row.id,
        "case_followup",
        `Follow-up on ${caseNumber(row.id)} moved`,
        longDate(day),
      );
    changed();
    return { ok: true, message: "Follow-up moved." };
  });
}
