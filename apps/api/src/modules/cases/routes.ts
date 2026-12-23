// Recovery cases API (mounted at /api/cases, behind the Cases module).
import {
  caseMoney,
  caseNumber,
  closedStages,
  hasOptions,
  maskAccount,
  type RecordConfig,
} from "@crm/shared/records";
import { addDays, isTime, todayIst } from "@crm/shared/time";
import { and, asc, desc, eq, gte, isNull, lt, lte, notInArray, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { managerOnly, requirePermission } from "../../auth/middleware";
import { db } from "../../db/client";
import {
  borrowers,
  branches,
  caseEvents,
  caseFollowups,
  casePayments,
  caseSettings,
  cases,
  caseVisitPhotos,
  caseVisits,
  lenders,
  recordFiles,
  users,
  workTasks,
} from "../../db/schema";
import { changesIn, logActivity } from "../../lib/audit";
import { router } from "../../lib/context";
import { AppError, badRequest, conflict, forbidden, found, notFound } from "../../lib/errors";
import { attachment } from "../../lib/pdf";
import { countInt, outer } from "../../lib/sqlx";
import { storage } from "../../lib/storage";
import { transaction } from "../../lib/tx";
import { idParam, required, str, v } from "../../lib/validate";
import { caseConfig } from "../customize/service";
import { claimUpload, dropFile } from "../files/service";
import { parseSheet } from "../leads/service";
import { markRead } from "../notifications/service";
import { taskItems } from "../tasks/service";
import { caseTemplate, importCases } from "./import";
import { caseMatchesText } from "./search";
import "./jobs";
import {
  assignable,
  caseFor,
  mayOnCase,
  mayWork,
  notAssigned,
  visibleCase,
  visibleCases,
  workOf,
} from "./policy";
import {
  assertOpen,
  assignCase,
  borrowerPhotoKey,
  capabilities,
  changed,
  createCase,
  flatten,
  moveCase,
  pauseVisits,
  record,
  setBorrowerPhoto,
  setPin,
  updateCase,
  visitRules,
} from "./service";
import {
  addFollowUp,
  addPaid,
  addPromise,
  addVisitPhoto,
  cancelVisit,
  changeVisit,
  clock,
  correctVisit,
  decidePayment,
  dropVisitPhoto,
  finishFollowUp,
  moveFollowUp,
  readVisit,
  reopenPayment,
  scheduleVisit,
  startVisit,
  submitVisit,
  visitPhoto,
  visitPhotoKey,
  withdrawPayment,
} from "./visits";

const assignee = alias(users, "assignee");

const id = z.number().int().positive();
const day = z.string().max(10);
const text = (max = 500) => z.string().max(max).default("");
const time = z
  .string()
  .max(5)
  .nullish()
  .transform((s) => s || null);

const extent = z.enum(["full", "partial"]).nullish();
const OFF_MAP = "That place is not on the map.";

const caseBody = z
  .object({
    lenderId: id.nullish(),
    borrowerId: id.nullish(),
    borrowerName: z.string().max(200).optional(),
    branchId: id.nullable().optional(),
    assigneeId: id.nullish(),
    managerId: id.nullish(),
    noticeOn: day.nullable().optional(),
    custom: z.record(z.string().max(120), z.unknown()).optional(),
  })
  // The built-in fields are whatever the setup lists; service.ts checks each one.
  .catchall(z.unknown());

const fix = z.object({ lat: z.number(), lng: z.number(), accuracy: z.number() }).nullable();
const PHOTO_MAX_BYTES = 6 * 1024 * 1024;
const photoParam = z.object({
  id: z.coerce.number().int().positive(),
  photoId: z.coerce.number().int().positive(),
});
const plan = { day, timeFrom: time, timeTo: time, windowReason: text() };

const visitColumns = {
  id: caseVisits.id,
  caseId: caseVisits.caseId,
  day: caseVisits.day,
  timeFrom: caseVisits.timeFrom,
  timeTo: caseVisits.timeTo,
  status: caseVisits.status,
  priority: caseVisits.priority,
  assigneeId: caseVisits.assigneeId,
  assigneeName: assignee.name,
  outcome: caseVisits.outcome,
  failReason: caseVisits.failReason,
  startCheck: caseVisits.startCheck,
  startMetres: caseVisits.startMetres,
  borrowerName: borrowers.name,
  area: borrowers.area,
  lenderName: lenders.name,
};

/** Dropdown fields the company shows in the list, as filters: {"fieldKey":"option"}. */
function extraFilters(config: RecordConfig, given: string | undefined): SQL[] {
  if (!given) return [];
  let asked: Record<string, unknown>;
  try {
    asked = JSON.parse(given);
  } catch {
    throw badRequest("Those filters could not be read.");
  }
  const out: SQL[] = [];
  for (const f of config.fields) {
    const value = asked?.[f.key];
    if (!f.inList || f.hidden || typeof value !== "string" || !hasOptions(f.type)) continue;
    if (f.key === "loanCategory") out.push(eq(cases.loanCategory, value));
    else if (!f.builtIn)
      out.push(
        f.type === "choice"
          ? sql`(${cases.custom} ->> ${f.key}::text) = ${value}`
          : sql`(${cases.custom} -> ${f.key}::text) ? ${value}`,
      );
  }
  return out;
}

export const casesRoutes = router()
  // ---- what to choose from ----
  .get("/options", async (c) => {
    const me = c.get("user");
    const [lenderRows, branchRows, people, rules] = await Promise.all([
      db.select().from(lenders).orderBy(asc(lenders.name)),
      db.select().from(branches).where(isNull(branches.closedAt)).orderBy(asc(branches.name)),
      me.grants.can["cases.manage"] ? assignable(me) : [],
      visitRules(),
    ]);
    c.header("Cache-Control", "no-store");
    return c.json({
      lenders: lenderRows.map((l) => ({ id: l.id, name: l.name, closed: l.closedAt !== null })),
      branches: branchRows.map((b) => ({ id: b.id, name: b.name })),
      people,
      rules,
    });
  })

  // ---- lenders and rules: managers ----
  .post(
    "/lenders",
    managerOnly,
    v("json", z.object({ name: required("The lender's name", 120) })),
    async (c) => {
      const { name } = c.req.valid("json");
      const [row] = await db.insert(lenders).values({ name }).onConflictDoNothing().returning();
      if (!row) throw conflict(`${name} is already on the list.`);
      await logActivity(db, c.get("user"), "Lender Added", "lender", row.id, name);
      return c.json({ id: row.id, message: `${name} added.` });
    },
  )
  .patch(
    "/lenders/:id",
    managerOnly,
    v("param", idParam),
    v("json", z.object({ name: required("The lender's name", 120), closed: z.boolean() })),
    async (c) => {
      const { id } = c.req.valid("param");
      const { name, closed } = c.req.valid("json");
      const old = found((await db.select().from(lenders).where(eq(lenders.id, id)))[0], "Lender not found.");
      const [twin] = await db
        .select({ id: lenders.id })
        .from(lenders)
        .where(sql`lower(${lenders.name}) = ${name.toLowerCase()} AND ${lenders.id} <> ${id}`);
      if (twin) throw conflict(`${name} is already on the list.`);
      const changes = changesIn({ name: old.name, closed: old.closedAt !== null }, { name, closed });
      await db
        .update(lenders)
        .set({ name, closedAt: closed ? (old.closedAt ?? new Date()) : null })
        .where(eq(lenders.id, id));
      if (changes) await logActivity(db, c.get("user"), "Lender Changed", "lender", id, name, "", changes);
      return c.json({ ok: true, message: `${name} saved.` });
    },
  )
  .put(
    "/rules",
    managerOnly,
    v(
      "json",
      z.object({
        windowFrom: z.string().refine(isTime, "Enter the time as HH:MM."),
        windowTo: z.string().refine(isTime, "Enter the time as HH:MM."),
        mismatchMetres: z.number().int().min(20, "Use at least 20 metres.").max(50_000),
        noticeDays: z.number().int().min(0).max(30),
        photo: z.boolean().default(false),
        remindAt: z.string().refine(isTime, "Enter the time as HH:MM.").default("09:00"),
        remindDaysBefore: z.number().int().min(0).max(7, "Use at most 7 days.").default(0),
      }),
    ),
    async (c) => {
      const rules = c.req.valid("json");
      if (rules.windowTo <= rules.windowFrom) throw badRequest("The end must be after the start.");
      const old = await visitRules();
      await db
        .insert(caseSettings)
        .values({ id: 1, rules })
        .onConflictDoUpdate({ target: caseSettings.id, set: { rules } });
      const changes = changesIn(old, rules);
      if (changes)
        await logActivity(db, c.get("user"), "Visit Rules Changed", "case", null, "Visit rules", "", changes);
      changed();
      return c.json({ rules, message: "Visit rules saved." });
    },
  )

  // ---- visits ----
  .get(
    "/visits",
    v(
      "query",
      z.object({
        view: z.enum(["today", "upcoming", "overdue", "done"]).default("today"),
        person: z.coerce.number().int().positive().optional(),
      }),
    ),
    async (c) => {
      const me = c.get("user");
      const q = c.req.valid("query");
      const today = todayIst(clock.now());
      const open = sql`${caseVisits.status} IN ('scheduled', 'started')`;
      const where = {
        // Anything under way belongs to today, whenever it was planned for.
        today: sql`(${caseVisits.status} = 'started' OR (${caseVisits.day} = ${today} AND ${caseVisits.status} <> 'cancelled'))`,
        upcoming: and(open, sql`${caseVisits.day} > ${today}`)!,
        overdue: and(eq(caseVisits.status, "scheduled"), lt(caseVisits.day, today))!,
        done: and(
          sql`${caseVisits.status} IN ('completed', 'unsuccessful')`,
          gte(caseVisits.day, addDays(today, -60)),
        )!,
      }[q.view];
      const items = await db
        .select({ ...visitColumns, stage: cases.stage })
        .from(caseVisits)
        .innerJoin(cases, eq(cases.id, caseVisits.caseId))
        .innerJoin(borrowers, eq(borrowers.id, cases.borrowerId))
        .innerJoin(lenders, eq(lenders.id, cases.lenderId))
        .leftJoin(assignee, eq(assignee.id, caseVisits.assigneeId))
        .where(
          and(
            where,
            workOf(me, caseVisits.assigneeId),
            q.person ? eq(caseVisits.assigneeId, q.person) : undefined,
          ),
        )
        .orderBy(
          q.view === "done" ? desc(caseVisits.day) : asc(caseVisits.day),
          sql`${caseVisits.timeFrom} NULLS LAST`,
          asc(caseVisits.id),
        )
        .limit(300);
      c.header("Cache-Control", "no-store");
      return c.json({ today, items });
    },
  )
  .get("/visits/:id", v("param", idParam), async (c) => {
    const me = c.get("user");
    const { visit, row } = await transaction((tx) => readVisit(tx, me, c.req.valid("param").id));
    const [[borrower], [lender], people, rules, config, manage, close] = await Promise.all([
      db.select().from(borrowers).where(eq(borrowers.id, row.borrowerId)),
      db.select().from(lenders).where(eq(lenders.id, row.lenderId)),
      db.select({ id: users.id, name: users.name }).from(users),
      visitRules(),
      caseConfig(),
      mayOnCase(db, me, row.id, "cases.manage"),
      mayOnCase(db, me, row.id, "cases.close"),
    ]);
    const mine = visit.assigneeId === me.id;
    const live = visit.status === "scheduled" || visit.status === "started";
    const past = await db
      .select({
        id: caseVisits.id,
        day: caseVisits.day,
        status: caseVisits.status,
        outcome: caseVisits.outcome,
        failReason: caseVisits.failReason,
        remark: caseVisits.remark,
        assigneeName: assignee.name,
      })
      .from(caseVisits)
      .leftJoin(assignee, eq(assignee.id, caseVisits.assigneeId))
      .where(and(eq(caseVisits.caseId, row.id), sql`${caseVisits.status} IN ('completed', 'unsuccessful')`))
      .orderBy(desc(caseVisits.endedAt))
      .limit(5);
    // After a visit is over, whoever made it keeps the visit but not the borrower's contact details,
    // unless the case is still theirs.
    const contact = live || manage || row.assigneeId === me.id;
    // What was promised and paid before, to have at hand during the visit.
    const payments = contact
      ? await db
          .select({
            id: casePayments.id,
            kind: casePayments.kind,
            status: casePayments.status,
            amount: casePayments.amount,
            extent: casePayments.extent,
            day: casePayments.day,
          })
          .from(casePayments)
          .where(eq(casePayments.caseId, row.id))
          .orderBy(desc(casePayments.id))
          .limit(20)
      : [];
    const works = await mayWork(db, me, row.id);
    const photos = await db
      .select({ id: caseVisitPhotos.id, createdAt: caseVisitPhotos.createdAt })
      .from(caseVisitPhotos)
      .where(eq(caseVisitPhotos.visitId, visit.id))
      .orderBy(asc(caseVisitPhotos.id));
    c.header("Cache-Control", "no-store");
    return c.json({
      visit: {
        ...visit,
        assigneeName: people.find((p) => p.id === visit.assigneeId)?.name ?? null,
        correctedByName: people.find((p) => p.id === visit.correctedBy)?.name ?? null,
      },
      case: {
        id: row.id,
        number: caseNumber(row.id),
        stage: row.stage,
        reference: row.reference,
        amountDue: row.amountDue,
        loanCategory: row.loanCategory,
        mandateRef: row.mandateRef,
        instructions: row.instructions,
        lenderName: lender!.name,
        closed: closedStages(config).includes(row.stage),
      },
      borrower: {
        name: borrower!.name,
        phone: contact ? borrower!.phone : null,
        alternatePhone: contact ? borrower!.alternatePhone : null,
        area: borrower!.area,
        guarantorName: contact ? borrower!.guarantorName : null,
        guarantorPhone: contact ? borrower!.guarantorPhone : null,
        pinned: borrower!.lat !== null,
        pin: contact && borrower!.lat !== null ? { lat: borrower!.lat, lng: borrower!.lng! } : null,
        noVisitUntil: borrower!.noVisitUntil,
        noVisitReason: borrower!.noVisitReason,
        photo: contact ? borrower!.photo : null,
      },
      payments,
      past: past.filter((p) => p.id !== visit.id),
      photos,
      rules,
      can: {
        start: mine && visit.status === "scheduled",
        submit: mine && visit.status === "started",
        change: manage && visit.status === "scheduled",
        correct: close && !live && visit.status !== "cancelled" && (!mine || me.role === "manager"),
        openCase: contact || me.role === "manager",
        photo: works && !closedStages(config).includes(row.stage),
      },
    });
  })
  .patch(
    "/visits/:id",
    v("param", idParam),
    v("json", z.object({ ...plan, assigneeId: id, reason: text() })),
    async (c) => c.json(await changeVisit(c.get("user"), c.req.valid("param").id, c.req.valid("json"))),
  )
  .post("/visits/:id/cancel", v("param", idParam), v("json", z.object({ reason: text() })), async (c) =>
    c.json(await cancelVisit(c.get("user"), c.req.valid("param").id, c.req.valid("json").reason)),
  )
  .post("/visits/:id/start", v("param", idParam), v("json", z.object({ fix, reason: text() })), async (c) =>
    c.json(await startVisit(c.get("user"), c.req.valid("param").id, c.req.valid("json"))),
  )
  .post(
    "/visits/:id/submit",
    v("param", idParam),
    v(
      "json",
      z.object({
        clientId: text(60),
        status: z.enum(["completed", "unsuccessful"]),
        outcome: text(120),
        remark: text(4000),
        failReason: text(120),
        at: fix,
        pinHere: z.boolean().default(false),
        photoReason: text(),
        followUp: z.object({ day, reason: text() }).nullable().default(null),
        promise: z
          .object({ amount: z.number(), day, note: text(1000) })
          .nullable()
          .default(null),
        paid: z
          .object({
            amount: z.number(),
            extent,
            day,
            channel: text(100),
            reference: text(100),
            note: text(1000),
          })
          .nullable()
          .default(null),
      }),
    ),
    async (c) => c.json(await submitVisit(c.get("user"), c.req.valid("param").id, c.req.valid("json"))),
  )
  .post(
    "/visits/:id/correct",
    v("param", idParam),
    v("json", z.object({ outcome: text(120), failReason: text(120), remark: text(4000), reason: text() })),
    async (c) => c.json(await correctVisit(c.get("user"), c.req.valid("param").id, c.req.valid("json"))),
  )

  .post(
    "/visits/:id/photos",
    v("param", idParam),
    bodyLimit({
      maxSize: PHOTO_MAX_BYTES + 64 * 1024,
      onError: () => {
        throw new AppError(413, "That photo is too large.");
      },
    }),
    async (c) => {
      const photo = (await c.req.formData()).get("photo");
      if (!(photo instanceof File) || !photo.size) throw badRequest("Take the photo again.");
      const bytes = new Uint8Array(await photo.arrayBuffer());
      return c.json(await addVisitPhoto(c.get("user"), c.req.valid("param").id, bytes));
    },
  )
  .get("/visits/:id/photos/:photoId", v("param", photoParam), async (c) => {
    const { id, photoId } = c.req.valid("param");
    const row = await visitPhoto(c.get("user"), id, photoId);
    return new Response(storage.file(visitPhotoKey(row.storedName)), {
      headers: {
        "Content-Type": row.mimeType,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  })
  .delete("/visits/:id/photos/:photoId", v("param", photoParam), async (c) => {
    const { id, photoId } = c.req.valid("param");
    return c.json(await dropVisitPhoto(c.get("user"), id, photoId));
  })

  // ---- follow-ups ----
  .get(
    "/followups",
    v(
      "query",
      z.object({
        view: z.enum(["due", "upcoming", "done"]).default("due"),
        person: z.coerce.number().int().positive().optional(),
      }),
    ),
    async (c) => {
      const me = c.get("user");
      const q = c.req.valid("query");
      const today = todayIst(clock.now());
      const where = {
        due: and(eq(caseFollowups.status, "open"), lte(caseFollowups.day, today)),
        upcoming: and(eq(caseFollowups.status, "open"), sql`${caseFollowups.day} > ${today}`),
        done: and(eq(caseFollowups.status, "done"), gte(caseFollowups.day, addDays(today, -60))),
      }[q.view];
      const items = await db
        .select({
          id: caseFollowups.id,
          caseId: caseFollowups.caseId,
          day: caseFollowups.day,
          reason: caseFollowups.reason,
          result: caseFollowups.result,
          status: caseFollowups.status,
          priority: caseFollowups.priority,
          ownerId: caseFollowups.ownerId,
          ownerName: assignee.name,
          borrowerName: borrowers.name,
          area: borrowers.area,
          phone: borrowers.phone,
        })
        .from(caseFollowups)
        .innerJoin(cases, eq(cases.id, caseFollowups.caseId))
        .innerJoin(borrowers, eq(borrowers.id, cases.borrowerId))
        .leftJoin(assignee, eq(assignee.id, caseFollowups.ownerId))
        .where(
          and(
            where,
            workOf(me, caseFollowups.ownerId),
            q.person ? eq(caseFollowups.ownerId, q.person) : undefined,
          ),
        )
        .orderBy(q.view === "done" ? desc(caseFollowups.day) : asc(caseFollowups.day), asc(caseFollowups.id))
        .limit(300);
      c.header("Cache-Control", "no-store");
      return c.json({
        today,
        // A finished one needs no phone number.
        items: items.map((f) => ({ ...f, phone: f.status === "open" ? f.phone : null })),
      });
    },
  )
  .post("/followups/:id/done", v("param", idParam), v("json", z.object({ result: text(2000) })), async (c) =>
    c.json(await finishFollowUp(c.get("user"), c.req.valid("param").id, c.req.valid("json").result)),
  )
  .post(
    "/followups/:id/move",
    v("param", idParam),
    v("json", z.object({ day, reason: text() })),
    async (c) => {
      const b = c.req.valid("json");
      return c.json(await moveFollowUp(c.get("user"), c.req.valid("param").id, b.day, b.reason));
    },
  )

  .post(
    "/payments/:id/decide",
    v("param", idParam),
    v("json", z.object({ status: z.enum(["kept", "broken", "verified", "rejected"]), note: text() })),
    async (c) => {
      const b = c.req.valid("json");
      return c.json(await decidePayment(c.get("user"), c.req.valid("param").id, b.status, b.note));
    },
  )

  .post("/payments/:id/withdraw", v("param", idParam), v("json", z.object({ reason: text() })), async (c) =>
    c.json(await withdrawPayment(c.get("user"), c.req.valid("param").id, c.req.valid("json").reason)),
  )
  .post("/payments/:id/reopen", v("param", idParam), v("json", z.object({ reason: text() })), async (c) =>
    c.json(await reopenPayment(c.get("user"), c.req.valid("param").id, c.req.valid("json").reason)),
  )

  // ---- from a spreadsheet: check first, then import ----
  .post(
    "/import",
    requirePermission("cases.manage"),
    bodyLimit({
      maxSize: 12 * 1024 * 1024,
      onError: () => {
        throw badRequest("That file is larger than 12 MB.");
      },
    }),
    async (c) => {
      const form = await c.req.formData();
      const file = form.get("file");
      if (!(file instanceof File) || !file.name) throw badRequest("Choose a CSV or Excel file.");
      return c.json(await importCases(c.get("user"), await parseSheet(file), form.get("commit") === "1"));
    },
  )
  .get(
    "/import-template",
    requirePermission("cases.manage"),
    async (c) =>
      new Response(await caseTemplate(c.get("user")), {
        headers: {
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": attachment("cases template.xlsx"),
          "Cache-Control": "private, no-store",
        },
      }),
  )

  // ---- cases ----
  .get(
    "/",
    v(
      "query",
      z.object({
        q: z.string().max(200).optional(),
        stage: z.string().max(120).optional(),
        lender: z.coerce.number().int().positive().optional(),
        branch: z.coerce.number().int().positive().optional(),
        assignee: z.string().max(20).optional(), // an id, or "none"
        priority: z.string().max(120).optional(),
        // A reported payment still to verify, or an open promise whose day has come.
        money: z.enum(["verify", "promises"]).optional(),
        where: z.string().max(2000).optional(),
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(200).default(50),
      }),
    ),
    async (c) => {
      const me = c.get("user");
      const q = c.req.valid("query");
      const config = await caseConfig();
      const closed = closedStages(config);
      const scope: SQL[] = [visibleCases(me), ...extraFilters(config, q.where)];
      const term = q.q?.trim();
      if (term) scope.push(caseMatchesText(term));
      const today = todayIst(clock.now());
      const toVerify = sql`EXISTS (SELECT 1 FROM ${casePayments} p WHERE p.case_id = ${outer(cases.id)} AND p.kind = 'reported' AND p.status = 'unverified')`;
      const promiseDue = sql`EXISTS (SELECT 1 FROM ${casePayments} p WHERE p.case_id = ${outer(cases.id)} AND p.kind = 'promise' AND p.status = 'open' AND p.day <= ${today})`;
      if (q.money) scope.push(q.money === "verify" ? toVerify : promiseDue);
      // Money can wait on a finished case, as can what someone searches for.
      const everything = Boolean(term || q.money);
      if (q.lender) scope.push(eq(cases.lenderId, q.lender));
      if (q.branch) scope.push(eq(cases.branchId, q.branch));
      if (q.priority) scope.push(eq(cases.priority, q.priority));
      if (q.assignee === "none") scope.push(notAssigned());
      else if (q.assignee && /^\d+$/.test(q.assignee)) scope.push(eq(cases.assigneeId, Number(q.assignee)));
      const counts = await db
        .select({ stage: cases.stage, n: countInt() })
        .from(cases)
        .innerJoin(borrowers, eq(borrowers.id, cases.borrowerId))
        .where(and(...scope))
        .groupBy(cases.stage);
      const stageCounts = Object.fromEntries(config.stages.map((s) => [s.key, 0])) as Record<string, number>;
      for (const r of counts) if (r.stage in stageCounts) stageCounts[r.stage] = r.n;
      // Finished cases stay out of the way until someone asks for their stage.
      const wanted = q.stage
        ? eq(cases.stage, q.stage)
        : closed.length && !everything
          ? notInArray(cases.stage, closed)
          : undefined;
      const open = config.stages
        .filter((s) => everything || !closed.includes(s.key))
        .reduce((n, s) => n + stageCounts[s.key]!, 0);
      const total = q.stage ? (stageCounts[q.stage] ?? 0) : open;
      const listed = config.fields.filter((f) => f.inList && !f.hidden);
      const rows = await db
        .select({
          row: cases,
          borrower: borrowers,
          lenderName: lenders.name,
          branchName: branches.name,
          assigneeName: assignee.name,
          assigneeLeft: sql<boolean>`${assignee.deactivatedAt} IS NOT NULL`,
          nextVisit: sql<
            string | null
          >`(SELECT min(v.day)::text FROM ${caseVisits} v WHERE v.case_id = ${outer(cases.id)} AND v.status IN ('scheduled', 'started'))`,
          nextFollowUp: sql<
            string | null
          >`(SELECT min(f.day)::text FROM ${caseFollowups} f WHERE f.case_id = ${outer(cases.id)} AND f.status = 'open')`,
          toVerify: sql<boolean>`${toVerify}`,
          promiseDue: sql<boolean>`${promiseDue}`,
        })
        .from(cases)
        .innerJoin(borrowers, eq(borrowers.id, cases.borrowerId))
        .innerJoin(lenders, eq(lenders.id, cases.lenderId))
        .leftJoin(branches, eq(branches.id, cases.branchId))
        .leftJoin(assignee, eq(assignee.id, cases.assigneeId))
        .where(and(...scope, wanted))
        .orderBy(desc(cases.updatedAt), desc(cases.id))
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize);
      c.header("Cache-Control", "no-store");
      return c.json({
        items: rows.map((r) => {
          const flat = { ...flatten(r.row, r.borrower), loanAccount: maskAccount(r.row.loanAccount) };
          const { custom, ...builtIns } = flat;
          const values: Record<string, unknown> = { ...builtIns, ...custom };
          return {
            id: r.row.id,
            number: caseNumber(r.row.id),
            reference: r.row.reference,
            borrowerName: r.borrower.name,
            area: r.borrower.area,
            lenderName: r.lenderName,
            branchName: r.branchName,
            assigneeId: r.row.assigneeId,
            assigneeName: r.assigneeName,
            assigneeLeft: r.assigneeLeft,
            stage: r.row.stage,
            priority: r.row.priority,
            amountDue: r.row.amountDue,
            nextVisit: r.nextVisit,
            nextFollowUp: r.nextFollowUp,
            toVerify: r.toVerify,
            promiseDue: r.promiseDue,
            extra: Object.fromEntries(listed.map((f) => [f.key, values[f.key] ?? null])),
          };
        }),
        today,
        total,
        totalOpen: open,
        stageCounts,
        page: q.page,
        pageSize: q.pageSize,
      });
    },
  )
  .post("/", requirePermission("cases.manage"), v("json", caseBody), async (c) => {
    const { assigneeId, managerId, ...rest } = c.req.valid("json");
    return c.json(
      await createCase(c.get("user"), {
        ...rest,
        assigneeId: assigneeId ?? null,
        managerId: managerId ?? null,
      }),
    );
  })

  .get("/:id", v("param", idParam), async (c) => {
    const me = c.get("user");
    const caseId = c.req.valid("param").id;
    const row = await visibleCase(db, me, caseId);
    const config = await caseConfig();
    const works = await mayWork(db, me, caseId);
    const [[borrower], [lender], [branch], people, visits, payments, followUps, events, files, can, tasks] =
      await Promise.all([
        db.select().from(borrowers).where(eq(borrowers.id, row.borrowerId)),
        db.select().from(lenders).where(eq(lenders.id, row.lenderId)),
        db
          .select()
          .from(branches)
          .where(eq(branches.id, row.branchId ?? 0)),
        db.select({ id: users.id, name: users.name }).from(users),
        db
          .select()
          .from(caseVisits)
          .where(eq(caseVisits.caseId, caseId))
          .orderBy(desc(caseVisits.day), desc(caseVisits.id)),
        db.select().from(casePayments).where(eq(casePayments.caseId, caseId)).orderBy(desc(casePayments.id)),
        db
          .select()
          .from(caseFollowups)
          .where(eq(caseFollowups.caseId, caseId))
          .orderBy(asc(caseFollowups.status), asc(caseFollowups.day)),
        db
          .select()
          .from(caseEvents)
          .where(eq(caseEvents.caseId, caseId))
          .orderBy(desc(caseEvents.id))
          .limit(300),
        db
          .select()
          .from(recordFiles)
          .where(
            and(eq(recordFiles.type, "case"), eq(recordFiles.recordId, caseId), isNull(recordFiles.field)),
          )
          .orderBy(desc(recordFiles.id)),
        capabilities(db, me, row, config, works),
        me.modules.includes("tasks") ? taskItems(eq(workTasks.caseId, caseId)) : [],
      ]);
    const name = (uid: number | null) => people.find((p) => p.id === uid)?.name ?? null;
    const values = flatten(row, borrower!);
    const photoCounts = await db
      .select({ visitId: caseVisitPhotos.visitId, n: countInt() })
      .from(caseVisitPhotos)
      .innerJoin(caseVisits, eq(caseVisits.id, caseVisitPhotos.visitId))
      .where(eq(caseVisits.caseId, caseId))
      .groupBy(caseVisitPhotos.visitId);
    c.header("Cache-Control", "no-store");
    return c.json({
      case: {
        id: caseId,
        number: caseNumber(caseId),
        stage: row.stage,
        lenderId: row.lenderId,
        lenderName: lender!.name,
        branchId: row.branchId,
        branchName: branch?.name ?? null,
        managerId: row.managerId,
        managerName: name(row.managerId),
        assigneeId: row.assigneeId,
        assigneeName: name(row.assigneeId),
        borrowerId: row.borrowerId,
        borrowerName: borrower!.name,
        noticeOn: row.noticeOn,
        noVisitUntil: borrower!.noVisitUntil,
        noVisitReason: borrower!.noVisitReason,
        photo: borrower!.photo,
        pin: borrower!.lat !== null ? { lat: borrower!.lat, lng: borrower!.lng! } : null,
        closedAt: row.closedAt,
        closeReason: row.closeReason,
        closeNote: row.closeNote,
        createdAt: row.createdAt,
      },
      // The whole account number is for the people who manage the case.
      values: { ...values, loanAccount: can.manage ? values.loanAccount : maskAccount(row.loanAccount) },
      visits: visits.map((x) => ({
        ...x,
        assigneeName: name(x.assigneeId),
        photos: photoCounts.find((n) => n.visitId === x.id)?.n ?? 0,
      })),
      payments: payments.map((p) => ({ ...p, byName: name(p.createdBy), decidedByName: name(p.decidedBy) })),
      // What is still due, from the same rows: rejected and withdrawn ones count nowhere.
      money: caseMoney(row.amountDue, payments),
      followUps: followUps.map((f) => ({ ...f, ownerName: name(f.ownerId) })),
      tasks,
      events,
      files: files.map((f) => ({
        id: f.id,
        name: f.name,
        size: f.size,
        byName: name(f.uploadedBy),
        mine: f.uploadedBy === me.id,
        createdAt: f.createdAt,
      })),
      can,
    });
  })
  .post(
    "/:id/borrower-photo",
    v("param", idParam),
    bodyLimit({
      maxSize: PHOTO_MAX_BYTES + 64 * 1024,
      onError: () => {
        throw new AppError(413, "That photo is too large.");
      },
    }),
    async (c) => {
      const photo = (await c.req.formData()).get("photo");
      if (!(photo instanceof File) || !photo.size) throw badRequest("Choose a photo.");
      const bytes = new Uint8Array(await photo.arrayBuffer());
      return c.json(await setBorrowerPhoto(c.get("user"), c.req.valid("param").id, bytes));
    },
  )
  .delete("/:id/borrower-photo", v("param", idParam), async (c) =>
    c.json(await setBorrowerPhoto(c.get("user"), c.req.valid("param").id, null)),
  )
  .get("/:id/borrower-photo", v("param", idParam), async (c) => {
    const row = await visibleCase(db, c.get("user"), c.req.valid("param").id);
    const [b] = await db
      .select({ photo: borrowers.photo, mime: borrowers.photoMime })
      .from(borrowers)
      .where(eq(borrowers.id, row.borrowerId));
    if (!b?.photo || !storage.exists(borrowerPhotoKey(b.photo))) throw notFound("There is no photo.");
    return new Response(storage.file(borrowerPhotoKey(b.photo)), {
      headers: {
        "Content-Type": b.mime ?? "image/jpeg",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  })
  .post("/:id/seen", v("param", idParam), async (c) => {
    const me = c.get("user");
    await visibleCase(db, me, c.req.valid("param").id);
    await markRead(db, me.id, { caseId: c.req.valid("param").id });
    return c.json({ ok: true });
  })
  .patch("/:id", v("param", idParam), v("json", caseBody), async (c) =>
    c.json(await updateCase(c.get("user"), c.req.valid("param").id, c.req.valid("json"))),
  )
  .post(
    "/:id/assign",
    v("param", idParam),
    v("json", z.object({ assigneeId: id.nullable(), managerId: id.nullable().optional(), reason: text() })),
    async (c) => {
      const b = c.req.valid("json");
      return c.json(
        await assignCase(c.get("user"), c.req.valid("param").id, { ...b, reason: b.reason.trim() }),
      );
    },
  )
  .post(
    "/:id/stage",
    v("param", idParam),
    v("json", z.object({ stage: z.string().max(120), reason: text(120), note: text(2000) })),
    async (c) => c.json(await moveCase(c.get("user"), c.req.valid("param").id, c.req.valid("json"))),
  )
  .post(
    "/:id/visits",
    v("param", idParam),
    v(
      "json",
      z.object({
        ...plan,
        assigneeId: id,
        priority: z
          .string()
          .max(120)
          .nullish()
          .transform((s) => s || null),
        instructions: text(2000),
      }),
    ),
    async (c) => c.json(await scheduleVisit(c.get("user"), c.req.valid("param").id, c.req.valid("json"))),
  )
  .post(
    "/:id/followups",
    v("param", idParam),
    v(
      "json",
      z.object({ day, reason: text(), ownerId: id.nullish(), priority: z.string().max(120).nullish() }),
    ),
    async (c) => {
      const me = c.get("user");
      const caseId = c.req.valid("param").id;
      const b = c.req.valid("json");
      return c.json(
        await transaction(async (tx) => {
          const row = await visibleCase(tx, me, caseId, true);
          if (!(await mayWork(tx, me, caseId))) throw forbidden("This case is not yours to work on.");
          assertOpen(await caseConfig(tx), row);
          let ownerId = b.ownerId ?? me.id;
          if (ownerId !== me.id) {
            await caseFor(tx, me, caseId, "cases.manage");
            if (!(await assignable(me, tx)).some((p) => p.id === ownerId))
              throw badRequest("Choose someone you look after.");
          } else ownerId = me.id;
          await addFollowUp(tx, me, row, {
            day: b.day,
            reason: b.reason,
            ownerId,
            visitId: null,
            priority: b.priority || null,
          });
          changed();
          return { ok: true, message: "Follow-up added." };
        }),
      );
    },
  )
  .post(
    "/:id/payments",
    v("param", idParam),
    v(
      "json",
      z.object({
        kind: z.enum(["promise", "reported"]),
        amount: z.number(),
        extent,
        day,
        channel: text(100),
        reference: text(100),
        note: text(1000),
      }),
    ),
    async (c) => {
      const me = c.get("user");
      const caseId = c.req.valid("param").id;
      const b = c.req.valid("json");
      return c.json(
        await transaction(async (tx) => {
          const row = await visibleCase(tx, me, caseId, true);
          if (!(await mayWork(tx, me, caseId))) throw forbidden("This case is not yours to work on.");
          assertOpen(await caseConfig(tx), row);
          if (b.kind === "promise") await addPromise(tx, me, row, null, b, true);
          else await addPaid(tx, me, row, null, b);
          changed();
          return {
            ok: true,
            message: b.kind === "promise" ? "Promise recorded." : "Recorded, waiting to be verified.",
          };
        }),
      );
    },
  )
  .post(
    "/:id/notes",
    v("param", idParam),
    v("json", z.object({ note: required("A note", 4000) })),
    async (c) => {
      const me = c.get("user");
      const caseId = c.req.valid("param").id;
      return c.json(
        await transaction(async (tx) => {
          await visibleCase(tx, me, caseId);
          if (!(await mayWork(tx, me, caseId))) throw forbidden("This case is not yours to work on.");
          await record(tx, me, caseId, "Note", c.req.valid("json").note);
          changed();
          return { ok: true, message: "Note added." };
        }),
      );
    },
  )
  .put(
    "/:id/pin",
    v("param", idParam),
    v(
      "json",
      z.object({
        pin: z
          .object({
            lat: z.number().min(-90, OFF_MAP).max(90, OFF_MAP),
            lng: z.number().min(-180, OFF_MAP).max(180, OFF_MAP),
          })
          .nullable(),
      }),
    ),
    async (c) => {
      const me = c.get("user");
      return c.json(
        await transaction(async (tx) => {
          const row = await caseFor(tx, me, c.req.valid("param").id, "cases.manage");
          const { pin } = c.req.valid("json");
          await setPin(tx, me, row, pin, "By hand");
          changed();
          return { ok: true, message: pin ? "Place saved." : "Place removed." };
        }),
      );
    },
  )
  .put(
    "/:id/pause",
    v("param", idParam),
    v("json", z.object({ until: day.nullable(), reason: str(300) })),
    async (c) => {
      const b = c.req.valid("json");
      return c.json(await pauseVisits(c.get("user"), c.req.valid("param").id, b.until || null, b.reason));
    },
  )
  .post("/:id/files", v("param", idParam), v("json", z.object({ fileId: id })), async (c) => {
    const me = c.get("user");
    const caseId = c.req.valid("param").id;
    return c.json(
      await transaction(async (tx) => {
        await visibleCase(tx, me, caseId);
        if (!(await mayWork(tx, me, caseId))) throw forbidden("This case is not yours to work on.");
        const file = await claimUpload(tx, me, "case", c.req.valid("json").fileId, caseId);
        await record(tx, me, caseId, "File Added", file.name);
        changed();
        return { ok: true, message: `${file.name} added.` };
      }),
    );
  })
  .delete(
    "/:id/files/:fileId",
    v(
      "param",
      z.object({ id: z.coerce.number().int().positive(), fileId: z.coerce.number().int().positive() }),
    ),
    async (c) => {
      const me = c.get("user");
      const p = c.req.valid("param");
      return c.json(
        await transaction(async (tx) => {
          await visibleCase(tx, me, p.id);
          const [file] = await tx
            .select()
            .from(recordFiles)
            .where(
              and(
                eq(recordFiles.id, p.fileId),
                eq(recordFiles.type, "case"),
                eq(recordFiles.recordId, p.id),
                isNull(recordFiles.field),
              ),
            );
          const row = found(file, "File not found.");
          if (row.uploadedBy !== me.id) await caseFor(tx, me, p.id, "cases.manage");
          await dropFile(tx, row);
          await record(tx, me, p.id, "File Removed", row.name);
          changed();
          return { ok: true, message: `${row.name} removed.` };
        }),
      );
    },
  );
