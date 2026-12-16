// Branches. Managers add and change them; everyone can read the names.
import { asc, count, eq } from "drizzle-orm";
import { z } from "zod";
import { managerOnly } from "../../auth/middleware";
import { db } from "../../db/client";
import { branches, users } from "../../db/schema";
import { changesIn, logActivity } from "../../lib/audit";
import { router } from "../../lib/context";
import { conflict, found } from "../../lib/errors";
import { transaction } from "../../lib/tx";
import { idParam, required, str, v } from "../../lib/validate";

const body = z.object({
  name: required("Branch name", 80),
  region: str(80),
  address: str(500),
});

/** Run a save, turning a repeated name into a clear message. */
async function named<T>(name: string, save: () => Promise<T>): Promise<T> {
  try {
    return await save();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    if (e.code === "23505" || e.cause?.code === "23505")
      throw conflict(`A branch called "${name}" already exists.`);
    throw err;
  }
}

export const branchesRoutes = router()
  .get("/", async (c) => {
    const [rows, counts] = await Promise.all([
      db.select().from(branches).orderBy(asc(branches.region), asc(branches.name)),
      db.select({ branchId: users.branchId, n: count() }).from(users).groupBy(users.branchId),
    ]);
    return c.json({
      branches: rows.map((b) => ({
        id: b.id,
        name: b.name,
        region: b.region,
        address: b.address,
        closed: b.closedAt !== null,
        people: counts.find((x) => x.branchId === b.id)?.n ?? 0,
      })),
    });
  })
  .post("/", managerOnly, v("json", body), async (c) => {
    const input = c.req.valid("json");
    const row = await named(input.name, () =>
      transaction(async (tx) => {
        const [made] = await tx.insert(branches).values(input).returning();
        await logActivity(tx, c.get("user"), "Branch Created", "branch", made!.id, made!.name, made!.region);
        return made!;
      }),
    );
    return c.json({ id: row.id, message: `${row.name} added.` });
  })
  .patch(
    "/:id",
    managerOnly,
    v("param", idParam),
    v("json", body.extend({ closed: z.boolean() })),
    async (c) => {
      const { id } = c.req.valid("param");
      const { closed, ...input } = c.req.valid("json");
      await named(input.name, () =>
        transaction(async (tx) => {
          const old = found(
            (await tx.select().from(branches).where(eq(branches.id, id)).for("update"))[0],
            "Branch not found.",
          );
          const changes = changesIn({ ...old, closed: old.closedAt !== null }, { ...input, closed });
          if (!changes) return;
          if (closed && !old.closedAt) {
            const [inside] = await tx.select({ n: count() }).from(users).where(eq(users.branchId, id));
            if (inside!.n)
              throw conflict(
                `${inside!.n} ${inside!.n === 1 ? "person is" : "people are"} still in ${old.name}. Move them first.`,
              );
          }
          await tx
            .update(branches)
            .set({ ...input, closedAt: closed ? (old.closedAt ?? new Date()) : null })
            .where(eq(branches.id, id));
          const action =
            closed === (old.closedAt !== null)
              ? "Branch Updated"
              : closed
                ? "Branch Closed"
                : "Branch Reopened";
          await logActivity(tx, c.get("user"), action, "branch", id, input.name, "", changes);
        }),
      );
      return c.json({ ok: true, message: `${input.name} saved.` });
    },
  );
