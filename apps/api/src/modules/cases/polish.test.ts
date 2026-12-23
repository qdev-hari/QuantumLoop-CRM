// Recovery fixes, part 5: navigation and polish (items 29 to 40).
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { WIDGETS } from "@crm/shared/dashboard";
import { client } from "../../test/helpers";
import { type Cast, errorOf, makeCast, status } from "../../test/recovery-cast";
import { clock } from "./visits";

let c: Cast;

// Hooks inside a describe stay with these tests when several files run in one process.
describe("recovery fixes, part 5", () => {
  beforeEach(async () => {
    c = await makeCast();
  });
  afterAll(() => {
    clock.now = () => new Date();
  });

  test("item 29: the missed-visits and high-priority cards lead to their lists", async () => {
    expect(WIDGETS.find((w) => w.key === "visits_missed")).toMatchObject({
      to: "/cases",
      search: { tab: "visits", view: "overdue" },
    });
    const { figures } = await c.as("Vani").json("GET", "/api/dashboard/numbers?keys=cases_priority");
    const { case: setup } = await c.as("Boss").json("GET", "/api/customize");
    const top = setup.config.fields
      .find((f: { key: string }) => f.key === "priority")
      .options.find((o: { off?: boolean }) => !o.off).key;
    expect(figures.cases_priority.search).toEqual({ priority: top });
  });

  test("item 35: a password that is too easy to guess is refused", async () => {
    const { temporaryPassword } = await c.as("Boss").json("POST", `/api/users/${c.p.Farah!.id}/password`);
    // A temporary password ends their sessions: sign in with it, as they would.
    const signedIn = await client().post("/api/auth/password-login", {
      login: c.p.Farah!.email,
      password: temporaryPassword,
    });
    const cookie = (signedIn.headers.get("set-cookie") ?? "").split(";")[0]!;
    const change = (next: string) =>
      client({ ...c.p.Farah!, cookie }).put("/api/profiles/me/password", {
        current: temporaryPassword,
        next,
      });
    const easy = "That password is too easy to guess. Mix letters and numbers.";
    for (const next of [
      "12345678",
      "87654321",
      "abcdefgh",
      "aaaaaaaa",
      "password",
      "Password1",
      "qwertyui",
      "abcd1234",
    ])
      expect([next, (await errorOf(change(next))).message]).toEqual([next, easy]);
    expect(await status(change("river7stone"))).toBe(200);
  });

  test("item 36: the visit that has to be finished first comes with the refusal", async () => {
    const first = await c.newVisit(await c.newCase({ assigneeId: c.p.Farah!.id }));
    const second = await c.newVisit(await c.newCase({ assigneeId: c.p.Farah!.id }));
    await c.start(first);
    expect(await errorOf(c.start(second))).toMatchObject({
      message: "Finish your visit for C-000001 first.",
      visitId: first,
    });
  });

  test("item 39: a place off the map is said in plain words", async () => {
    const id = await c.newCase();
    expect(
      await errorOf(c.as("Vani").put(`/api/cases/${id}/pin`, { pin: { lat: 170, lng: 80 } })),
    ).toMatchObject({
      message: "That place is not on the map.",
    });
    expect(
      await errorOf(c.as("Vani").put(`/api/cases/${id}/pin`, { pin: { lat: 16, lng: 200 } })),
    ).toMatchObject({
      message: "That place is not on the map.",
    });
  });
});
