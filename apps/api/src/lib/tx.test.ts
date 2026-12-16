import { beforeEach, expect, test } from "bun:test";
import { db } from "../db/client";
import { lenders } from "../db/schema";
import { resetDb } from "../test/helpers";
import { afterCommit, transaction } from "./tx";

beforeEach(resetDb);
const names = async () => (await db.select().from(lenders)).map((l) => l.name).sort();
const add = (name: string, said: string[], fail = false) =>
  transaction(async (tx) => {
    await tx.insert(lenders).values({ name });
    afterCommit(() => said.push(name));
    if (fail) throw new Error(`no ${name}`);
  });

test("an inner transaction is undone with the outer one", async () => {
  const said: string[] = [];
  await transaction(async () => {
    await add("inner", said);
    throw new Error("stop");
  }).catch(() => {});
  expect(await names()).toEqual([]);
  expect(said).toEqual([]);
});

test("an inner failure the caller handles undoes only itself, and is not announced", async () => {
  const said: string[] = [];
  await transaction(async (tx) => {
    await tx.insert(lenders).values({ name: "outer" });
    await add("good", said);
    await add("bad", said, true).catch(() => {});
    expect(said).toEqual([]); // nothing before it is saved
  });
  expect(await names()).toEqual(["good", "outer"]);
  expect(said).toEqual(["good"]);
});
