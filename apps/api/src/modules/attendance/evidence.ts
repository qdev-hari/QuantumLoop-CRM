// Punching with a selfie and a location, for companies that ask for them. The photo comes from the camera
// (the screen has no file picker) and the location is read when the person taps, never in between. If
// either cannot be given the person says why, and the punch waits for someone to look at it.
import type { AttendanceMode } from "@crm/shared/attendance";
import { todayIst } from "@crm/shared/time";
import { and, desc, eq } from "drizzle-orm";
import { db } from "../../db/client";
import { attendancePunches, users } from "../../db/schema";
import { logActivity } from "../../lib/audit";
import { badRequest, forbidden, notFound } from "../../lib/errors";
import { isJpeg, reencodePhoto } from "../../lib/images";
import { type Ids, within } from "../../lib/scope";
import { storage } from "../../lib/storage";
import { transaction } from "../../lib/tx";
import { cleanFix, type Fix } from "../cases/visits";
import { notify } from "../notifications/service";
import {
  type Actor,
  changed,
  decidersFor,
  getSettings,
  mayDecideOwn,
  myToday,
  punchIn,
  punchOut,
  refuseDuringVisit,
} from "./service";

export const PHOTO_MAX_BYTES = 4 * 1024 * 1024;
export const punchPhotoKey = (file: string) => `attendance/${file}`;

/** Does this company ask for anything when punching? */
export async function evidenceNeeded(kind: "in" | "out") {
  const s = await getSettings();
  return { selfie: kind === "in" ? s.selfieIn : s.selfieOut, location: s.location };
}

/** The plain buttons are closed when evidence is asked for, or they would be a way round it. */
export async function refuseWithoutEvidence(kind: "in" | "out") {
  const need = await evidenceNeeded(kind);
  if (need.selfie || need.location)
    throw badRequest(
      `Your company asks for ${[need.selfie && "a selfie", need.location && "your location"].filter(Boolean).join(" and ")}.`,
    );
}

export async function punch(
  me: Actor,
  input: {
    kind: "in" | "out";
    mode: AttendanceMode;
    photo: Uint8Array | null;
    fix: Fix | null;
    note: string;
  },
  now = new Date(),
) {
  // Before the photo is kept: a refused punch-out leaves nothing behind.
  if (input.kind === "out") await refuseDuringVisit(me.id);
  const need = await evidenceNeeded(input.kind);
  const fix = cleanFix(input.fix);
  if (input.photo && !isJpeg(input.photo)) throw badRequest("Take the photo again.");
  const missing = [
    need.selfie && !input.photo && "the selfie",
    need.location && !fix && "your location",
  ].filter(Boolean);
  const note = input.note.trim().slice(0, 500);
  if (missing.length && !note)
    throw badRequest(`Say why ${missing.join(" and ")} could not be taken.`, { note: "Say why." });
  let file: string | null = null;
  if (input.photo) {
    const encoded = await reencodePhoto(input.photo);
    file = `${todayIst(now).slice(0, 7)}/${crypto.randomUUID()}${encoded.ext}`;
    await storage.put(punchPhotoKey(file), encoded.bytes);
  }
  try {
    await transaction(async (tx) => {
      // Refuses a second punch-in while one is open; then nothing here is kept either.
      if (input.kind === "in") await punchIn(me, input.mode, now);
      else await punchOut(me, now);
      await tx.insert(attendancePunches).values({
        userId: me.id,
        day: todayIst(now),
        kind: input.kind,
        at: now,
        lat: fix?.lat,
        lng: fix?.lng,
        accuracy: fix?.accuracy,
        photo: file,
        note: missing.length ? note : null,
        needsReview: missing.length > 0,
      });
      if (!missing.length) return;
      const without = [need.selfie && !input.photo && "a selfie", need.location && !fix && "a location"]
        .filter(Boolean)
        .join(" or ");
      for (const userId of await decidersFor(me.id, tx))
        await notify(tx, {
          userId,
          kind: "attendance_missing",
          actorId: me.id,
          title: `${me.name} punched ${input.kind} without ${without}`,
          body: note,
        });
    });
  } catch (err) {
    if (file) await storage.delete(punchPhotoKey(file));
    throw err;
  }
  return myToday(me.id, now);
}

const columns = {
  id: attendancePunches.id,
  userId: attendancePunches.userId,
  name: users.name,
  day: attendancePunches.day,
  kind: attendancePunches.kind,
  at: attendancePunches.at,
  lat: attendancePunches.lat,
  lng: attendancePunches.lng,
  accuracy: attendancePunches.accuracy,
  photo: attendancePunches.photo,
  note: attendancePunches.note,
  needsReview: attendancePunches.needsReview,
  reviewedAt: attendancePunches.reviewedAt,
};
const show = <T extends { photo: string | null }>({ photo, ...p }: T) => ({ ...p, hasPhoto: photo !== null });

export async function punchesOn(userId: number, day: string) {
  const rows = await db
    .select(columns)
    .from(attendancePunches)
    .innerJoin(users, eq(users.id, attendancePunches.userId))
    .where(and(eq(attendancePunches.userId, userId), eq(attendancePunches.day, day)))
    .orderBy(attendancePunches.at);
  return rows.map(show);
}

export async function punchesToReview(only: Ids) {
  const rows = await db
    .select(columns)
    .from(attendancePunches)
    .innerJoin(users, eq(users.id, attendancePunches.userId))
    .where(eq(attendancePunches.needsReview, true))
    .orderBy(desc(attendancePunches.at));
  return rows.filter((r) => within(only, r.userId)).map(show);
}

export async function reviewPunch(me: Actor, id: number, note: string, only: Ids) {
  await transaction(async (tx) => {
    const [row] = await tx.select().from(attendancePunches).where(eq(attendancePunches.id, id)).for("update");
    if (!row || !within(only, row.userId)) throw notFound("That punch was not found.");
    if (row.userId === me.id && !(await mayDecideOwn(tx, me)))
      throw forbidden("Someone else has to look at your own punches.");
    if (!row.needsReview) return;
    await tx
      .update(attendancePunches)
      .set({ needsReview: false, reviewedBy: me.id, reviewedAt: new Date() })
      .where(eq(attendancePunches.id, id));
    const [person] = await tx.select({ name: users.name }).from(users).where(eq(users.id, row.userId));
    await logActivity(
      tx,
      me,
      "Reviewed Punch",
      "attendance",
      id,
      `${person?.name ?? "Someone"} ${row.day}`,
      `Punch ${row.kind}: ${row.note ?? ""}`,
      {
        reason: note.trim().slice(0, 500) || null,
      },
    );
    changed();
  });
}

export async function punchPhoto(id: number, meId: number, seen: Ids) {
  const [row] = await db.select().from(attendancePunches).where(eq(attendancePunches.id, id));
  if (
    !row?.photo ||
    (row.userId !== meId && !within(seen, row.userId)) ||
    !storage.exists(punchPhotoKey(row.photo))
  )
    throw notFound("Photo not found.");
  return row.photo;
}
