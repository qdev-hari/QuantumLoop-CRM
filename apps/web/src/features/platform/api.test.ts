import { expect, test, vi } from "vitest";
import { isAdminSite } from "./api";

test("only the address the server answers as the super admin site shows the super admin app", async () => {
  const never = vi.fn(async () => 200);
  // A company's address is not asked about at all.
  expect(await isAdminSite("acme.crm.example.com", never)).toBe(false);
  expect(await isAdminSite("crm.example.com", never)).toBe(false);
  expect(never).not.toHaveBeenCalled();
  expect(await isAdminSite("admin.crm.example.com", async () => 200)).toBe(true);
  // A company whose own domain starts with "admin." gets its CRM, not the super admin sign-in.
  expect(await isAdminSite("admin.acme.com", async () => 404)).toBe(false);
  // Without a connection there is only the name to go by.
  expect(
    await isAdminSite("admin.crm.example.com", async () => {
      throw new Error("offline");
    }),
  ).toBe(true);
});
