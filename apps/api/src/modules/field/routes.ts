// Field sales API (SPEC 8): work sessions, visits, check-in, completion with camera evidence,
// manager review and photo downloads. Mounted at /api/field.
import { VISIT_STATUSES } from "@crm/shared/enums";
import { todayIst } from "@crm/shared/time";
import { and, asc, desc, eq, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { fieldOrManager, managerOnly } from "../../auth/middleware";
import { db } from "../../db/client";
import {
  companies,
  contacts,
  fieldVisitPhotos,
  fieldVisits,
  fieldWorkSessions,
  leads,
  users,
} from "../../db/schema";
import { registerJob } from "../../jobs";
import { router } from "../../lib/context";
import { AppError, badRequest, notFound } from "../../lib/errors";
import { outer } from "../../lib/sqlx";
import { storage } from "../../lib/storage";
import { idParam, optId, str, v } from "../../lib/validate";
import { visibleLeads } from "../leads/policy";
import {
  accessibleVisit,
  canAccessVisit,
  checkIn,
  completeVisit,
  createVisit,
  endSession,
  photoMime,
  resolvePhotoKey,
  reviewVisit,
  startSession,
  VISIT_STATUS_SET,
  visitTitle,
} from "./service";
import { activeSession, clock, reconcileFieldSessions } from "./sessions";

registerJob({
  name: "field-sessions",
  everyMinutes: 1,
  module: "field_visits",
  run: () => reconcileFieldSessions(true),
});

const executive = alias(users, "executive");

const photoCount = sql<number>`(SELECT count(*)::int FROM ${fieldVisitPhotos} WHERE ${fieldVisitPhotos.visitId} = ${outer(fieldVisits.id)})`;

const listQuery = z.object({
  status: z.string().optional(),
  session: z.string().optional(),
});

/** Today's session row for a user (any status), for the session card. */
async function todaysSession(userId: number) {
  return (
    (
      await db
        .select()
        .from(fieldWorkSessions)
        .where(
          and(eq(fieldWorkSessions.userId, userId), eq(fieldWorkSessions.workDate, todayIst(clock.now()))),
        )
        .limit(1)
    )[0] ?? null
  );
}

function textField(form: FormData, name: string, max = 10_000) {
  const raw = form.get(name);
  const value = typeof raw === "string" ? raw.trim() : "";
  if (value.length > max)
    throw badRequest(`That ${name.replace(/_/g, " ")} is too long (at most ${max} characters).`);
  return value;
}

async function fileField(form: FormData, name: string) {
  const raw = form.get(name);
  if (!raw || typeof raw === "string" || raw.size === 0) return null;
  return new Uint8Array(await raw.arrayBuffer());
}

export const fieldRoutes = router()
  .use(fieldOrManager)
  .use(async (_c, next) => {
    await reconcileFieldSessions();
    await next();
  })

  .get("/visits", v("query", listQuery), async (c) => {
    const user = c.get("user");
    const q = c.req.valid("query");
    const scope: SQL[] = [];
    let sessionFilter: number | null = null;
    if (user.role === "field_sales") scope.push(eq(fieldVisits.assignedTo, user.id));
    else if (q.session && /^\d+$/.test(q.session)) {
      sessionFilter = Number(q.session);
      scope.push(eq(fieldVisits.sessionId, sessionFilter));
    }
    const where = scope.length ? and(...scope) : undefined;

    const countRows = await db
      .select({ status: fieldVisits.status, n: sql<number>`count(*)::int` })
      .from(fieldVisits)
      .where(where)
      .groupBy(fieldVisits.status);
    const counts = Object.fromEntries(VISIT_STATUSES.map((s) => [s, 0])) as Record<
      (typeof VISIT_STATUSES)[number],
      number
    >;
    let totalAll = 0;
    for (const r of countRows) {
      totalAll += r.n;
      if (r.status in counts) counts[r.status as keyof typeof counts] = r.n;
    }

    const status = q.status && VISIT_STATUS_SET.has(q.status) ? q.status : "";
    const rows = await db
      .select({
        id: fieldVisits.id,
        status: fieldVisits.status,
        origin: fieldVisits.origin,
        scheduledDate: fieldVisits.scheduledDate,
        scheduledTime: fieldVisits.scheduledTime,
        locationAddress: fieldVisits.locationAddress,
        purpose: fieldVisits.purpose,
        outcome: fieldVisits.outcome,
        reviewStatus: fieldVisits.reviewStatus,
        assignedTo: fieldVisits.assignedTo,
        sessionId: fieldVisits.sessionId,
        leadId: fieldVisits.leadId,
        leadName: leads.name,
        companyId: fieldVisits.companyId,
        companyName: companies.name,
        executiveName: executive.name,
        photoCount,
      })
      .from(fieldVisits)
      .leftJoin(leads, eq(leads.id, fieldVisits.leadId))
      .leftJoin(companies, eq(companies.id, fieldVisits.companyId))
      .leftJoin(executive, eq(executive.id, fieldVisits.assignedTo))
      .where(status ? and(where, eq(fieldVisits.status, status)) : where)
      .orderBy(desc(fieldVisits.scheduledDate), desc(fieldVisits.scheduledTime), desc(fieldVisits.id));
    const items = rows.map((r) => ({ ...r, title: visitTitle(r) }));

    let sessionToday: Awaited<ReturnType<typeof todaysSession>> = null;
    let sessions: Array<{
      id: number;
      userId: number | null;
      workDate: string;
      startedAt: Date;
      endedAt: Date | null;
      endSource: string | null;
      status: string;
      executiveName: string | null;
      visitCount: number;
    }> = [];
    if (user.role === "field_sales") sessionToday = await todaysSession(user.id);
    else
      sessions = await db
        .select({
          id: fieldWorkSessions.id,
          userId: fieldWorkSessions.userId,
          workDate: fieldWorkSessions.workDate,
          startedAt: fieldWorkSessions.startedAt,
          endedAt: fieldWorkSessions.endedAt,
          endSource: fieldWorkSessions.endSource,
          status: fieldWorkSessions.status,
          executiveName: executive.name,
          visitCount: sql<number>`(SELECT count(*)::int FROM ${fieldVisits} WHERE ${fieldVisits.sessionId} = ${outer(fieldWorkSessions.id)})`,
        })
        .from(fieldWorkSessions)
        .leftJoin(executive, eq(executive.id, fieldWorkSessions.userId))
        .orderBy(desc(fieldWorkSessions.workDate), desc(fieldWorkSessions.startedAt))
        .limit(100);

    return c.json({
      items,
      total: items.length,
      counts,
      totalAll,
      status,
      sessionFilter,
      sessionToday,
      sessions,
      today: todayIst(clock.now()),
    });
  })

  .post("/sessions", async (c) => c.json(await startSession(c.get("user"))))

  .post("/sessions/current/end", async (c) => c.json(await endSession(c.get("user"))))

  .get("/options", async (c) => {
    const user = c.get("user");
    const [leadRows, companyRows, executives, session] = await Promise.all([
      db
        .select({
          id: leads.id,
          name: leads.name,
          phone: leads.phone,
          companyId: leads.companyId,
          companyName: companies.name,
          companyAddress: companies.address,
          companyBillingAddress: companies.billingAddress,
          contactName: sql<string>`coalesce(${contacts.name}, ${leads.name})`,
        })
        .from(leads)
        .leftJoin(companies, eq(companies.id, leads.companyId))
        .leftJoin(contacts, eq(contacts.id, leads.contactId))
        .where(visibleLeads(user))
        .orderBy(desc(leads.createdAt), desc(leads.id)),
      db
        .select({
          id: companies.id,
          name: companies.name,
          address: companies.address,
          billingAddress: companies.billingAddress,
          city: companies.city,
          state: companies.state,
        })
        .from(companies)
        .orderBy(asc(companies.name)),
      user.role === "manager"
        ? db
            .select({ id: users.id, name: users.name })
            .from(users)
            .where(eq(users.role, "field_sales"))
            .orderBy(asc(users.name))
        : Promise.resolve([] as Array<{ id: number; name: string }>),
      user.role === "field_sales" ? activeSession(db, user.id) : Promise.resolve(null),
    ]);
    return c.json({ leads: leadRows, companies: companyRows, executives, activeSession: session });
  })

  .post(
    "/visits",
    v(
      "json",
      z.object({
        assignedTo: optId,
        leadId: optId,
        companyId: optId,
        scheduledDate: str(10),
        scheduledTime: str(5),
        locationAddress: str(2000),
        purpose: str(5000),
        contactPerson: str(300),
      }),
    ),
    async (c) => c.json(await createVisit(c.get("user"), c.req.valid("json"))),
  )

  .get("/visits/:id", v("param", idParam), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const visit = await accessibleVisit(db, user, id);
    const [photos, session, mySession] = await Promise.all([
      db
        .select({
          id: fieldVisitPhotos.id,
          photoType: fieldVisitPhotos.photoType,
          mimeType: fieldVisitPhotos.mimeType,
          byteSize: fieldVisitPhotos.byteSize,
          capturedAt: fieldVisitPhotos.capturedAt,
        })
        .from(fieldVisitPhotos)
        .where(eq(fieldVisitPhotos.visitId, id))
        .orderBy(asc(fieldVisitPhotos.id)),
      visit.sessionId
        ? db
            .select()
            .from(fieldWorkSessions)
            .where(eq(fieldWorkSessions.id, visit.sessionId))
            .then((r) => r[0] ?? null)
        : Promise.resolve(null),
      user.role === "field_sales" ? activeSession(db, user.id) : Promise.resolve(null),
    ]);
    const isExec = user.role === "field_sales" && visit.assignedTo === user.id;
    return c.json({
      visit: { ...visit, title: visitTitle(visit) },
      photos,
      session,
      activeSession: mySession,
      can: {
        checkin: isExec && visit.status === "scheduled",
        complete: isExec && (visit.status === "checked_in" || visit.status === "needs_correction"),
        review:
          user.role === "manager" && visit.reviewStatus === "pending" && visit.status === "review_pending",
      },
    });
  })

  .post(
    "/visits/:id/check-in",
    v("param", idParam),
    v(
      "json",
      z.object({
        locationStatus: z.string().max(40).nullish(),
        latitude: z.union([z.number(), z.string().max(40)]).nullish(),
        longitude: z.union([z.number(), z.string().max(40)]).nullish(),
        accuracy: z.union([z.number(), z.string().max(40)]).nullish(),
      }),
    ),
    async (c) => c.json(await checkIn(c.get("user"), c.req.valid("param").id, c.req.valid("json"))),
  )

  .post(
    "/visits/:id/complete",
    v("param", idParam),
    bodyLimit({
      maxSize: 20 * 1024 * 1024,
      onError: () => {
        throw new AppError(
          413,
          "The photos are larger than the 20 MB upload limit. Retake them and try again.",
        );
      },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      let form: FormData;
      try {
        form = await c.req.formData();
      } catch (err) {
        if (err instanceof AppError) throw err;
        throw badRequest("The visit report could not be read. Please try again.");
      }
      const result = await completeVisit(c.get("user"), id, {
        contactName: textField(form, "contact_name", 300),
        contactDesignation: textField(form, "contact_designation", 300),
        contactPhone: textField(form, "contact_phone", 50),
        contactEmail: textField(form, "contact_email", 300),
        peopleMet: textField(form, "people_met", 2000),
        discussion: textField(form, "discussion"),
        outcome: textField(form, "outcome", 100),
        notes: textField(form, "notes"),
        nextAction: textField(form, "next_action", 2000),
        followUpDate: textField(form, "follow_up_date", 10),
        noCardReason: textField(form, "no_card_reason", 100),
        noCardExplanation: textField(form, "no_card_explanation", 5000),
        officePhoto: await fileField(form, "office_photo"),
        cardPhoto: await fileField(form, "card_photo"),
      });
      return c.json(result);
    },
  )

  .post(
    "/visits/:id/review",
    managerOnly,
    v("param", idParam),
    v("json", z.object({ action: str(20), comment: str(5000) })),
    async (c) => {
      const { action, comment } = c.req.valid("json");
      return c.json(await reviewVisit(c.get("user"), c.req.valid("param").id, action, comment));
    },
  )

  .get("/photos/:id", v("param", idParam), async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const photo = (await db.select().from(fieldVisitPhotos).where(eq(fieldVisitPhotos.id, id)).limit(1))[0];
    const visit = photo
      ? (
          await db
            .select({ assignedTo: fieldVisits.assignedTo })
            .from(fieldVisits)
            .where(eq(fieldVisits.id, photo.visitId))
        )[0]
      : undefined;
    if (!photo || !canAccessVisit(user, visit ?? null)) throw notFound("Not found");
    const key = resolvePhotoKey(photo.storedName);
    if (!key) throw notFound("Image not found");
    const ext = key.slice(key.lastIndexOf("."));
    return new Response(storage.file(key), {
      headers: {
        "Content-Type": photoMime(key, photo.mimeType),
        "Content-Disposition": `inline; filename="${photo.photoType}${ext}"`,
        "Cache-Control": "private, max-age=86400",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
