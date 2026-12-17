import { afterAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { env } from "../env";
import { control } from "../tenancy/registry";
import { platformAdmins, platformLoginAttempts } from "../tenancy/schema";
import { finishSetup, inviteAdmin, signIn, startSetup } from "./admins";
import { codeAt, stepAt } from "./totp";

const EMAIL = "fixed-code@example.test";
const PASSWORD = "a long enough password";

afterAll(async () => {
  env.DEV_ADMIN_CODE = "";
  await control.delete(platformAdmins).where(eq(platformAdmins.email, EMAIL));
  await control.delete(platformLoginAttempts).where(eq(platformLoginAttempts.email, EMAIL));
});

test("a fixed code works only where development sets one, and never without the password", async () => {
  const token = (await inviteAdmin(EMAIL, "Fixed")).link.split("#setup=")[1]!;
  const { secret } = await startSetup(token);
  const real = codeAt(secret, stepAt(new Date()));
  await finishSetup(token, secret, PASSWORD, real);
  const fixed = real === "123456" ? "654321" : "123456";
  const attempt = (password: string) =>
    signIn(EMAIL, password, fixed, "test").then(
      () => true,
      () => false,
    );
  expect(await attempt(PASSWORD)).toBe(false);
  env.DEV_ADMIN_CODE = fixed;
  expect(await attempt("wrong password")).toBe(false);
  expect(await attempt(PASSWORD)).toBe(true);
  expect(await attempt(PASSWORD)).toBe(true); // again and again, unlike a real one
});

test("the server refuses to start with it in production", async () => {
  const start = (vars: Record<string, string>) =>
    Bun.spawn(
      [process.execPath, "-e", `await import("${import.meta.dir.replaceAll("\\", "/")}/../env.ts")`],
      {
        env: { ...process.env, DEV_ADMIN_CODE: "123456", ...vars },
        stderr: "ignore",
      },
    ).exited;
  expect(await start({ NODE_ENV: "production", DEV_LOGIN: "0" })).toBe(1);
  expect(await start({ NODE_ENV: "development", DEV_LOGIN: "0" })).toBe(1);
  expect(await start({ NODE_ENV: "development", DEV_LOGIN: "1" })).toBe(0);
});
