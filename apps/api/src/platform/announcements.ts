// Messages from the people who run the platform, shown at the top of the app: to every company or to some.
import { and, desc, sql as dsql, eq, gt, isNull, lte, or } from "drizzle-orm";
import { badRequest, found } from "../lib/errors";
import { broadcast } from "../lib/realtime";
import { runInTenant } from "../tenancy/context";
import { allTenants, control } from "../tenancy/registry";
import { announcements } from "../tenancy/schema";

export type AnnouncementInput = {
  title: string;
  body: string;
  tone: "info" | "warning";
  startsAt: string | null;
  endsAt: string | null;
  tenantIds: number[] | null;
};

const asView = (a: typeof announcements.$inferSelect) => ({
  ...a,
  tone: a.tone as "info" | "warning",
  startsAt: a.startsAt.toISOString(),
  endsAt: a.endsAt?.toISOString() ?? null,
  createdAt: a.createdAt.toISOString(),
});

function values(input: AnnouncementInput) {
  const title = input.title.trim().slice(0, 150);
  if (!title) throw badRequest("Write a title.", { title: "Write a title." });
  const startsAt = input.startsAt ? new Date(input.startsAt) : new Date();
  const endsAt = input.endsAt ? new Date(input.endsAt) : null;
  if (Number.isNaN(startsAt.getTime()) || (endsAt && Number.isNaN(endsAt.getTime())))
    throw badRequest("Choose the times again.");
  if (endsAt && endsAt <= startsAt)
    throw badRequest("It must end after it starts.", { endsAt: "It must end after it starts." });
  const ids = input.tenantIds && [...new Set(input.tenantIds)];
  if (ids && !ids.length)
    throw badRequest("Choose at least one company.", { tenantIds: "Choose at least one company." });
  return {
    title,
    body: input.body.trim().slice(0, 2000),
    tone: input.tone,
    startsAt,
    endsAt,
    tenantIds: ids,
  };
}

/** Screens that show them read again at once, in every company. */
async function tellEveryone() {
  for (const t of await allTenants())
    if (t.status === "active")
      runInTenant(t, () => broadcast({ type: "invalidate", keys: ["announcements"] }));
}

export async function listAnnouncements() {
  const rows = await control.select().from(announcements).orderBy(desc(announcements.startsAt)).limit(200);
  return rows.map(asView);
}

export async function createAnnouncement(input: AnnouncementInput, by: string) {
  const [row] = await control
    .insert(announcements)
    .values({ ...values(input), createdBy: by })
    .returning();
  await tellEveryone();
  return asView(row!);
}

export async function updateAnnouncement(id: number, input: AnnouncementInput) {
  const [row] = await control
    .update(announcements)
    .set(values(input))
    .where(eq(announcements.id, id))
    .returning();
  await tellEveryone();
  return asView(found(row, "That announcement was not found."));
}

/** Taken down now; kept in the list. */
export async function endAnnouncement(id: number) {
  const [row] = await control
    .update(announcements)
    .set({ endsAt: new Date() })
    .where(eq(announcements.id, id))
    .returning();
  await tellEveryone();
  return asView(found(row, "That announcement was not found."));
}

/** What one company sees now. */
export async function currentFor(tenantId: number, now = new Date()) {
  const rows = await control
    .select()
    .from(announcements)
    .where(
      and(
        lte(announcements.startsAt, now),
        or(isNull(announcements.endsAt), gt(announcements.endsAt, now)),
        or(isNull(announcements.tenantIds), dsql`${tenantId} = ANY(${announcements.tenantIds})`),
      ),
    )
    .orderBy(desc(announcements.startsAt))
    .limit(5);
  return rows.map((a) => ({ id: a.id, title: a.title, body: a.body, tone: a.tone as "info" | "warning" }));
}
