// Plans and billing, written down by hand: there is no payment gateway. A company's paid time comes from the
// payments recorded for it. Its managers are reminded before it ends, and a company that asked for it is
// paused a week after.
import { addDays, longDate, todayIst } from "@crm/shared/time";
import { and, count, desc, sql as dsql, eq, inArray, isNull, max, ne } from "drizzle-orm";
import { db } from "../db/client";
import { users } from "../db/schema";
import { closeAllSockets } from "../lib/realtime";
import { notify } from "../modules/notifications/service";
import { runInTenant } from "../tenancy/context";
import { cleanModules } from "../tenancy/provision";
import { control, refreshTenants, toTenant } from "../tenancy/registry";
import { payments, plans, platformAudit, tenants } from "../tenancy/schema";

export type Plan = typeof plans.$inferSelect;
type Row = typeof tenants.$inferSelect;

/** Days after the paid time or trial ends before a company that asked for it is paused. */
export const GRACE_DAYS = 7;
/** Reminders start this many days before. */
export const REMIND_DAYS = 7;
/** Written as the pause reason, so a payment can lift a pause the system made and no other. */
export const AUTO_PAUSE_REASON = "Payment overdue (paused by itself)";

export type BillingState = "none" | "free" | "unpaid" | "trial" | "paid" | "due_soon" | "overdue";

const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** Where a company stands. `dueOn` is the last day it is paid or on trial for. */
export function billingOf(t: Row, plan: Plan | null, today = todayIst()) {
  const price = t.price ?? plan?.price ?? 0;
  const period = (plan?.period ?? "month") as "month" | "year";
  const base = { planId: t.planId, planName: plan?.name ?? null, price, period, autoPause: t.autoPause };
  const billing = {
    ...base,
    billingEmail: t.billingEmail,
    trialEndsAt: t.trialEndsAt,
    paidUntil: t.paidUntil,
  };
  if (t.isPrimary || (!plan && t.price === null))
    return { ...billing, state: "none" as BillingState, dueOn: null, daysLeft: null, onTrial: false };
  if (price === 0)
    return { ...billing, state: "free" as BillingState, dueOn: null, daysLeft: null, onTrial: false };
  const onTrial = !!t.trialEndsAt && (!t.paidUntil || t.trialEndsAt > t.paidUntil);
  const dueOn = onTrial ? t.trialEndsAt : t.paidUntil;
  if (!dueOn) return { ...billing, state: "unpaid" as BillingState, dueOn: null, daysLeft: null, onTrial };
  const daysLeft = daysBetween(today, dueOn);
  const state: BillingState =
    daysLeft < 0 ? "overdue" : daysLeft <= REMIND_DAYS ? "due_soon" : onTrial ? "trial" : "paid";
  return { ...billing, state, dueOn, daysLeft, onTrial };
}
export type Billing = ReturnType<typeof billingOf>;

/** What a plan brings in each month, in rupees. */
export const monthly = (price: number, period: string) =>
  period === "year" ? Math.round(price / 12) : price;

export async function plansById() {
  const rows = await control.select().from(plans);
  return new Map(rows.map((p) => [p.id, p]));
}

export async function planList() {
  const rows = await control.select().from(plans).orderBy(plans.price, plans.name);
  const used = await control
    .select({ planId: tenants.planId, n: count() })
    .from(tenants)
    .groupBy(tenants.planId);
  const counts = new Map(used.map((u) => [u.planId, u.n]));
  return rows.map((p) => ({
    ...p,
    createdAt: p.createdAt.toISOString(),
    archivedAt: p.archivedAt?.toISOString() ?? null,
    companies: counts.get(p.id) ?? 0,
  }));
}

/** A plan's modules and limit, copied onto every company on it (the first company keeps everything). */
export async function applyPlan(plan: Plan) {
  const changed = await control
    .update(tenants)
    .set({ modules: cleanModules(plan.modules as never), maxUsers: plan.maxUsers, updatedAt: new Date() })
    .where(and(eq(tenants.planId, plan.id), eq(tenants.isPrimary, false)))
    .returning({ id: tenants.id });
  await refreshTenants();
  return changed.length;
}

/** The paid-until day is the furthest day any payment covers. A payment can lift a pause made for lack of one. */
export async function settlePayments(tenantId: number) {
  const [row] = await control
    .select({ until: max(payments.coversUntil) })
    .from(payments)
    .where(eq(payments.tenantId, tenantId));
  const paidUntil = row?.until ?? null;
  const [t] = await control.select().from(tenants).where(eq(tenants.id, tenantId));
  const lift =
    t!.status === "suspended" &&
    t!.suspendReason === AUTO_PAUSE_REASON &&
    !t!.deleteAfter &&
    !!paidUntil &&
    paidUntil >= todayIst();
  const [saved] = await control
    .update(tenants)
    .set({
      paidUntil,
      billingNotice: null,
      updatedAt: new Date(),
      ...(lift ? { status: "active", suspendedAt: null, suspendReason: null } : {}),
    })
    .where(eq(tenants.id, tenantId))
    .returning();
  await refreshTenants();
  return { tenant: saved!, resumed: lift };
}

export async function paymentsOf(tenantId: number) {
  const rows = await control
    .select()
    .from(payments)
    .where(eq(payments.tenantId, tenantId))
    .orderBy(desc(payments.paidOn), desc(payments.id));
  return rows.map((p) => ({ ...p, createdAt: p.createdAt.toISOString() }));
}

export async function recentPayments(limit = 100) {
  const rows = await control
    .select({ payment: payments, tenantName: tenants.name })
    .from(payments)
    .innerJoin(tenants, eq(tenants.id, payments.tenantId))
    .orderBy(desc(payments.paidOn), desc(payments.id))
    .limit(limit);
  return rows.map((r) => ({
    ...r.payment,
    tenantName: r.tenantName,
    createdAt: r.payment.createdAt.toISOString(),
  }));
}

async function systemAudit(row: Row, action: string, details: Record<string, unknown> = {}) {
  await control
    .insert(platformAudit)
    .values({ adminName: "System", action, tenantId: row.id, tenantName: row.name, details });
}

/** The managers of the company in force. */
const managerIds = async () =>
  (
    await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.role, "manager"), isNull(users.deactivatedAt)))
  ).map((u) => u.id);

function reminder(b: Billing, stage: "soon" | "ended") {
  const what = b.onTrial ? "free trial" : "subscription";
  if (stage === "ended")
    return {
      title: `Your ${what} ended on ${longDate(b.dueOn!)}`,
      body: b.autoPause
        ? `Your CRM will be paused on ${longDate(addDays(b.dueOn!, GRACE_DAYS + 1))} unless it is renewed. Contact us to continue.`
        : "Contact us to continue.",
    };
  return {
    title: `Your ${what} ends on ${longDate(b.dueOn!)}`,
    body: "Contact us to renew it, so nobody loses access.",
  };
}

/** Once an hour: remind managers before their time ends, and pause companies that asked for it. */
export async function billingTick(now = new Date()) {
  const today = todayIst(now);
  const byId = await plansById();
  const rows = await control
    .select()
    .from(tenants)
    .where(and(eq(tenants.status, "active"), eq(tenants.isPrimary, false)));
  let paused = 0;
  for (const t of rows) {
    const b = billingOf(t, t.planId ? (byId.get(t.planId) ?? null) : null, today);
    if (!b.dueOn || b.daysLeft === null || (b.state !== "due_soon" && b.state !== "overdue")) continue;
    try {
      if (b.state === "overdue" && t.autoPause && b.daysLeft < -GRACE_DAYS) {
        await control
          .update(tenants)
          .set({ status: "suspended", suspendedAt: now, suspendReason: AUTO_PAUSE_REASON, updatedAt: now })
          .where(and(eq(tenants.id, t.id), eq(tenants.status, "active")));
        await refreshTenants();
        runInTenant(toTenant(t), closeAllSockets);
        await systemAudit(t, "Company paused", { reason: AUTO_PAUSE_REASON, dueOn: b.dueOn });
        paused += 1;
        continue;
      }
      const stage = b.state === "overdue" ? "ended" : "soon";
      const key = `${b.dueOn}:${stage}`;
      if (t.billingNotice === key) continue;
      const message = reminder(b, stage);
      await runInTenant(toTenant(t), async () => {
        await db.transaction(async (tx) => {
          for (const userId of await managerIds()) await notify(tx, { userId, kind: "billing", ...message });
        });
      });
      await control.update(tenants).set({ billingNotice: key }).where(eq(tenants.id, t.id));
      await systemAudit(t, "Billing reminder sent", { title: message.title });
    } catch (err) {
      console.error(`billing for ${t.slug} failed`, err);
    }
  }
  return { paused };
}

/** Totals for the overview: what comes in each month, and who is due. */
export async function billingSummary(today = todayIst()) {
  const byId = await plansById();
  const rows = await control.select().from(tenants).where(ne(tenants.status, "creating"));
  const list = rows.map((t) => ({
    t,
    b: billingOf(t, t.planId ? (byId.get(t.planId) ?? null) : null, today),
  }));
  const paying = list.filter(
    ({ t, b }) => t.status === "active" && ["paid", "due_soon", "overdue"].includes(b.state),
  );
  const monthStart = `${today.slice(0, 7)}-01`;
  const [month] = await control
    .select({ total: dsql<number>`coalesce(sum(${payments.amount}), 0)::int` })
    .from(payments)
    .where(dsql`${payments.paidOn} >= ${monthStart}`);
  const brief = ({ t, b }: (typeof list)[number]) => ({
    id: t.id,
    name: t.name,
    state: b.state,
    dueOn: b.dueOn,
    daysLeft: b.daysLeft,
    price: b.price,
    planName: b.planName,
  });
  return {
    monthlyIncome: paying.reduce((sum, { b }) => sum + monthly(b.price, b.period), 0),
    receivedThisMonth: month!.total,
    trials: list.filter(({ b }) => b.state === "trial" || (b.onTrial && b.state === "due_soon")).length,
    dueSoon: list.filter(({ b }) => b.state === "due_soon").map(brief),
    overdue: list.filter(({ b }) => b.state === "overdue" || b.state === "unpaid").map(brief),
  };
}

export const plansIn = async (ids: number[]) =>
  ids.length ? control.select().from(plans).where(inArray(plans.id, ids)) : [];
