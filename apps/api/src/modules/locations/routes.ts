// Where each person last fetched their location, for those who look after them. Nothing is tracked: these are
// the readings people gave themselves when punching or on a visit, so each one is shown with its time.
import { type ModuleKey, seesOthers } from "@crm/shared/access";
import { todayIst } from "@crm/shared/time";
import { and, asc, eq, isNull, type SQL, sql } from "drizzle-orm";
import { db } from "../../db/client";
import {
  attendanceDays,
  attendancePunches,
  branches,
  cases,
  caseVisits,
  fieldVisits,
  users,
} from "../../db/schema";
import { type CurrentUser, router } from "../../lib/context";
import { forbidden } from "../../lib/errors";
import { seenIn, within } from "../../lib/scope";
import { workOf } from "../cases/policy";

type Reading = { userId: number; at: Date; lat: number; lng: number; accuracy: number | null; what: string };
const SOURCES: ModuleKey[] = ["attendance", "cases", "field_visits"];
const overseen = (me: CurrentUser) =>
  SOURCES.filter((m) => me.modules.includes(m) && seesOthers(me.grants, m));

async function readings(me: CurrentUser, sources: ModuleKey[]) {
  const out: Reading[] = [];
  const add = (rows: Array<Omit<Reading, "lat" | "lng" | "at"> & Record<"lat" | "lng" | "at", unknown>>) => {
    for (const r of rows) out.push({ ...r, at: new Date(r.at as string) } as Reading);
  };
  if (sources.includes("attendance")) {
    const only = await seenIn(me, "attendance");
    const rows = await db
      .selectDistinctOn([attendancePunches.userId], {
        userId: attendancePunches.userId,
        at: attendancePunches.at,
        lat: attendancePunches.lat,
        lng: attendancePunches.lng,
        accuracy: attendancePunches.accuracy,
        what: sql<string>`CASE ${attendancePunches.kind} WHEN 'in' THEN 'Punched in' ELSE 'Punched out' END`,
      })
      .from(attendancePunches)
      .where(sql`${attendancePunches.lat} IS NOT NULL`)
      .orderBy(asc(attendancePunches.userId), sql`${attendancePunches.at} DESC`);
    add(rows.filter((r) => within(only, r.userId)));
  }
  if (sources.includes("cases")) {
    const latest = (
      at: typeof caseVisits.startedAt | typeof caseVisits.endedAt,
      lat: typeof caseVisits.startLat | typeof caseVisits.endLat,
      lng: typeof caseVisits.startLng | typeof caseVisits.endLng,
      accuracy: typeof caseVisits.startAccuracy | typeof caseVisits.endAccuracy,
      what: string,
    ) =>
      db
        .selectDistinctOn([caseVisits.assigneeId], {
          userId: sql<number>`${caseVisits.assigneeId}`,
          at,
          lat,
          lng,
          accuracy,
          what: sql<string>`${what}::text`,
        })
        .from(caseVisits)
        .innerJoin(cases, eq(cases.id, caseVisits.caseId))
        .where(
          and(
            workOf(me, caseVisits.assigneeId),
            sql`${caseVisits.assigneeId} IS NOT NULL AND ${lat} IS NOT NULL AND ${at} IS NOT NULL`,
          ),
        )
        .orderBy(asc(caseVisits.assigneeId), sql`${at} DESC`);
    add(
      await latest(
        caseVisits.startedAt,
        caseVisits.startLat,
        caseVisits.startLng,
        caseVisits.startAccuracy,
        "Started a visit",
      ),
    );
    add(
      await latest(
        caseVisits.endedAt,
        caseVisits.endLat,
        caseVisits.endLng,
        caseVisits.endAccuracy,
        "Finished a visit",
      ),
    );
  }
  if (sources.includes("field_visits")) {
    const only = await seenIn(me, "field_visits");
    const rows = await db
      .selectDistinctOn([fieldVisits.assignedTo], {
        userId: sql<number>`${fieldVisits.assignedTo}`,
        at: fieldVisits.checkinAt,
        lat: fieldVisits.checkinLat,
        lng: fieldVisits.checkinLng,
        accuracy: fieldVisits.checkinAccuracy,
        what: sql<string>`'Checked in at a sales visit'`,
      })
      .from(fieldVisits)
      .where(
        sql`${fieldVisits.assignedTo} IS NOT NULL AND ${fieldVisits.checkinLat} IS NOT NULL AND ${fieldVisits.checkinAt} IS NOT NULL`,
      )
      .orderBy(asc(fieldVisits.assignedTo), sql`${fieldVisits.checkinAt} DESC`);
    add(rows.filter((r) => within(only, r.userId)));
  }
  return out;
}

export async function lastLocations(me: CurrentUser) {
  const sources = overseen(me);
  if (!sources.length) throw forbidden("Your role only includes your own records here.");
  const latest = new Map<number, Reading>();
  for (const r of await readings(me, sources)) {
    const had = latest.get(r.userId);
    if (!had || had.at < r.at) latest.set(r.userId, r);
  }
  const reached = await Promise.all(sources.map((m) => seenIn(me, m)));
  const today = todayIst();
  const people = await db
    .select({
      id: users.id,
      name: users.name,
      branch: branches.name,
      in: attendanceDays.punchInAt,
      out: attendanceDays.punchOutAt,
    })
    .from(users)
    .leftJoin(branches, eq(branches.id, users.branchId))
    .leftJoin(attendanceDays, and(eq(attendanceDays.userId, users.id), eq(attendanceDays.day, today)) as SQL)
    .where(isNull(users.deactivatedAt))
    .orderBy(asc(users.name));
  const attendance = sources.includes("attendance") ? reached[sources.indexOf("attendance")] : undefined;
  const duty = (p: (typeof people)[number]) => {
    if (attendance === undefined || !within(attendance, p.id)) return null;
    return p.in ? (p.out ? "out" : "on") : "not_in";
  };
  return people
    .filter((p) => p.id !== me.id && reached.some((ids) => within(ids, p.id)))
    .map((p) => {
      const r = latest.get(p.id);
      return {
        id: p.id,
        name: p.name,
        branch: p.branch,
        duty: duty(p) as "on" | "out" | "not_in" | null,
        last: r
          ? {
              at: r.at.toISOString(),
              today: todayIst(r.at) === today,
              lat: r.lat,
              lng: r.lng,
              accuracy: r.accuracy,
              what: r.what,
            }
          : null,
      };
    })
    .sort((a, b) => (b.last?.at ?? "").localeCompare(a.last?.at ?? "") || a.name.localeCompare(b.name));
}

export const locationsRoutes = router().get("/", async (c) => {
  c.header("Cache-Control", "no-store");
  return c.json({ people: await lastLocations(c.get("user")) });
});
