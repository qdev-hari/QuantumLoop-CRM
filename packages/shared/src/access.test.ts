import { expect, test } from "bun:test";
import { presetFor, ROLE_TEMPLATES, worksCases } from "./access";

const template = (name: string) => ({
  ...ROLE_TEMPLATES.find((t) => t.name === name)!,
  level: "telecaller" as const,
});

test("who can be given cases: their own work, or managing cases, never only looking on (D2)", () => {
  for (const name of ["Field Executive", "Supervisor", "Branch Manager", "Regional Manager"])
    expect([name, worksCases([template(name)])]).toEqual([name, true]);
  for (const name of ["Read-only Auditor", "Accounts", "HR"])
    expect([name, worksCases([template(name)])]).toEqual([name, false]);
  // Judged role by role: an executive who also audits still works cases.
  expect(worksCases([template("Read-only Auditor"), template("Field Executive")])).toBe(true);
  // The Manager level does everything; a company without the module gives nobody cases.
  expect(worksCases([presetFor("manager")])).toBe(true);
  expect(worksCases([presetFor("manager")], ["dashboard"])).toBe(false);
  expect(worksCases([presetFor("telecaller")])).toBe(false);
});
