import { expect, test } from "bun:test";
import { currentTenant, runInTenant, type Tenant } from "../tenancy/context";
import { AT_ONCE, hashPassword, mostAtOnce, passwordWork, verifyPassword } from "./passwords";

test("passwords are hashed and checked a couple at a time, however many ask together", async () => {
  const hash = await hashPassword("the right one");
  mostAtOnce();
  const answers = await Promise.all(
    Array.from({ length: 12 }, (_, i) => verifyPassword(i % 3 ? "a wrong one" : "the right one", hash)),
  );
  expect(answers).toEqual(Array.from({ length: 12 }, (_, i) => i % 3 === 0));
  expect(mostAtOnce()).toBe(AT_ONCE);
  // A stored value that is no hash at all is a wrong password, not an error.
  expect(await verifyPassword("anything", "not a hash")).toBe(false);
}, 30_000);

test("a turn is given up when the work fails, and whoever waited is still in their own company", async () => {
  await Promise.allSettled(
    Array.from({ length: 5 }, () =>
      passwordWork(async () => {
        throw new Error("failed in its turn");
      }),
    ),
  );
  const company = (id: number) => ({ id, slug: `c${id}` }) as Tenant;
  const seen = await Promise.all(
    [1, 2, 3, 4, 5, 6].map((id) =>
      runInTenant(company(id), () =>
        passwordWork(async (work) => {
          await work.hash("x");
          return currentTenant().id;
        }),
      ),
    ),
  );
  expect(seen).toEqual([1, 2, 3, 4, 5, 6]);
}, 30_000);
