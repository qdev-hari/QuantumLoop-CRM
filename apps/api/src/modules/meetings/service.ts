// Google Meet meetings started or scheduled from the CRM.
//
// A meeting is made by one person, with their Google account, and has a list of colleagues. Each of
// them sees it on the Reminders page, gets it in their own CRM calendar in Google (the calendar
// sync), and is told by notification and email: when invited, and five minutes before it starts.
// Only the people in a meeting can read it; only its maker can change or cancel it.
import { isIsoDate, isTime, istToDate, longDate, todayIst } from "@crm/shared/time";
import { and, asc, sql as dsql, eq, gt, gte, inArray, isNull, lt, lte } from "drizzle-orm";
import { db, type Tx } from "../../db/client";
import { calendarConnections, meetingPeople, meetings, notifications, users } from "../../db/schema";
import { logActivity } from "../../lib/audit";
import type { CurrentUser } from "../../lib/context";
import { AppError, badRequest, forbidden, notFound } from "../../lib/errors";
import { pushCounts } from "../../lib/realtime";
import { afterCommit, transaction } from "../../lib/tx";
import {
  accessToken,
  calendarAvailable,
  createMeetSpace,
  forgetAccessToken,
  GoogleError,
  MEET_SCOPE,
  type MeetSpace,
} from "../calendar/google";
import { unseal } from "../calendar/secrets";
import { requestSync } from "../calendar/sync";
import { chatGroup, chatPeer, newClientId, sendMessage } from "../chat/service";
import { notify } from "../notifications/service";
import { fromWall, toWall, type WallTime } from "../reminders/recurrence";

/** Replaced in tests. */
export const clock = { now: () => new Date() };

export const MEETING_LIMITS = { title: 200, notes: 2000, people: 50, minMinutes: 5, maxMinutes: 480 };
/** How long before the start "your meeting is about to start" goes out. */
export const SOON_MINUTES = 5;
/** A meeting that started longer ago than this is not announced any more (the server was down). */
const LATE_MINUTES = 10;

type Row = typeof meetings.$inferSelect;
export type MeetingStatus = "upcoming" | "live" | "ended" | "cancelled";

export type MeetingItem = {
  id: number;
  title: string;
  notes: string;
  /** IST wall clock "YYYY-MM-DDTHH:MM". */
  startsAt: WallTime;
  date: string;
  time: string;
  endTime: string;
  durationMinutes: number;
  meetUrl: string;
  /** Started on the spot. */
  instant: boolean;
  /** The viewer set it up, so they may change or cancel it. */
  mine: boolean;
  by: { id: number; name: string } | null;
  people: Array<{ id: number; name: string }>;
  status: MeetingStatus;
};

/** "30 Dec 2026, 15:00 IST": how a meeting's time is written in notifications, emails and chat. */
export function whenLabel(startsAt: Date) {
  const wall = toWall(startsAt);
  return `${longDate(wall.slice(0, 10))}, ${wall.slice(11, 16)} IST`;
}

function statusOf(row: Row, now: Date): MeetingStatus {
  if (row.cancelledAt) return "cancelled";
  const start = row.startsAt.getTime();
  if (now.getTime() < start) return "upcoming";
  return now.getTime() < start + row.durationMinutes * 60_000 ? "live" : "ended";
}

async function peopleOf(reader: Tx, ids: number[]) {
  const out = new Map<number, Array<{ id: number; name: string }>>();
  if (!ids.length) return out;
  const rows = await reader
    .select({ meetingId: meetingPeople.meetingId, id: users.id, name: users.name })
    .from(meetingPeople)
    .innerJoin(users, eq(users.id, meetingPeople.userId))
    .where(inArray(meetingPeople.meetingId, ids))
    .orderBy(dsql`lower(${users.name})`, users.id);
  for (const r of rows) {
    const list = out.get(r.meetingId) ?? [];
    list.push({ id: r.id, name: r.name });
    out.set(r.meetingId, list);
  }
  return out;
}

function show(row: Row, people: Array<{ id: number; name: string }>, userId: number, now: Date): MeetingItem {
  const startsAt = toWall(row.startsAt);
  return {
    id: row.id,
    title: row.title,
    notes: row.notes ?? "",
    startsAt,
    date: startsAt.slice(0, 10),
    time: startsAt.slice(11, 16),
    endTime: toWall(new Date(row.startsAt.getTime() + row.durationMinutes * 60_000)).slice(11, 16),
    durationMinutes: row.durationMinutes,
    meetUrl: row.meetUrl,
    instant: row.instant,
    mine: row.createdBy === userId,
    by: people.find((p) => p.id === row.createdBy) ?? null,
    people,
    status: statusOf(row, now),
  };
}

const inMeeting = (userId: number) =>
  dsql`EXISTS (SELECT 1 FROM ${meetingPeople} p WHERE p.meeting_id = ${meetings.id} AND p.user_id = ${userId})`;

/** The viewer's meetings in a month ("YYYY-MM"), cancelled ones left out. */
export async function meetingsInMonth(userId: number, month: string) {
  const [y, m] = month.split("-").map(Number);
  const next =
    m === 12
      ? `${String(y! + 1).padStart(4, "0")}-01`
      : `${month.slice(0, 5)}${String(m! + 1).padStart(2, "0")}`;
  const rows = await db
    .select()
    .from(meetings)
    .where(
      and(
        inMeeting(userId),
        isNull(meetings.cancelledAt),
        gte(meetings.startsAt, fromWall(`${month}-01T00:00`)),
        lt(meetings.startsAt, fromWall(`${next}-01T00:00`)),
      ),
    )
    .orderBy(asc(meetings.startsAt), asc(meetings.id));
  const people = await peopleOf(
    db,
    rows.map((r) => r.id),
  );
  const now = clock.now();
  return { month, items: rows.map((r) => show(r, people.get(r.id) ?? [], userId, now)) };
}

/** A meeting the viewer is in; anything else is a 404. */
async function ownMeeting(tx: Tx, userId: number, id: number, lock = false) {
  const query = tx
    .select()
    .from(meetings)
    .where(and(eq(meetings.id, id), inMeeting(userId)));
  const [row] = lock ? await query.for("update") : await query;
  if (!row) throw notFound("Meeting not found.");
  return row;
}

export async function getMeeting(userId: number, id: number) {
  const row = await ownMeeting(db, userId, id);
  return show(row, (await peopleOf(db, [id])).get(id) ?? [], userId, clock.now());
}

/** The viewer's unread notices about this meeting are read once they open or join it. */
async function markSeen(tx: Tx, userId: number, meetingId: number) {
  const rows = await tx
    .update(notifications)
    .set({ readAt: new Date() })
    .where(
      and(
        eq(notifications.userId, userId),
        eq(notifications.meetingId, meetingId),
        isNull(notifications.readAt),
      ),
    )
    .returning({ id: notifications.id });
  if (rows.length) afterCommit(() => pushCounts(userId));
}

export async function seenMeeting(userId: number, id: number) {
  await transaction((tx) => markSeen(tx, userId, id));
}

/** Where "Join" goes. Used by notifications, which carry the meeting's id but not its link. */
export async function joinLink(userId: number, id: number) {
  return transaction(async (tx) => {
    const row = await ownMeeting(tx, userId, id);
    await markSeen(tx, userId, id);
    if (row.cancelledAt) throw badRequest("This meeting was cancelled.");
    return row.meetUrl;
  });
}

// ---------- Google ----------

/** The screen asks Google for permission (in a small window) and then sends the same request again. */
const needsGoogle = (need: "connect" | "meet", message: string) =>
  new AppError(409, message, undefined, { google: need });

const working = (status: string) => status === "active" || status === "error";

/** A new Meet link made with this person's Google account. */
async function newSpace(userId: number): Promise<MeetSpace> {
  if (!calendarAvailable())
    throw badRequest("Google is not set up on this server yet, so meetings cannot be started.");
  const [conn] = await db.select().from(calendarConnections).where(eq(calendarConnections.userId, userId));
  if (!conn || !working(conn.status))
    throw needsGoogle("connect", "Connect your Google account to start meetings.");
  if (!conn.scopes.includes(MEET_SCOPE))
    throw needsGoogle("meet", "Allow the CRM to create Google Meet meetings.");
  const refresh = await unseal(conn.refreshToken);
  if (!refresh) throw needsGoogle("connect", "Connect your Google account again to start meetings.");
  const save = (fields: Partial<typeof calendarConnections.$inferInsert>) =>
    db.update(calendarConnections).set(fields).where(eq(calendarConnections.userId, userId));
  const attempt = async () => createMeetSpace(await accessToken(refresh));
  try {
    try {
      return await attempt();
    } catch (err) {
      // An access token Google stopped accepting early: one more go with a fresh one.
      if (!(err instanceof GoogleError && err.status === 401)) throw err;
      forgetAccessToken(refresh);
      return await attempt();
    }
  } catch (err) {
    if (!(err instanceof GoogleError)) throw err;
    if (err.reason === "invalid_grant") {
      forgetAccessToken(refresh);
      await save({
        status: "reconnect",
        lastError: "Google access was removed or has expired. Connect again.",
      });
      throw needsGoogle(
        "connect",
        "Google access was removed or has expired. Connect again to start meetings.",
      );
    }
    if (err.status === 403 && err.info === "SERVICE_DISABLED") {
      console.error("the Google Meet API is not enabled for this Google Cloud project", err.message);
      throw badRequest(
        "Google Meet is not switched on for this CRM yet. Ask your administrator to enable the Google Meet API.",
      );
    }
    if (
      err.status === 403 &&
      (err.info === "ACCESS_TOKEN_SCOPE_INSUFFICIENT" || /scope/i.test(err.message))
    ) {
      // The permission was taken back in the Google account: ask again.
      forgetAccessToken(refresh);
      await save({ scopes: conn.scopes.filter((s) => s !== MEET_SCOPE) });
      throw needsGoogle("meet", "Allow the CRM to create Google Meet meetings.");
    }
    console.error(`creating a Meet link for user ${userId} failed`, err.message);
    if (err.status === 403)
      throw badRequest(
        "Google would not create a meeting for your account. Google Meet may be turned off for it; ask whoever manages your Google account.",
      );
    throw badRequest("Google could not create the meeting. Try again in a moment.");
  }
}

// ---------- creating ----------

export type ChatTarget = { kind: "user" | "group"; id: number };
export type MeetingInput = {
  title?: string | null;
  notes?: string | null;
  /** Colleagues to invite. Left out with `chat`: everyone in that conversation. */
  people?: number[] | null;
  /** Start now; otherwise `date` and `time` (IST). */
  now?: boolean;
  date?: string | null;
  time?: string | null;
  duration?: number | null;
  /** Started from a conversation: the link is posted there. */
  chat?: ChatTarget | null;
};

function checkLength(duration: number | null | undefined) {
  const n = duration ?? 30;
  if (!Number.isInteger(n) || n < MEETING_LIMITS.minMinutes || n > MEETING_LIMITS.maxMinutes)
    throw badRequest("Choose how long it lasts, from 5 minutes to 8 hours.", {
      duration: "Choose a length.",
    });
  return n;
}

function checkStart(date: string | null | undefined, time: string | null | undefined, now: Date) {
  if (!isIsoDate(date) || !isTime(time))
    throw badRequest("Choose a date and a time.", { date: "Choose a date and a time." });
  const at = istToDate(date, time.slice(0, 5));
  if (at.getTime() < now.getTime() - 60_000)
    throw badRequest("That time has already passed. Choose a later time, or start the meeting now.", {
      time: "That time has already passed.",
    });
  if (at.getTime() > now.getTime() + 366 * 86_400_000)
    throw badRequest("Choose a day within a year.", { date: "Choose a day within a year." });
  return at;
}

function checkText(input: { title?: string | null; notes?: string | null }) {
  const title = (input.title ?? "").trim();
  const notes = (input.notes ?? "").trim();
  if (title.length > MEETING_LIMITS.title)
    throw badRequest("Keep the title under 200 characters.", { title: "Keep it under 200 characters." });
  if (notes.length > MEETING_LIMITS.notes)
    throw badRequest("Keep the notes under 2,000 characters.", {
      notes: "Keep them under 2,000 characters.",
    });
  return { title, notes };
}

/** The ids as given, without the maker and without repeats; all must be colleagues who can sign in. */
async function checkPeople(me: CurrentUser, ids: number[]) {
  const wanted = [...new Set(ids)].filter((id) => id !== me.id);
  if (wanted.length > MEETING_LIMITS.people)
    throw badRequest("A meeting can have up to 50 people.", { people: "Choose up to 50 people." });
  if (!wanted.length) return [];
  const active = await db
    .select({ id: users.id })
    .from(users)
    .where(and(inArray(users.id, wanted), isNull(users.deactivatedAt)));
  if (active.length !== wanted.length)
    throw badRequest("Someone you chose no longer works here. Take them off and try again.", {
      people: "Someone you chose no longer works here.",
    });
  return wanted;
}

/** The people and the name of a conversation the meeting is started from. */
async function fromChat(me: CurrentUser, chat: ChatTarget) {
  if (chat.kind === "group") {
    const group = await chatGroup(me, chat.id);
    const ids = group.members.map((m) => m.id).filter((id) => id !== me.id);
    const active = ids.length
      ? await db
          .select({ id: users.id })
          .from(users)
          .where(and(inArray(users.id, ids), isNull(users.deactivatedAt)))
      : [];
    return { title: group.name, people: active.map((u) => u.id).slice(0, MEETING_LIMITS.people) };
  }
  const peer = await chatPeer(me, chat.id);
  return { title: `Meeting with ${peer.name}`, people: [peer.id] };
}

/** Everyone gets their notice at once when the start is this close, so the five-minute one is skipped. */
const startsSoon = (startsAt: Date, now: Date) => startsAt.getTime() - now.getTime() <= SOON_MINUTES * 60_000;

export async function createMeeting(me: CurrentUser, input: MeetingInput) {
  const now = clock.now();
  const text = checkText(input);
  const chat = input.chat ? await fromChat(me, input.chat) : null;
  const people = await checkPeople(me, input.people ?? chat?.people ?? []);
  const instant = Boolean(input.now);
  const startsAt = instant
    ? new Date(Math.floor(now.getTime() / 60_000) * 60_000)
    : checkStart(input.date, input.time, now);
  const durationMinutes = checkLength(input.duration);
  const title = text.title || chat?.title || "Meeting";

  // Everything the person typed is checked before Google is asked for a link.
  const space = await newSpace(me.id);

  const row = await transaction(async (tx) => {
    const [made] = await tx
      .insert(meetings)
      .values({
        title,
        notes: text.notes || null,
        startsAt,
        durationMinutes,
        meetUrl: space.url,
        meetCode: space.code,
        spaceName: space.name || null,
        instant,
        createdBy: me.id,
      })
      .returning();
    const reminded = instant || startsSoon(startsAt, now) ? now : null;
    await tx
      .insert(meetingPeople)
      .values([me.id, ...people].map((userId) => ({ meetingId: made!.id, userId, remindedAt: reminded })));
    for (const userId of people)
      await notify(tx, {
        userId,
        kind: instant ? "meeting_started" : "meeting_invite",
        meetingId: made!.id,
        actorId: me.id,
        title: instant ? `${me.name} started a meeting` : `${me.name} invited you to a meeting`,
        body: instant ? title : `${title} · ${whenLabel(startsAt)}`,
      });
    await logActivity(
      tx,
      me,
      instant ? "Started a meeting" : "Scheduled a meeting",
      "meeting",
      made!.id,
      title,
      instant ? "" : whenLabel(startsAt),
    );
    return made!;
  });

  if (input.chat) {
    // The meeting exists either way; a message that could not be posted is not worth failing it for.
    try {
      await sendMessage(
        me,
        input.chat.kind === "group"
          ? { kind: "group", groupId: input.chat.id }
          : { kind: "user", peerId: input.chat.id },
        {
          body: instant
            ? `I started a meeting: ${title}\nJoin: ${row.meetUrl}`
            : `I scheduled a meeting: ${title}\n${whenLabel(startsAt)}\nJoin: ${row.meetUrl}`,
          clientId: newClientId(),
        },
      );
    } catch (err) {
      console.error("posting the meeting link in the conversation failed", err);
    }
  }
  requestSync();
  return getMeeting(me.id, row.id);
}

// ---------- changing ----------

async function makerOnly(tx: Tx, me: CurrentUser, id: number) {
  const row = await ownMeeting(tx, me.id, id, true);
  if (row.createdBy !== me.id) throw forbidden("Only the person who set up this meeting can change it.");
  return row;
}

export type MeetingChange = Pick<MeetingInput, "title" | "notes" | "date" | "time" | "duration" | "people">;

export async function updateMeeting(me: CurrentUser, id: number, input: MeetingChange) {
  const now = clock.now();
  const text = checkText(input);
  await transaction(async (tx) => {
    const row = await makerOnly(tx, me, id);
    if (row.cancelledAt) throw badRequest("This meeting was cancelled.");
    const title = text.title || row.title;
    const durationMinutes = input.duration == null ? row.durationMinutes : checkLength(input.duration);

    // A meeting keeps its time unless a different one is given: an old one can still be renamed.
    const sameTime =
      !input.date || !input.time || `${input.date}T${input.time.slice(0, 5)}` === toWall(row.startsAt);
    const startsAt = sameTime ? row.startsAt : checkStart(input.date, input.time, now);
    const moved = startsAt.getTime() !== row.startsAt.getTime();

    const before = (
      await tx
        .select({ userId: meetingPeople.userId })
        .from(meetingPeople)
        .where(eq(meetingPeople.meetingId, id))
    )
      .map((p) => p.userId)
      .filter((userId) => userId !== me.id);
    // Someone invited earlier who has left since stays on the list; only new names are checked.
    const asked = input.people ? [...new Set(input.people)].filter((p) => p !== me.id) : before;
    const added = await checkPeople(
      me,
      asked.filter((p) => !before.includes(p)),
    );
    if (asked.length > MEETING_LIMITS.people)
      throw badRequest("A meeting can have up to 50 people.", { people: "Choose up to 50 people." });
    const removed = before.filter((p) => !asked.includes(p));
    const kept = before.filter((p) => asked.includes(p));

    await tx
      .update(meetings)
      .set({ title, notes: input.notes == null ? row.notes : text.notes || null, startsAt, durationMinutes })
      .where(eq(meetings.id, id));
    const reminded = startsSoon(startsAt, now) ? now : null;
    if (moved)
      await tx.update(meetingPeople).set({ remindedAt: reminded }).where(eq(meetingPeople.meetingId, id));
    if (removed.length)
      await tx
        .delete(meetingPeople)
        .where(and(eq(meetingPeople.meetingId, id), inArray(meetingPeople.userId, removed)));
    if (added.length)
      await tx
        .insert(meetingPeople)
        .values(added.map((userId) => ({ meetingId: id, userId, remindedAt: reminded })));

    for (const userId of added)
      await notify(tx, {
        userId,
        kind: "meeting_invite",
        meetingId: id,
        actorId: me.id,
        title: `${me.name} invited you to a meeting`,
        body: `${title} · ${whenLabel(startsAt)}`,
      });
    if (moved)
      for (const userId of kept)
        await notify(tx, {
          userId,
          kind: "meeting_changed",
          meetingId: id,
          actorId: me.id,
          title: `${me.name} moved a meeting`,
          body: `${title} · now ${whenLabel(startsAt)}`,
        });
    // They can no longer open it, so the notice does not point at it.
    for (const userId of removed)
      await notify(tx, {
        userId,
        kind: "meeting_changed",
        actorId: me.id,
        title: `${me.name} took you off a meeting`,
        body: `${title} · ${whenLabel(row.startsAt)}`,
      });
    if (moved || title !== row.title || added.length || removed.length)
      await logActivity(tx, me, "Changed a meeting", "meeting", id, title, moved ? whenLabel(startsAt) : "");
  });
  requestSync();
  return getMeeting(me.id, id);
}

export async function cancelMeeting(me: CurrentUser, id: number) {
  await transaction(async (tx) => {
    const row = await makerOnly(tx, me, id);
    if (row.cancelledAt) return;
    await tx.update(meetings).set({ cancelledAt: clock.now() }).where(eq(meetings.id, id));
    const others = await tx
      .select({ userId: meetingPeople.userId })
      .from(meetingPeople)
      .where(and(eq(meetingPeople.meetingId, id), dsql`${meetingPeople.userId} <> ${me.id}`));
    // Nobody needs telling that a meeting which is already over was removed.
    if (statusOf(row, clock.now()) !== "ended")
      for (const { userId } of others)
        await notify(tx, {
          userId,
          kind: "meeting_changed",
          meetingId: id,
          actorId: me.id,
          title: `${me.name} cancelled a meeting`,
          body: `${row.title} · ${whenLabel(row.startsAt)}`,
        });
    await logActivity(tx, me, "Cancelled a meeting", "meeting", id, row.title);
  });
  requestSync();
  return { ok: true as const };
}

// ---------- five minutes before ----------

/**
 * Tells each person in a meeting that starts within five minutes, once. Run every minute, so the
 * notice goes out between four and five minutes before the start. A meeting whose time is moved has
 * its people's `reminded_at` cleared, so they are told again for the new time.
 */
export async function sendMeetingReminders(now = clock.now()) {
  const due = await db
    .select({
      meetingId: meetings.id,
      userId: meetingPeople.userId,
      title: meetings.title,
      startsAt: meetings.startsAt,
    })
    .from(meetingPeople)
    .innerJoin(meetings, eq(meetings.id, meetingPeople.meetingId))
    .innerJoin(users, eq(users.id, meetingPeople.userId))
    .where(
      and(
        isNull(meetingPeople.remindedAt),
        isNull(meetings.cancelledAt),
        isNull(users.deactivatedAt),
        lte(meetings.startsAt, new Date(now.getTime() + SOON_MINUTES * 60_000)),
        gt(meetings.startsAt, new Date(now.getTime() - LATE_MINUTES * 60_000)),
      ),
    );
  let sent = 0;
  for (const d of due) {
    await transaction(async (tx) => {
      // Claimed and announced together: another run, or a rollback, never leaves one without the other.
      const [claimed] = await tx
        .update(meetingPeople)
        .set({ remindedAt: now })
        .where(
          and(
            eq(meetingPeople.meetingId, d.meetingId),
            eq(meetingPeople.userId, d.userId),
            isNull(meetingPeople.remindedAt),
          ),
        )
        .returning({ userId: meetingPeople.userId });
      if (!claimed) return;
      const minutes = Math.ceil((d.startsAt.getTime() - now.getTime()) / 60_000);
      await notify(tx, {
        userId: d.userId,
        kind: "meeting_soon",
        meetingId: d.meetingId,
        title:
          minutes <= 0
            ? "Your meeting is starting"
            : `Meeting in ${minutes} ${minutes === 1 ? "minute" : "minutes"}`,
        body: `${d.title} · ${toWall(d.startsAt).slice(11, 16)} IST`,
      });
      sent += 1;
    });
  }
  return sent;
}

/** Today in IST by the module's clock, for the default day of a list. */
export const meetingToday = () => todayIst(clock.now());
