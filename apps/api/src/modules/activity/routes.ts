// Activity log, manager only (SPEC 7). v2: paged instead of capped at 300.
import { isIsoDate } from "@crm/shared/time";
import { and, asc, desc, eq, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { managerOnly } from "../../auth/middleware";
import { db } from "../../db/client";
import { activityLogs, users } from "../../db/schema";
import { router } from "../../lib/context";
import { countInt, istDate } from "../../lib/sqlx";
import { v } from "../../lib/validate";

export const activityRoutes = router()
  .use(managerOnly)
  .get(
    "/",
    v(
      "query",
      z.object({
        user: z.string().optional(),
        action: z.string().optional(),
        date: z.string().optional(),
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(200).default(50),
      }),
    ),
    async (c) => {
      const q = c.req.valid("query");
      const where: SQL[] = [];
      if (q.user && /^\d+$/.test(q.user)) where.push(eq(activityLogs.userId, Number(q.user)));
      if (q.action) where.push(eq(activityLogs.action, q.action));
      if (q.date && isIsoDate(q.date)) where.push(sql`${istDate(activityLogs.createdAt)} = ${q.date}`);
      const cond = where.length ? and(...where) : undefined;
      const [items, total] = await Promise.all([
        db
          .select()
          .from(activityLogs)
          .where(cond)
          .orderBy(desc(activityLogs.createdAt), desc(activityLogs.id))
          .limit(q.pageSize)
          .offset((q.page - 1) * q.pageSize),
        db.select({ n: countInt() }).from(activityLogs).where(cond),
      ]);
      return c.json({ items, total: total[0]!.n, page: q.page, pageSize: q.pageSize });
    },
  )
  .get("/filters", async (c) => {
    const [people, actions] = await Promise.all([
      db.select({ id: users.id, name: users.name }).from(users).orderBy(asc(users.name)),
      db.selectDistinct({ action: activityLogs.action }).from(activityLogs).orderBy(asc(activityLogs.action)),
    ]);
    return c.json({ users: people, actions: actions.map((a) => a.action) });
  });
