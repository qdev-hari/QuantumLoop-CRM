import { afterAll, beforeEach, expect, test } from "bun:test";
import { STANDARD, THEMES } from "@crm/shared/appearance";
import { eq } from "drizzle-orm";
import { currentTenant } from "../../tenancy/context";
import { control, refreshTenants } from "../../tenancy/registry";
import { tenants } from "../../tenancy/schema";
import { client, makeUser, resetDb } from "../../test/helpers";

const clear = async () => {
  await control.update(tenants).set({ theme: null }).where(eq(tenants.id, currentTenant().id));
  await refreshTenants();
};
beforeEach(async () => {
  await resetDb();
  await clear();
});
afterAll(clear);

test("a manager's look is the company's, and others may choose their own", async () => {
  const boss = client(await makeUser("manager", "Boss"));
  const asha = client(await makeUser("telecaller", "Asha"));
  const me = (who?: typeof boss) => (who ?? client()).json("GET", "/api/auth/me");
  const [ocean, forest] = ["ocean", "forest"].map((id) => THEMES.find((t) => t.id === id)!.look);
  await boss.json("PUT", "/api/profiles/me/appearance", ocean);
  await boss.json("PUT", "/api/customize/mode", { mode: "dark" });
  for (const who of [boss, asha, undefined]) // the sign-in page as well
    expect((await me(who)).company).toMatchObject({ look: ocean, mode: "dark" });
  expect((await me(boss)).user.appearance).toBeNull();

  // Their own, even the standard one, changes nothing for the company.
  await asha.json("PUT", "/api/profiles/me/appearance", STANDARD);
  await boss.json("PUT", "/api/profiles/me/appearance", forest);
  expect((await me(asha)).user.appearance).toEqual(STANDARD);
  expect((await me(asha)).company).toMatchObject({ look: forest, mode: "dark" });
  await asha.json("DELETE", "/api/profiles/me/appearance");
  expect((await me(asha)).user.appearance).toBeNull();
  await boss.json("DELETE", "/api/profiles/me/appearance");
  expect((await me()).company).toMatchObject({ look: null, mode: "dark" });
});

test("only managers change the company's theme, logo and name", async () => {
  const asha = client(await makeUser("telecaller", "Asha"));
  const refused = [
    await asha.put("/api/customize/mode", { mode: "dark" }),
    await asha.put("/api/customize/company", { name: "Mine", modules: ["leads"] }),
    await asha.post("/api/customize/logo", new FormData() as never),
    await asha.post("/api/customize/icon", new FormData() as never),
  ];
  expect(refused.map((r) => r.status)).toEqual([403, 403, 403, 403]);
});

test("each person keeps their own look, made only of the choices offered", async () => {
  const asha = client(await makeUser("field_sales", "Asha"));
  const bala = client(await makeUser("telecaller", "Bala"));
  const look = async (who: typeof asha) => (await who.json("GET", "/api/auth/me")).user.appearance;
  const ocean = THEMES.find((t) => t.id === "ocean")!.look;
  expect(await look(asha)).toBeNull();
  await asha.json("PUT", "/api/profiles/me/appearance", ocean);
  expect(await look(asha)).toEqual(ocean);
  expect(await look(bala)).toBeNull();

  await bala.json("PUT", "/api/profiles/me/appearance", { ...ocean, surface: "#ff0000", font: "Comic Sans" });
  expect(await look(bala)).toEqual({ ...ocean, surface: "standard", font: "standard" });
  expect((await client().put("/api/profiles/me/appearance", ocean)).status).toBe(401);
});
