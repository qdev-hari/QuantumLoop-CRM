// Field sales business rules (SPEC 8, app.py L3334-3918).
import { LOCATION_STATUSES, NO_CARD_REASONS, VISIT_OUTCOMES, VISIT_STATUSES } from "@crm/shared/enums";
import { isIsoDate, isTime, nowTimeIst, todayIst } from "@crm/shared/time";
import { and, asc, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, type Tx } from "../../db/client";
import {
  companies,
  contacts,
  fieldVisitPhotos,
  fieldVisits,
  fieldWorkSessions,
  leads,
  users,
} from "../../db/schema";
import { logActivity, logLeadEvent } from "../../lib/audit";
import type { CurrentUser } from "../../lib/context";
import { badRequest, conflict, forbidden, found, notFound } from "../../lib/errors";
import { isJpeg, reencodePhoto, sha256Hex } from "../../lib/images";
import { storage } from "../../lib/storage";
import { transaction } from "../../lib/tx";
import { visibleLeads } from "../leads/policy";
import { activeSession, autoEndAt, clock } from "./sessions";

export const PHOTO_DIR = "field_visit_photos";
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const PHOTO_MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

const executive = alias(users, "executive");
const creator = alias(users, "creator");
const reviewer = alias(users, "reviewer");

// ---------- Reading ----------

/** A visit with the names the screens and the event log need (app.py _get_field_visit). */
export async function getVisit(tx: Tx, id: number, lock = false) {
  if (lock)
    await tx.select({ id: fieldVisits.id }).from(fieldVisits).where(eq(fieldVisits.id, id)).for("update");
  const row = (
    await tx
      .select({
        visit: fieldVisits,
        leadName: leads.name,
        leadPhone: leads.phone,
        leadEmail: leads.email,
        leadDesignation: leads.designation,
        leadContactId: leads.contactId,
        companyName: companies.name,
        executiveName: executive.name,
        creatorName: creator.name,
        reviewerName: reviewer.name,
      })
      .from(fieldVisits)
      .leftJoin(leads, eq(leads.id, fieldVisits.leadId))
      .leftJoin(companies, eq(companies.id, fieldVisits.companyId))
      .leftJoin(executive, eq(executive.id, fieldVisits.assignedTo))
      .leftJoin(creator, eq(creator.id, fieldVisits.createdBy))
      .leftJoin(reviewer, eq(reviewer.id, fieldVisits.reviewedBy))
      .where(eq(fieldVisits.id, id))
      .limit(1)
  )[0];
  if (!row) return null;
  const { visit, ...names } = row;
  return { ...visit, ...names };
}
export type VisitRow = NonNullable<Awaited<ReturnType<typeof getVisit>>>;

export function canAccessVisit(
  user: Pick<CurrentUser, "id" | "role">,
  visit: { assignedTo: number | null } | null,
) {
  return !!visit && (user.role === "manager" || visit.assignedTo === user.id);
}

/** The visit if the user may see it, else 404 (SPEC 8.1). */
export async function accessibleVisit(tx: Tx, user: CurrentUser, id: number, lock = false) {
  const visit = await getVisit(tx, id, lock);
  if (!canAccessVisit(user, visit)) throw notFound("Visit not found or not available to your account.");
  return visit!;
}

export function visitTitle(v: { companyName: string | null; leadName: string | null }) {
  return v.companyName || v.leadName || "Field visit";
}

/** _log_field_visit_event: lead timeline, company activity, field_visit activity — same transaction. */
export async function logVisitEvent(
  tx: Tx,
  user: CurrentUser,
  visit: {
    id: number;
    leadId: number | null;
    companyId: number | null;
    companyName: string | null;
    leadName: string | null;
  },
  event: string,
  detail = "",
) {
  if (visit.leadId) await logLeadEvent(tx, user, visit.leadId, event, detail);
  if (visit.companyId)
    await logActivity(tx, user, event, "company", visit.companyId, visit.companyName ?? "", detail);
  await logActivity(
    tx,
    user,
    event,
    "field_visit",
    visit.id,
    visit.companyName || visit.leadName || `Visit ${visit.id}`,
    detail,
  );
}

// ---------- Work sessions ----------

export async function startSession(user: CurrentUser, now: Date = clock.now()) {
  if (user.role !== "field_sales") throw forbidden("Only a Field Sales Executive can start field work.");
  const today = todayIst(now);
  return transaction(async (tx) => {
    const existing = (
      await tx
        .select({ id: fieldWorkSessions.id })
        .from(fieldWorkSessions)
        .where(and(eq(fieldWorkSessions.userId, user.id), eq(fieldWorkSessions.workDate, today)))
    )[0];
    if (existing) throw conflict("Today's field-work session has already been started.");
    if (now.getTime() >= autoEndAt(today).getTime())
      throw conflict("A field-work session cannot be started after the 6:30 p.m. automatic close time.");
    const inserted = await tx
      .insert(fieldWorkSessions)
      .values({ userId: user.id, workDate: today, startedAt: now, status: "active", createdAt: now })
      .onConflictDoNothing()
      .returning();
    if (!inserted[0]) throw conflict("Today's field-work session has already been started.");
    await logActivity(tx, user, "Field Work Started", "field_session", null, user.name, today);
    return {
      ok: true,
      message: "Field work started. Check in when you arrive at your first visit.",
      session: inserted[0],
    };
  });
}

export async function endSession(user: CurrentUser, now: Date = clock.now()) {
  if (user.role !== "field_sales") throw forbidden("Only a Field Sales Executive can end field work.");
  return transaction(async (tx) => {
    const session = await activeSession(tx, user.id, now);
    if (!session) throw conflict("There is no active field-work session.");
    const open = (
      await tx
        .select({ id: fieldVisits.id })
        .from(fieldVisits)
        .where(and(eq(fieldVisits.sessionId, session.id), eq(fieldVisits.status, "checked_in")))
        .orderBy(asc(fieldVisits.id))
        .limit(1)
    )[0];
    if (open)
      throw conflict("Complete your checked-in visit before ending field work.", { visitId: open.id });
    await tx
      .update(fieldWorkSessions)
      .set({ endedAt: now, endSource: "executive", status: "closed" })
      .where(eq(fieldWorkSessions.id, session.id));
    await logActivity(tx, user, "Field Work Ended", "field_session", session.id, user.name, todayIst(now));
    return { ok: true, message: "Field work ended for today." };
  });
}

// ---------- Visits ----------

export type CreateVisitInput = {
  assignedTo: number | null;
  leadId: number | null;
  companyId: number | null;
  scheduledDate: string;
  scheduledTime: string;
  locationAddress: string;
  purpose: string;
  contactPerson: string;
};

export async function createVisit(user: CurrentUser, input: CreateVisitInput, now: Date = clock.now()) {
  return transaction(async (tx) => {
    let assignedTo: number;
    let origin: "manager_assigned" | "executive_initiated";
    if (user.role === "manager") {
      const exec = input.assignedTo
        ? (
            await tx
              .select({ id: users.id })
              .from(users)
              .where(and(eq(users.id, input.assignedTo), eq(users.role, "field_sales")))
          )[0]
        : undefined;
      if (!exec)
        throw badRequest("Choose a valid Field Sales Executive.", {
          assignedTo: "Choose a valid Field Sales Executive.",
        });
      assignedTo = exec.id;
      origin = "manager_assigned";
    } else if (user.role === "field_sales") {
      if (!(await activeSession(tx, user.id, now)))
        throw conflict("Start Field Work before creating an independent visit.", { reason: "no_session" });
      assignedTo = user.id;
      origin = "executive_initiated";
    } else {
      throw forbidden("Only managers and Field Sales Executives can access that.");
    }

    let companyId = input.companyId;
    let lead: { id: number; companyId: number | null } | undefined;
    if (input.leadId) {
      // v2 (SPEC S7): the lead must already be visible to the creator.
      lead = (
        await tx
          .select({ id: leads.id, companyId: leads.companyId })
          .from(leads)
          .where(and(eq(leads.id, input.leadId), visibleLeads(user)))
      )[0];
      if (!lead)
        throw badRequest("The selected lead was not found.", { leadId: "The selected lead was not found." });
      if (lead.companyId) companyId = lead.companyId;
    }
    const company = companyId
      ? (await tx.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId)))[0]
      : undefined;
    if (!lead && !company) throw badRequest("Select an existing lead or company.");

    const scheduledDate = input.scheduledDate || todayIst(now);
    const scheduledTime = input.scheduledTime || nowTimeIst(now);
    if (!isIsoDate(scheduledDate))
      throw badRequest("Enter a valid visit date.", { scheduledDate: "Enter a valid visit date." });
    if (!isTime(scheduledTime))
      throw badRequest("Enter a valid visit time.", { scheduledTime: "Enter a valid visit time." });
    if (!input.locationAddress || !input.purpose)
      throw badRequest("Visit location and purpose are required.");

    const created = (
      await tx
        .insert(fieldVisits)
        .values({
          leadId: lead?.id ?? null,
          companyId: company?.id ?? null,
          assignedTo,
          createdBy: user.id,
          origin,
          scheduledDate,
          scheduledTime,
          locationAddress: input.locationAddress,
          purpose: input.purpose,
          contactPerson: input.contactPerson,
          status: "scheduled",
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: fieldVisits.id })
    )[0]!;
    const visit = (await getVisit(tx, created.id))!;
    const originLabel = origin === "manager_assigned" ? "Manager Assigned" : "Executive Initiated";
    await logVisitEvent(
      tx,
      user,
      visit,
      "Field Visit Created",
      `${originLabel} · ${scheduledDate} ${scheduledTime}`,
    );
    return { ok: true, message: "Field visit created.", id: created.id };
  });
}

function assertAssignee(user: CurrentUser, visit: VisitRow, message: string) {
  if (user.role !== "field_sales" || visit.assignedTo !== user.id) throw forbidden(message);
}

function toNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).trim());
  return Number.isFinite(n) ? n : null;
}

/** Location rules at check-in (SPEC 8.3). */
export function cleanLocation(input: {
  locationStatus?: unknown;
  latitude?: unknown;
  longitude?: unknown;
  accuracy?: unknown;
}) {
  let status =
    typeof input.locationStatus === "string" && input.locationStatus ? input.locationStatus : "unavailable";
  if (!(LOCATION_STATUSES as readonly string[]).includes(status)) status = "error";
  let lat = toNumber(input.latitude);
  let lng = toNumber(input.longitude);
  let accuracy = toNumber(input.accuracy);
  const valid =
    lat !== null &&
    lng !== null &&
    accuracy !== null &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180 &&
    accuracy >= 0 &&
    accuracy <= 100000;
  if (status === "captured" && !valid) status = "error";
  if (status !== "captured" || !valid) lat = lng = accuracy = null;
  return { status, lat, lng, accuracy };
}

export async function checkIn(
  user: CurrentUser,
  id: number,
  input: { locationStatus?: unknown; latitude?: unknown; longitude?: unknown; accuracy?: unknown },
  now: Date = clock.now(),
) {
  return transaction(async (tx) => {
    const visit = await accessibleVisit(tx, user, id, true);
    assertAssignee(user, visit, "Only the assigned executive can check in.");
    if (visit.status !== "scheduled") throw conflict("This visit cannot be checked in again.");
    const session = await activeSession(tx, user.id, now);
    if (!session) throw conflict("Start Field Work before checking in.", { reason: "no_session" });
    const loc = cleanLocation(input);
    await tx
      .update(fieldVisits)
      .set({
        status: "checked_in",
        sessionId: session.id,
        checkinAt: now,
        checkinLat: loc.lat,
        checkinLng: loc.lng,
        checkinAccuracy: loc.accuracy,
        locationStatus: loc.status,
        updatedAt: now,
      })
      .where(eq(fieldVisits.id, id));
    await logVisitEvent(tx, user, visit, "Field Visit Check-in", `Location: ${loc.status}`);
    return {
      ok: true,
      message: "Checked in. Complete the visit before ending field work.",
      locationStatus: loc.status,
    };
  });
}

export type CompleteInput = {
  contactName: string;
  contactDesignation: string;
  contactPhone: string;
  contactEmail: string;
  peopleMet: string;
  discussion: string;
  outcome: string;
  notes: string;
  nextAction: string;
  followUpDate: string;
  noCardReason: string;
  noCardExplanation: string;
  officePhoto: Uint8Array | null;
  cardPhoto: Uint8Array | null;
};

function checkPhoto(bytes: Uint8Array | null) {
  if (!bytes) return;
  if (bytes.length > MAX_PHOTO_BYTES) throw badRequest("The captured image is larger than 8 MB.");
  if (!isJpeg(bytes)) throw badRequest("The captured evidence is not a valid JPEG image.");
}

async function photoExists(tx: Tx, visitId: number, photoType: string) {
  const r = await tx
    .select({ id: fieldVisitPhotos.id })
    .from(fieldVisitPhotos)
    .where(and(eq(fieldVisitPhotos.visitId, visitId), eq(fieldVisitPhotos.photoType, photoType)))
    .limit(1);
  return r.length > 0;
}

/** Only non-blank values (SPEC C1: blank visit values never overwrite lead or contact values). */
function given<T extends Record<string, string>>(values: T): Partial<T> {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== "")) as Partial<T>;
}

function newPhotoName(ext: string) {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}${ext}`;
}

/** SPEC 8.4. Validates, re-encodes photos, then does all database work in one transaction. */
export async function completeVisit(
  user: CurrentUser,
  id: number,
  input: CompleteInput,
  now: Date = clock.now(),
) {
  // Validation before any expensive work, in the Flask order.
  const visit = await accessibleVisit(db, user, id);
  assertAssignee(user, visit, "Only the assigned executive can complete this visit.");
  validateCompletion(visit, input);
  checkPhoto(input.officePhoto);
  checkPhoto(input.cardPhoto);
  const hasOffice = !!input.officePhoto || (await photoExists(db, id, "office"));
  const hasCard = !!input.cardPhoto || (await photoExists(db, id, "visiting_card"));
  if (!hasOffice) throw badRequest("Capture an office photo with the camera before completing the visit.");
  if (
    !hasCard &&
    (!(NO_CARD_REASONS as readonly string[]).includes(input.noCardReason) || !input.noCardExplanation)
  )
    throw badRequest("Capture the visiting card, or choose a reason and enter an explanation.");

  // Re-encode outside the transaction (it spawns a converter process).
  const encoded: Array<{ photoType: string; bytes: Uint8Array; mime: string; name: string }> = [];
  for (const [photoType, raw] of [
    ["office", input.officePhoto],
    ["visiting_card", input.cardPhoto],
  ] as const) {
    if (!raw) continue;
    const e = await reencodePhoto(raw);
    encoded.push({ photoType, bytes: e.bytes, mime: e.mime, name: newPhotoName(e.ext) });
  }

  const written: string[] = [];
  try {
    return await transaction(async (tx) => {
      const current = await accessibleVisit(tx, user, id, true);
      validateCompletion(current, input); // re-check under the row lock

      let noCardReason = input.noCardReason;
      let noCardExplanation = input.noCardExplanation;
      if (input.cardPhoto) {
        noCardReason = "";
        noCardExplanation = "";
      }
      for (const p of encoded) {
        await tx.insert(fieldVisitPhotos).values({
          visitId: id,
          photoType: p.photoType,
          storedName: p.name,
          mimeType: p.mime,
          byteSize: p.bytes.length,
          sha256: sha256Hex(p.bytes),
          capturedAt: now,
          createdAt: now,
        });
      }
      await tx
        .update(fieldVisits)
        .set({
          status: "review_pending",
          completedAt: current.completedAt ?? now,
          contactPerson: input.contactName,
          contactDesignation: input.contactDesignation,
          contactPhone: input.contactPhone,
          contactEmail: input.contactEmail,
          peopleMet: input.peopleMet,
          discussion: input.discussion,
          outcome: input.outcome,
          notes: input.notes,
          nextAction: input.nextAction,
          followUpDate: input.followUpDate || null,
          noCardReason,
          noCardExplanation,
          submittedAt: now,
          reviewStatus: "pending",
          reviewedBy: null,
          reviewedAt: null,
          updatedAt: now,
        })
        .where(eq(fieldVisits.id, id));

      const values = given({
        name: input.contactName,
        designation: input.contactDesignation,
        phone: input.contactPhone,
        email: input.contactEmail,
      });
      if (current.leadId) {
        await tx
          .update(leads)
          .set({
            ...values,
            ...(input.followUpDate ? { followUpDate: input.followUpDate } : {}),
            updatedAt: now,
          })
          .where(eq(leads.id, current.leadId));
        if (current.leadContactId)
          await tx
            .update(contacts)
            .set({ ...values, updatedAt: now })
            .where(eq(contacts.id, current.leadContactId));
      } else if (current.companyId) {
        const existing = (
          await tx
            .select({ id: contacts.id })
            .from(contacts)
            .where(
              and(
                eq(contacts.companyId, current.companyId),
                sql`lower(${contacts.name}) = lower(${input.contactName})`,
              ),
            )
            .orderBy(asc(contacts.id))
            .limit(1)
        )[0];
        if (existing) {
          const { name: _name, ...rest } = values;
          await tx
            .update(contacts)
            .set({ ...rest, updatedAt: now })
            .where(eq(contacts.id, existing.id));
        } else {
          await tx.insert(contacts).values({
            companyId: current.companyId,
            name: input.contactName,
            designation: input.contactDesignation,
            phone: input.contactPhone,
            email: input.contactEmail,
            isPrimary: false,
            createdAt: now,
            updatedAt: now,
          });
        }
      }

      const detail = `Outcome: ${input.outcome}${input.nextAction ? ` · Next: ${input.nextAction}` : ""}`;
      await logVisitEvent(tx, user, current, "Field Visit Submitted", detail);

      // Files last, so a database failure above never leaves files behind; if the commit itself
      // fails, the catch below removes what was written (SPEC C13).
      for (const p of encoded) {
        const key = `${PHOTO_DIR}/${p.name}`;
        await storage.put(key, p.bytes);
        written.push(key);
      }
      return { ok: true, message: "Visit submitted for manager review.", photos: encoded.length };
    });
  } catch (err) {
    for (const key of written) await storage.delete(key);
    throw err;
  }
}

function validateCompletion(visit: VisitRow, input: CompleteInput) {
  if (visit.status !== "checked_in" && visit.status !== "needs_correction")
    throw conflict("Check in before completing this visit.");
  // v2 (SPEC C2): the visit only needs its session, not an active one.
  if (visit.status === "checked_in" && !visit.sessionId)
    throw conflict("The field-work session used for this check-in is no longer active.");
  if (!input.peopleMet || !input.discussion || !input.outcome || !input.contactName)
    throw badRequest("Contact name, people met, discussion, and visit outcome are required.");
  // v2 (SPEC C4): the outcome must be one of the listed outcomes.
  if (!(VISIT_OUTCOMES as readonly string[]).includes(input.outcome))
    throw badRequest("Choose a valid visit outcome.", { outcome: "Choose a valid visit outcome." });
  if (input.followUpDate && !isIsoDate(input.followUpDate))
    throw badRequest("Enter a valid follow-up date.", { followUpDate: "Enter a valid follow-up date." });
  if (input.noCardReason && !(NO_CARD_REASONS as readonly string[]).includes(input.noCardReason))
    throw badRequest("Choose a valid reason for the missing visiting card.");
}

export async function reviewVisit(
  user: CurrentUser,
  id: number,
  action: string,
  comment: string,
  now: Date = clock.now(),
) {
  return transaction(async (tx) => {
    const visit = found(await getVisit(tx, id, true), "This visit is not waiting for review.");
    // v2 (SPEC C3): the status must also be review_pending.
    if (visit.reviewStatus !== "pending" || visit.status !== "review_pending")
      throw conflict("This visit is not waiting for review.");
    if (action === "return" && !comment)
      throw badRequest("Enter a correction comment before returning the visit.", {
        comment: "Enter a correction comment before returning the visit.",
      });
    if (action !== "accept" && action !== "return")
      throw badRequest("Choose Accept or Return for correction.");
    const accept = action === "accept";
    await tx
      .update(fieldVisits)
      .set({
        status: accept ? "completed" : "needs_correction",
        reviewStatus: accept ? "accepted" : "returned",
        reviewedBy: user.id,
        reviewedAt: now,
        reviewComment: comment,
        updatedAt: now,
      })
      .where(eq(fieldVisits.id, id));
    await logVisitEvent(tx, user, visit, accept ? "Field Visit Accepted" : "Field Visit Returned", comment);
    return { ok: true, message: accept ? "Visit accepted." : "Visit returned for correction." };
  });
}

// ---------- Photos ----------

/** Storage key of a photo, falling back to the same stem with another image extension. */
export function resolvePhotoKey(storedName: string): string | null {
  const exact = `${PHOTO_DIR}/${storedName}`;
  try {
    if (storage.exists(exact)) return exact;
    const stem = storedName.replace(/\.[^./\\]+$/, "");
    for (const ext of Object.keys(PHOTO_MIME)) {
      const key = `${PHOTO_DIR}/${stem}${ext}`;
      if (storage.exists(key)) return key;
    }
  } catch {
    // an invalid key (path outside storage) is treated as missing
  }
  return null;
}

export function photoMime(key: string, stored: string) {
  const ext = key.slice(key.lastIndexOf(".")).toLowerCase();
  return PHOTO_MIME[ext] ?? stored;
}

export const VISIT_STATUS_SET = new Set<string>(VISIT_STATUSES);
