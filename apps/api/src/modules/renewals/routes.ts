// Renewals: recurring services a client pays for (domains, hosting, email, AMC…). Each service
// has one open "cycle" (its next renewal); closing it as renewed rolls the service forward and
// opens the next one. A daily job reminds the owner as the due date approaches.
import {
  addMonths,
  CYCLE_STEP_KEYS,
  cycleStatusLabel,
  occurrencesBetween,
  RENEWAL_CYCLE_MONTHS,
  RENEWAL_TYPE_KEYS,
  RENEWAL_TYPES,
  type RenewalType,
  renewalTypeLabel,
  SERVICE_STATUSES,
} from "@crm/shared/renewals";
import { addDays, daysBetween, isIsoDate, shortDate, todayIst } from "@crm/shared/time";
import { and, asc, desc, sql as dsql, eq, inArray, isNull } from "drizzle-orm";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { managerOnly } from "../../auth/middleware";
import { db } from "../../db/client";
import {
  companies,
  invoices,
  notifications,
  renewalCycles,
  renewalEvents,
  renewalLeadTimes,
  renewalServices,
  users,
} from "../../db/schema";
import { registerJob } from "../../jobs";
import { logActivity } from "../../lib/audit";
import { type CurrentUser, router } from "../../lib/context";
import { badRequest, found, notFound } from "../../lib/errors";
import { pushCounts } from "../../lib/realtime";
import { type Tx, transaction } from "../../lib/tx";
import { idParam, optDate, optId, optNumber, str, v } from "../../lib/validate";
import { parseSheet } from "../leads/service";
import { notify } from "../notifications/service";
import { importRenewals, importTemplate } from "./import";

type CycleRow = typeof renewalCycles.$inferSelect;

const isManager = (u: CurrentUser) => u.role === "manager";

// ---------- reading ----------

const owner = users;

function baseSelect() {
  return db
    .select({
      service: renewalServices,
      companyName: companies.name,
      ownerName: owner.name,
      cycleId: renewalCycles.id,
      cycleStatus: renewalCycles.status,
      cycleAmount: renewalCycles.amount,
      invoiceId: renewalCycles.invoiceId,
      invoiceNo: invoices.invoiceNo,
      companyPhone: companies.phone,
      companyEmail: companies.email,
    })
    .from(renewalServices)
    .leftJoin(companies, eq(companies.id, renewalServices.companyId))
    .leftJoin(owner, eq(owner.id, renewalServices.ownerId))
    .leftJoin(
      renewalCycles,
      and(eq(renewalCycles.serviceId, renewalServices.id), isNull(renewalCycles.closedAt)),
    )
    .leftJoin(invoices, eq(invoices.id, renewalCycles.invoiceId));
}
type Joined = Awaited<ReturnType<typeof baseSelect>>[number];

/** What the screens get. Our cost (and so the margin) is for managers only. */
function view(me: CurrentUser, r: Joined) {
  const s = r.service;
  return {
    id: s.id,
    type: s.type as RenewalType,
    name: s.name,
    vendor: s.vendor,
    quantity: s.quantity,
    cycleMonths: s.cycleMonths,
    startDate: s.startDate,
    nextDue: s.nextDue,
    clientPrice: s.clientPrice,
    vendorCost: isManager(me) ? s.vendorCost : null,
    vendorAutoRenew: s.vendorAutoRenew,
    status: s.status,
    notes: s.notes,
    companyId: s.companyId,
    companyName: r.companyName,
    ownerId: s.ownerId,
    ownerName: r.ownerName,
    // The renewal now in progress; null once the service is cancelled.
    cycle: r.cycleId
      ? {
          id: r.cycleId,
          status: r.cycleStatus!,
          amount: r.cycleAmount,
          invoiceId: r.invoiceId,
          invoiceNo: r.invoiceNo,
        }
      : null,
    // For writing to the client about it.
    companyPhone: r.companyPhone,
    companyEmail: r.companyEmail,
  };
}

async function serviceById(id: number) {
  const [row] = await baseSelect().where(eq(renewalServices.id, id));
  return found(row, "Renewal not found.");
}

async function leadDays(): Promise<Record<string, number[]>> {
  const saved = await db.select().from(renewalLeadTimes);
  const out: Record<string, number[]> = {};
  for (const t of RENEWAL_TYPES) out[t.key] = [...t.leadDays];
  for (const row of saved) out[row.type] = row.days;
  return out;
}

// ---------- writing ----------

const serviceBody = z.object({
  companyId: optId,
  type: str(20),
  name: str(200),
  vendor: str(80),
  quantity: optNumber,
  cycleMonths: optNumber,
  startDate: optDate,
  nextDue: optDate,
  clientPrice: optNumber,
  vendorCost: optNumber.optional(),
  vendorAutoRenew: z.boolean().default(false),
  ownerId: optId,
  notes: str(5000),
});

async function serviceInput(me: CurrentUser, body: z.infer<typeof serviceBody>) {
  const fields: Record<string, string> = {};
  if (!body.name) fields.name = "Say what is being renewed, for example the domain name.";
  if (!(RENEWAL_TYPE_KEYS as string[]).includes(body.type)) fields.type = "Choose a type.";
  if (!body.companyId) fields.companyId = "Choose the client.";
  if (!body.nextDue || !isIsoDate(body.nextDue)) fields.nextDue = "Enter the next renewal date.";
  if (body.startDate && !isIsoDate(body.startDate)) fields.startDate = "Enter a valid start date.";
  const cycleMonths = body.cycleMonths ?? 12;
  if (!RENEWAL_CYCLE_MONTHS.includes(cycleMonths)) fields.cycleMonths = "Choose how often it renews.";
  const quantity = body.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100_000)
    fields.quantity = "Enter a whole number.";
  for (const key of ["clientPrice", "vendorCost"] as const) {
    const n = body[key];
    if (n !== null && n !== undefined && (n < 0 || n > 1e11)) fields[key] = "Enter an amount of 0 or more.";
  }
  if (Object.keys(fields).length) throw badRequest(Object.values(fields)[0]!, fields);
  if (
    !(await db.select({ id: companies.id }).from(companies).where(eq(companies.id, body.companyId!))).length
  )
    throw badRequest("Choose a valid client.", { companyId: "Choose a valid client." });
  const ownerId = body.ownerId ?? me.id;
  if (!(await db.select({ id: users.id }).from(users).where(eq(users.id, ownerId))).length)
    throw badRequest("Choose a valid owner.", { ownerId: "Choose a valid owner." });
  return {
    companyId: body.companyId!,
    type: body.type,
    name: body.name,
    vendor: body.vendor,
    quantity,
    cycleMonths,
    startDate: body.startDate,
    nextDue: body.nextDue!,
    clientPrice: body.clientPrice ?? 0,
    vendorAutoRenew: body.vendorAutoRenew,
    ownerId,
    notes: body.notes,
    // Only a manager sets what the service costs us; otherwise it is left as it was.
    ...(isManager(me) && body.vendorCost !== undefined ? { vendorCost: body.vendorCost ?? 0 } : {}),
  };
}

async function addEvent(tx: Tx, cycleId: number, me: CurrentUser | null, kind: string, body: string) {
  await tx.insert(renewalEvents).values({ cycleId, userId: me?.id ?? null, kind, body });
}

async function openCycle(tx: Tx, serviceId: number) {
  const [row] = await tx
    .select()
    .from(renewalCycles)
    .where(and(eq(renewalCycles.serviceId, serviceId), isNull(renewalCycles.closedAt)));
  return row ?? null;
}

// ---------- reminders ----------

/**
 * Remind the owner as each lead time is reached (60, 30, 15… days before), once per lead time,
 * and once more when it goes overdue. Managers are included in the last week and when overdue,
 * while nobody has contacted the client yet.
 */
export async function sendRenewalReminders(today = todayIst()) {
  const lead = await leadDays();
  const rows = await db
    .select({ cycle: renewalCycles, service: renewalServices, companyName: companies.name })
    .from(renewalCycles)
    .innerJoin(renewalServices, eq(renewalServices.id, renewalCycles.serviceId))
    .leftJoin(companies, eq(companies.id, renewalServices.companyId))
    .where(and(isNull(renewalCycles.closedAt), eq(renewalServices.status, "active")));
  const managers = (
    await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.role, "manager"), isNull(users.deactivatedAt)))
  ).map((u) => u.id);
  let sent = 0;
  for (const { cycle, service, companyName } of rows) {
    const left = daysBetween(today, cycle.dueDate);
    // -1 stands for "overdue". Lead times already passed when the service was added count as done.
    const reached = left < 0 ? [-1] : (lead[service.type] ?? []).filter((d) => d >= left);
    const fresh = reached.filter((d) => !cycle.remindedDays.includes(d));
    if (!fresh.length) continue;
    const untouched = cycle.status === "upcoming";
    const recipients = new Set<number>();
    if (service.ownerId) recipients.add(service.ownerId);
    if (untouched && left <= 7) for (const id of managers) recipients.add(id);
    const when =
      left < 0
        ? `was due ${shortDate(cycle.dueDate)} (${-left} ${left === -1 ? "day" : "days"} overdue)`
        : left === 0
          ? "is due today"
          : `is due ${shortDate(cycle.dueDate)} (in ${left} ${left === 1 ? "day" : "days"})`;
    await transaction(async (tx) => {
      await tx
        .update(renewalCycles)
        .set({ remindedDays: [...new Set([...cycle.remindedDays, ...reached])] })
        .where(eq(renewalCycles.id, cycle.id));
      for (const userId of recipients) {
        await notify(tx, {
          userId,
          kind: left < 0 ? "renewal_overdue" : "renewal_due",
          renewalId: service.id,
          title: `${renewalTypeLabel(service.type)} renewal: ${service.name}`,
          body: `${companyName ?? "Client"} · ${when} · ${cycleStatusLabel(cycle.status)}`,
        });
        sent += 1;
      }
    });
  }
  return sent;
}

registerJob({
  name: "renewal-reminders",
  everyMinutes: 60,
  module: "renewals",
  run: async () => void (await sendRenewalReminders()),
});

// ---------- routes ----------

const listQuery = z.object({
  type: z.string().optional(),
  ownerId: z.coerce.number().int().positive().optional(),
  companyId: z.coerce.number().int().positive().optional(),
  status: z.string().optional(),
  q: z.string().optional(),
});

export const renewalsRoutes = router()
  .get("/", v("query", listQuery), async (c) => {
    const me = c.get("user");
    const q = c.req.valid("query");
    const status =
      q.status && (SERVICE_STATUSES as readonly string[]).includes(q.status) ? q.status : "active";
    const term = q.q?.trim();
    const rows = await baseSelect()
      .where(
        and(
          eq(renewalServices.status, status),
          q.type ? eq(renewalServices.type, q.type) : undefined,
          q.ownerId ? eq(renewalServices.ownerId, q.ownerId) : undefined,
          q.companyId ? eq(renewalServices.companyId, q.companyId) : undefined,
          term
            ? dsql`(${renewalServices.name} ILIKE ${`%${term}%`} OR ${companies.name} ILIKE ${`%${term}%`} OR ${renewalServices.vendor} ILIKE ${`%${term}%`})`
            : undefined,
        ),
      )
      .orderBy(asc(renewalServices.nextDue), asc(renewalServices.id));
    c.header("Cache-Control", "no-store");
    return c.json({ items: rows.map((r) => view(me, r)), today: todayIst() });
  })

  // Everything falling due in a month, including later repeats of short cycles.
  .get("/calendar", v("query", z.object({ month: z.string().regex(/^\d{4}-\d{2}$/) })), async (c) => {
    const me = c.get("user");
    const month = c.req.valid("query").month;
    const from = `${month}-01`;
    const to = addDays(addMonths(from, 1), -1);
    const rows = await baseSelect().where(eq(renewalServices.status, "active"));
    const items = rows.flatMap((r) =>
      occurrencesBetween(r.service.nextDue, r.service.cycleMonths, from, to).map((date) => ({
        date,
        // Only the first occurrence is the renewal in progress; later ones are projections.
        current: date === r.service.nextDue,
        ...view(me, r),
      })),
    );
    items.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
    return c.json({ items, month, today: todayIst() });
  })

  .get("/options", async (c) => {
    const [companyList, people] = await Promise.all([
      db
        .select({ id: companies.id, name: companies.name })
        .from(companies)
        .orderBy(dsql`lower(${companies.name})`),
      db
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(isNull(users.deactivatedAt))
        .orderBy(asc(users.name)),
    ]);
    return c.json({ companies: companyList, users: people, leadDays: await leadDays() });
  })

  .put(
    "/lead-times",
    managerOnly,
    v("json", z.object({ type: z.string(), days: z.array(z.coerce.number().int().min(0).max(365)).max(10) })),
    async (c) => {
      const { type, days } = c.req.valid("json");
      if (!(RENEWAL_TYPE_KEYS as string[]).includes(type)) throw badRequest("Choose a valid type.");
      const clean = [...new Set(days)].sort((a, b) => b - a);
      if (!clean.length) throw badRequest("Enter at least one reminder, in days before the due date.");
      await db
        .insert(renewalLeadTimes)
        .values({ type, days: clean })
        .onConflictDoUpdate({ target: renewalLeadTimes.type, set: { days: clean } });
      return c.json({ ok: true, leadDays: await leadDays(), message: "Reminder times saved." });
    },
  )

  // What needs chasing now: overdue or due within two weeks. Managers see everyone's.
  .get("/attention", async (c) => {
    const me = c.get("user");
    const today = todayIst();
    const rows = await baseSelect()
      .where(
        and(
          eq(renewalServices.status, "active"),
          dsql`${renewalServices.nextDue} <= ${addDays(today, 14)}`,
          isManager(me) ? undefined : eq(renewalServices.ownerId, me.id),
        ),
      )
      .orderBy(asc(renewalServices.nextDue), asc(renewalServices.id));
    c.header("Cache-Control", "no-store");
    return c.json({ items: rows.slice(0, 8).map((r) => view(me, r)), total: rows.length, today });
  })

  // ---- bulk load from a spreadsheet: check first, then import ----
  .post(
    "/import",
    bodyLimit({
      maxSize: 12 * 1024 * 1024,
      onError: () => {
        throw badRequest("That file is larger than 12 MB.");
      },
    }),
    async (c) => {
      const form = await c.req.formData();
      const file = form.get("file");
      if (!(file instanceof File) || !file.name) throw badRequest("Choose a CSV or Excel file to import.");
      const rows = await parseSheet(file);
      if (!rows.length) throw badRequest("That file has no rows under its heading.");
      return c.json(
        await importRenewals(c.get("user"), rows, {
          commit: form.get("commit") === "1",
          createCompanies: form.get("createCompanies") === "1",
        }),
      );
    },
  )
  .get("/import-template", async () => {
    return new Response(await importTemplate(), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": 'attachment; filename="renewals-template.xlsx"',
      },
    });
  })

  .post("/", v("json", serviceBody), async (c) => {
    const me = c.get("user");
    const input = await serviceInput(me, c.req.valid("json"));
    const id = await transaction(async (tx) => {
      const [row] = await tx
        .insert(renewalServices)
        .values({ ...input, createdBy: me.id })
        .returning();
      const [cycle] = await tx
        .insert(renewalCycles)
        .values({ serviceId: row!.id, dueDate: row!.nextDue, amount: row!.clientPrice })
        .returning();
      await addEvent(tx, cycle!.id, me, "status", "Renewal added");
      await logActivity(tx, me, "Renewal Added", "renewal", row!.id, row!.name, renewalTypeLabel(row!.type));
      return row!.id;
    });
    return c.json({ renewal: view(me, await serviceById(id)), message: "Renewal added." });
  })

  .get("/:id", v("param", idParam), async (c) => {
    const me = c.get("user");
    const { id } = c.req.valid("param");
    const row = await serviceById(id);
    const cycles = await db
      .select()
      .from(renewalCycles)
      .where(eq(renewalCycles.serviceId, id))
      .orderBy(desc(renewalCycles.dueDate));
    const events = cycles.length
      ? await db
          .select({
            id: renewalEvents.id,
            cycleId: renewalEvents.cycleId,
            kind: renewalEvents.kind,
            body: renewalEvents.body,
            createdAt: renewalEvents.createdAt,
            userId: renewalEvents.userId,
            userName: users.name,
          })
          .from(renewalEvents)
          .leftJoin(users, eq(users.id, renewalEvents.userId))
          .where(
            inArray(
              renewalEvents.cycleId,
              cycles.map((x) => x.id),
            ),
          )
          .orderBy(desc(renewalEvents.id))
      : [];
    // Opening the renewal reads its reminders.
    const read = await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(
        and(eq(notifications.userId, me.id), eq(notifications.renewalId, id), isNull(notifications.readAt)),
      )
      .returning({ id: notifications.id });
    if (read.length) pushCounts(me.id);
    c.header("Cache-Control", "no-store");
    return c.json({
      renewal: view(me, row),
      today: todayIst(),
      cycles: cycles.map((x: CycleRow) => ({
        id: x.id,
        dueDate: x.dueDate,
        status: x.status,
        amount: x.amount,
        closedAt: x.closedAt?.toISOString() ?? null,
      })),
      events: events.map((e) => ({ ...e, createdAt: e.createdAt.toISOString() })),
    });
  })

  .patch(
    "/:id",
    v("param", idParam),
    v("json", serviceBody.extend({ status: z.string().optional() })),
    async (c) => {
      const me = c.get("user");
      const { id } = c.req.valid("param");
      const before = (await serviceById(id)).service;
      const body = c.req.valid("json");
      const input = await serviceInput(me, body);
      const status = body.status ?? before.status;
      if (!(SERVICE_STATUSES as readonly string[]).includes(status))
        throw badRequest("Choose a valid status.");
      await transaction(async (tx) => {
        await tx
          .update(renewalServices)
          .set({ ...input, status, updatedAt: new Date() })
          .where(eq(renewalServices.id, id));
        let cycle: CycleRow | null | undefined = await openCycle(tx, id);
        if (status === "cancelled") {
          if (cycle) {
            await tx
              .update(renewalCycles)
              .set({ status: "not_renewing", closedAt: new Date() })
              .where(eq(renewalCycles.id, cycle.id));
            await addEvent(tx, cycle.id, me, "status", "Service cancelled");
          }
        } else {
          // The open renewal follows the service's date and price; a reactivated service gets one back.
          if (!cycle) {
            [cycle] = await tx
              .insert(renewalCycles)
              .values({ serviceId: id, dueDate: input.nextDue, amount: input.clientPrice })
              .onConflictDoUpdate({
                target: [renewalCycles.serviceId, renewalCycles.dueDate],
                set: { status: "upcoming", closedAt: null, amount: input.clientPrice, remindedDays: [] },
              })
              .returning();
            await addEvent(tx, cycle!.id, me, "status", "Service reactivated");
          } else if (cycle.dueDate !== input.nextDue || cycle.amount !== input.clientPrice) {
            const moved = cycle.dueDate !== input.nextDue;
            await tx
              .update(renewalCycles)
              // A new date starts its reminders afresh.
              .set({
                dueDate: input.nextDue,
                amount: input.clientPrice,
                ...(moved ? { remindedDays: [] } : {}),
              })
              .where(eq(renewalCycles.id, cycle.id));
            if (moved)
              await addEvent(
                tx,
                cycle.id,
                me,
                "status",
                `Due date changed from ${shortDate(cycle.dueDate)} to ${shortDate(input.nextDue)}`,
              );
          }
        }
        await logActivity(tx, me, "Renewal Updated", "renewal", id, input.name, "");
      });
      return c.json({ renewal: view(me, await serviceById(id)), message: "Renewal saved." });
    },
  )

  .delete("/:id", managerOnly, v("param", idParam), async (c) => {
    const me = c.get("user");
    const { id } = c.req.valid("param");
    const row = (await serviceById(id)).service;
    await transaction(async (tx) => {
      await tx.delete(renewalServices).where(eq(renewalServices.id, id));
      await logActivity(tx, me, "Renewal Deleted", "renewal", id, row.name, "");
    });
    return c.json({ ok: true, message: "Renewal deleted." });
  })

  // ---- the renewal in progress ----
  .post("/:id/step", v("param", idParam), v("json", z.object({ status: z.string() })), async (c) => {
    const me = c.get("user");
    const { id } = c.req.valid("param");
    const { status } = c.req.valid("json");
    if (!(CYCLE_STEP_KEYS as string[]).includes(status)) throw badRequest("Choose a valid step.");
    await serviceById(id);
    await transaction(async (tx) => {
      const cycle = await openCycle(tx, id);
      if (!cycle) throw badRequest("This service has no renewal in progress.");
      if (cycle.status === status) return;
      await tx.update(renewalCycles).set({ status }).where(eq(renewalCycles.id, cycle.id));
      await addEvent(tx, cycle.id, me, "status", `Marked: ${cycleStatusLabel(status)}`);
    });
    return c.json({ renewal: view(me, await serviceById(id)) });
  })

  // Done for this period: the service moves to its next due date and a new renewal opens.
  .post("/:id/renew", v("param", idParam), async (c) => {
    const me = c.get("user");
    const { id } = c.req.valid("param");
    const service = (await serviceById(id)).service;
    const next = await transaction(async (tx) => {
      const cycle = await openCycle(tx, id);
      if (!cycle) throw badRequest("This service has no renewal in progress.");
      const nextDue = addMonths(cycle.dueDate, service.cycleMonths);
      await tx
        .update(renewalCycles)
        .set({ status: "renewed", closedAt: new Date() })
        .where(eq(renewalCycles.id, cycle.id));
      await addEvent(tx, cycle.id, me, "status", `Renewed. Next due ${shortDate(nextDue)}`);
      await tx
        .update(renewalServices)
        .set({ nextDue, updatedAt: new Date() })
        .where(eq(renewalServices.id, id));
      const [opened] = await tx
        .insert(renewalCycles)
        .values({ serviceId: id, dueDate: nextDue, amount: service.clientPrice })
        .returning();
      await addEvent(tx, opened!.id, me, "status", "Next renewal opened");
      await logActivity(tx, me, "Renewal Completed", "renewal", id, service.name, `Next due ${nextDue}`);
      return nextDue;
    });
    return c.json({
      renewal: view(me, await serviceById(id)),
      message: `Renewed. Next due ${shortDate(next)}.`,
    });
  })

  .post("/:id/not-renewing", v("param", idParam), v("json", z.object({ reason: str(500) })), async (c) => {
    const me = c.get("user");
    const { id } = c.req.valid("param");
    const service = (await serviceById(id)).service;
    const { reason } = c.req.valid("json");
    await transaction(async (tx) => {
      const cycle = await openCycle(tx, id);
      if (!cycle) throw badRequest("This service has no renewal in progress.");
      await tx
        .update(renewalCycles)
        .set({ status: "not_renewing", closedAt: new Date() })
        .where(eq(renewalCycles.id, cycle.id));
      await addEvent(
        tx,
        cycle.id,
        me,
        "status",
        reason ? `Client is not renewing: ${reason}` : "Client is not renewing",
      );
      await tx
        .update(renewalServices)
        .set({ status: "cancelled", updatedAt: new Date() })
        .where(eq(renewalServices.id, id));
      await logActivity(tx, me, "Renewal Not Renewing", "renewal", id, service.name, reason);
    });
    return c.json({ renewal: view(me, await serviceById(id)), message: "Marked as not renewing." });
  })

  // A note, or a record of contacting the client.
  .post(
    "/:id/events",
    v("param", idParam),
    v("json", z.object({ body: str(2000), kind: z.enum(["note", "contact"]).default("note") })),
    async (c) => {
      const me = c.get("user");
      const { id } = c.req.valid("param");
      const { body, kind } = c.req.valid("json");
      if (!body) throw badRequest("Write a note first.");
      await serviceById(id);
      await transaction(async (tx) => {
        let cycle: CycleRow | null | undefined = await openCycle(tx, id);
        if (!cycle) {
          // A cancelled service: the note goes on its last renewal.
          [cycle] = await tx
            .select()
            .from(renewalCycles)
            .where(eq(renewalCycles.serviceId, id))
            .orderBy(desc(renewalCycles.dueDate))
            .limit(1);
        }
        if (!cycle) throw notFound("Renewal not found.");
        await addEvent(tx, cycle.id, me, kind, body);
        // Logging a contact moves an untouched renewal on by itself.
        if (kind === "contact" && cycle.status === "upcoming" && !cycle.closedAt)
          await tx.update(renewalCycles).set({ status: "contacted" }).where(eq(renewalCycles.id, cycle.id));
      });
      return c.json({ ok: true });
    },
  );
