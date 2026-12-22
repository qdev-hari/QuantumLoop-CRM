import { grantsOf } from "@crm/shared/access";
import { isActive, NAV, navFor } from "@/components/layout/nav";
import { cn, formatDay, plural, tagTone, toneOf } from "./utils";

describe("navigation", () => {
  const item = (to: string) => NAV.flatMap((s) => s.items).find((i) => i.to === to)!;

  test("lenders are under Recovery, for managers, and only one item is lit", () => {
    const recovery = navFor("manager").find((s) => s.key === "recovery")!.items;
    expect(recovery.map((i) => i.to)).toEqual(["/cases", "/cases/daily", "/cases/lenders"]);
    const lit = (path: string) => recovery.filter((i) => isActive(i, path)).map((i) => i.to);
    expect(lit("/cases/lenders")).toEqual(["/cases/lenders"]);
    expect(lit("/cases/daily")).toEqual(["/cases/daily"]);
    expect(lit("/cases/12")).toEqual(["/cases"]);
    const named = navFor("manager", { cases: { Many: "Accounts" } }).find((s) => s.key === "recovery")!;
    expect(named.items.map((i) => i.label)).toEqual(["Accounts", "Daily report", "Lenders"]);
  });

  test("roles see the Flask sections", () => {
    expect(navFor("manager").map((s) => s.key)).toEqual([
      "workspace",
      "sales",
      "recovery",
      "billing",
      "admin",
    ]);
    expect(navFor("telecaller").map((s) => s.key)).toEqual(["workspace", "sales", "admin"]);
    // Everyone gets My profile; only managers get the rest of Administration.
    expect(
      navFor("telecaller")
        .at(-1)
        ?.items.map((i) => i.to),
    ).toEqual(["/profile", "/appearance"]);
    expect(
      navFor("manager")
        .at(-1)
        ?.items.map((i) => i.to),
    ).toEqual([
      "/profile",
      "/appearance",
      "/users",
      "/branches",
      "/roles",
      "/customize",
      "/email-notifications",
      "/help",
      "/activity-logs",
    ]);
    const fieldSales = navFor("field_sales").flatMap((s) => s.items.map((i) => i.to));
    expect(fieldSales).toContain("/field-visits");
    expect(navFor("telecaller").flatMap((s) => s.items.map((i) => i.to))).not.toContain("/field-visits");
  });

  test("a branch manager gets the pages for their people, not the company's settings", () => {
    const role = {
      level: "telecaller" as const,
      modules: ["attendance"],
      reach: "branch",
      permissions: ["people.manage"],
    };
    const menu = (r: typeof role) =>
      navFor({ role: "telecaller", modules: ["attendance"], grants: grantsOf([r]) }).flatMap((s) =>
        s.items.map((i) => i.to),
      );
    expect(menu(role)).toEqual([
      "/attendance",
      "/attendance/team",
      "/reports",
      "/profile",
      "/appearance",
      "/users",
    ]);
    expect(menu({ ...role, reach: "own" })).toEqual(["/attendance", "/profile", "/appearance"]);
  });

  test("active item matching", () => {
    expect(isActive(item("/"), "/")).toBe(true);
    expect(isActive(item("/"), "/leads")).toBe(false);
    expect(isActive(item("/leads"), "/leads/42")).toBe(true);
    expect(isActive(item("/leads"), "/leads/kanban")).toBe(false);
    expect(isActive(item("/leads/kanban"), "/leads/kanban")).toBe(true);
    expect(isActive(item("/tasks"), "/my-tasks")).toBe(true);
    expect(isActive(item("/contacts"), "/contacts/companies/3")).toBe(true);
  });
});

describe("utils", () => {
  test("cn merges Tailwind classes", () => {
    expect(cn("px-2", false && "hidden", "px-4")).toBe("px-4");
  });
  test("formatting", () => {
    expect(plural(1, "lead")).toBe("1 lead");
    expect(plural(3, "lead")).toBe("3 leads");
    expect(formatDay("2026-11-26")).toContain("26");
    expect(toneOf(7)).toBe(2);
    expect(tagTone("ab")).toBe((97 + 98) % 6);
  });
});
