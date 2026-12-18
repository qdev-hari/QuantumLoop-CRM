// Help requests: a manager asks, the people who run the platform answer. They live in the control database,
// so support sees them without opening the company; the company sees only its own.
import { and, asc, count, desc, sql as dsql, eq, inArray } from "drizzle-orm";
import { db } from "../db/client";
import { users } from "../db/schema";
import { badRequest, conflict, found } from "../lib/errors";
import { notify } from "../modules/notifications/service";
import { currentTenant, runInTenant } from "../tenancy/context";
import { control, toTenant } from "../tenancy/registry";
import { helpMessages, helpRequests, tenants } from "../tenancy/schema";

export type HelpStatus = "open" | "answered" | "closed";
const clean = (s: string, max: number) => s.trim().slice(0, max);

const asView = (r: typeof helpRequests.$inferSelect) => ({
  ...r,
  status: r.status as HelpStatus,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

async function messagesOf(requestId: number) {
  const rows = await control
    .select()
    .from(helpMessages)
    .where(eq(helpMessages.requestId, requestId))
    .orderBy(asc(helpMessages.id));
  return rows.map((m) => ({ ...m, createdAt: m.createdAt.toISOString() }));
}

// ---------- inside a company ----------

export async function myRequests() {
  const rows = await control
    .select()
    .from(helpRequests)
    .where(eq(helpRequests.tenantId, currentTenant().id))
    .orderBy(desc(helpRequests.updatedAt))
    .limit(200);
  return rows.map(asView);
}

async function oursOrThrow(id: number) {
  const [row] = await control
    .select()
    .from(helpRequests)
    .where(and(eq(helpRequests.id, id), eq(helpRequests.tenantId, currentTenant().id)));
  return found(row, "That help request was not found.");
}

export async function myRequest(id: number) {
  const row = await oursOrThrow(id);
  return { request: asView(row), messages: await messagesOf(id) };
}

export async function ask(me: { id: number; name: string }, subject: string, body: string) {
  const s = clean(subject, 150);
  const b = clean(body, 5000);
  if (!s) throw badRequest("Write what it is about.", { subject: "Write what it is about." });
  if (!b) throw badRequest("Describe the problem.", { body: "Describe the problem." });
  const [open] = await control
    .select({ n: count() })
    .from(helpRequests)
    .where(and(eq(helpRequests.tenantId, currentTenant().id), eq(helpRequests.status, "open")));
  if (open!.n >= 20) throw conflict("You have 20 open requests. Wait for answers before asking more.");
  return control.transaction(async (tx) => {
    const [row] = await tx
      .insert(helpRequests)
      .values({ tenantId: currentTenant().id, userId: me.id, userName: me.name, subject: s })
      .returning();
    await tx
      .insert(helpMessages)
      .values({ requestId: row!.id, fromSupport: false, authorName: me.name, body: b });
    return asView(row!);
  });
}

export async function answerFromCompany(me: { name: string }, id: number, body: string) {
  const row = await oursOrThrow(id);
  const b = clean(body, 5000);
  if (!b) throw badRequest("Write a reply.", { body: "Write a reply." });
  await control.transaction(async (tx) => {
    await tx.insert(helpMessages).values({ requestId: id, fromSupport: false, authorName: me.name, body: b });
    await tx
      .update(helpRequests)
      .set({ status: "open", updatedAt: new Date() })
      .where(eq(helpRequests.id, row.id));
  });
}

export async function closeFromCompany(id: number) {
  await oursOrThrow(id);
  await control
    .update(helpRequests)
    .set({ status: "closed", updatedAt: new Date() })
    .where(eq(helpRequests.id, id));
}

// ---------- for support ----------

export async function allRequests(filter: { status?: HelpStatus; tenantId?: number }) {
  const where = and(
    filter.status ? eq(helpRequests.status, filter.status) : undefined,
    filter.tenantId ? eq(helpRequests.tenantId, filter.tenantId) : undefined,
  );
  const rows = await control
    .select({ request: helpRequests, tenantName: tenants.name })
    .from(helpRequests)
    .innerJoin(tenants, eq(tenants.id, helpRequests.tenantId))
    .where(where)
    .orderBy(desc(helpRequests.updatedAt))
    .limit(300);
  return rows.map((r) => ({ ...asView(r.request), tenantName: r.tenantName }));
}

export async function openCount() {
  const [row] = await control
    .select({ n: count() })
    .from(helpRequests)
    .where(eq(helpRequests.status, "open"));
  return row!.n;
}

async function requestOrThrow(id: number) {
  const [row] = await control.select().from(helpRequests).where(eq(helpRequests.id, id));
  return found(row, "That help request was not found.");
}

export async function requestForSupport(id: number) {
  const row = await requestOrThrow(id);
  const [t] = await control.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, row.tenantId));
  return { request: { ...asView(row), tenantName: t?.name ?? "" }, messages: await messagesOf(id) };
}

/** Support writes back, and the person who asked hears about it inside their CRM. */
export async function answerFromSupport(admin: { name: string }, id: number, body: string) {
  const row = await requestOrThrow(id);
  const b = clean(body, 5000);
  if (!b) throw badRequest("Write a reply.", { body: "Write a reply." });
  await control.transaction(async (tx) => {
    await tx
      .insert(helpMessages)
      .values({ requestId: id, fromSupport: true, authorName: admin.name, body: b });
    await tx
      .update(helpRequests)
      .set({ status: "answered", updatedAt: new Date() })
      .where(eq(helpRequests.id, id));
  });
  await tellAsker(row, `Support answered: ${row.subject}`);
  return row;
}

export async function setStatus(id: number, status: "open" | "closed") {
  const row = await requestOrThrow(id);
  await control.update(helpRequests).set({ status, updatedAt: new Date() }).where(eq(helpRequests.id, id));
  if (status === "closed" && row.status !== "closed") await tellAsker(row, `Support closed: ${row.subject}`);
  return row;
}

async function tellAsker(row: typeof helpRequests.$inferSelect, title: string) {
  const [t] = await control.select().from(tenants).where(eq(tenants.id, row.tenantId));
  if (t?.status !== "active") return;
  try {
    await runInTenant(toTenant(t), async () => {
      const [user] = await db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.id, row.userId), dsql`${users.deactivatedAt} IS NULL`));
      if (user)
        await db.transaction((tx) =>
          notify(tx, {
            userId: user.id,
            kind: "help_reply",
            title: title.slice(0, 200),
            body: "Open Help to read it.",
          }),
        );
    });
  } catch (err) {
    console.error("telling about a help reply failed", err);
  }
}

export const tenantsWithOpen = async (ids: number[]) =>
  ids.length
    ? control
        .select({ tenantId: helpRequests.tenantId, n: count() })
        .from(helpRequests)
        .where(and(inArray(helpRequests.tenantId, ids), eq(helpRequests.status, "open")))
        .groupBy(helpRequests.tenantId)
    : [];
