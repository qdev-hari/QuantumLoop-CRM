import { describe, expect, test } from "bun:test";
import { client, setupTest } from "../test/helpers";

const MB = 1024 * 1024;

describe("small bodies", () => {
  test("a 3 MB JSON body to the sign-in route is refused as too large", async () => {
    await setupTest();
    const res = await client().post("/api/auth/password-login", {
      login: "someone",
      password: "x",
      padding: "a".repeat(3 * MB),
    });
    expect(res.status).toBe(413);
    const body = await res.json();
    expect(body.error.code).toBe("too_large");
    expect(body.error.message).toBe("That is too much to send at once.");
  });

  test("a normal sign-in body still reaches the route", async () => {
    await setupTest();
    const res = await client().post("/api/auth/password-login", { login: "nobody", password: "wrong" });
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toBe("That ID or password is not right.");
  });

  test("a 3 MB multipart upload is not held to the JSON limit", async () => {
    const t = await setupTest();
    const mgr = await t.user("manager");
    const form = new FormData();
    form.set("file", new File(["a".repeat(3 * MB)], "notes.txt", { type: "text/plain" }));
    const res = await t.as(mgr).post("/api/files/lead", form);
    expect(res.status).toBe(200);
    expect((await res.json()).file.name).toBe("notes.txt");
  });
});
