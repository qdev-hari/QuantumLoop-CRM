import { beforeEach, expect, test } from "bun:test";
import { STANDARD, THEMES } from "@crm/shared/appearance";
import { client, makeUser, resetDb } from "../../test/helpers";

beforeEach(resetDb);

test("each person keeps their own look, made only of the choices offered", async () => {
  const asha = client(await makeUser("manager", "Asha"));
  const bala = client(await makeUser("telecaller", "Bala"));
  const look = async (who: typeof asha) => (await who.json("GET", "/api/auth/me")).user.appearance;
  const ocean = THEMES.find((t) => t.id === "ocean")!.look;
  expect(await look(asha)).toBeNull();
  await asha.json("PUT", "/api/profiles/me/appearance", ocean);
  expect(await look(asha)).toEqual(ocean);
  expect(await look(bala)).toBeNull();

  await bala.json("PUT", "/api/profiles/me/appearance", { ...ocean, surface: "#ff0000", font: "Comic Sans" });
  expect(await look(bala)).toEqual({ ...ocean, surface: "standard", font: "standard" });
  await asha.json("PUT", "/api/profiles/me/appearance", STANDARD);
  expect(await look(asha)).toBeNull();
  expect((await client().put("/api/profiles/me/appearance", ocean)).status).toBe(401);
});
