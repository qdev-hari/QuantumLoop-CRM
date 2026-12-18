import { grantsOf, ROLE_TEMPLATES } from "@crm/shared/access";
import { cleanLayout, defaultLayout, findWidget, WIDGETS, widgetsFor } from "@crm/shared/dashboard";
import { PANELS } from "./dashboard-page";
import { snap } from "./resize";

const viewer = (name: string) => {
  const t = ROLE_TEMPLATES.find((r) => r.name === name)!;
  return {
    role: "telecaller" as const,
    modules: t.modules,
    grants: grantsOf([{ ...t, level: "telecaller" }]),
  };
};

describe("dashboard catalogue", () => {
  test("every panel can be drawn, and nothing else is", () => {
    expect(Object.keys(PANELS).sort()).toEqual(
      WIDGETS.filter((w) => w.kind === "panel")
        .map((w) => w.key)
        .sort(),
    );
    expect(new Set(WIDGETS.map((w) => w.key)).size).toBe(WIDGETS.length);
  });

  test("each role gets its own standard dashboard, made only of what it may open", () => {
    const keys = (name: string) => defaultLayout(viewer(name)).map((i) => i.key);
    expect(keys("Branch Manager")).toContain("payments_to_verify");
    expect(keys("Supervisor")).toContain("cases_unassigned");
    expect(keys("Supervisor")).not.toContain("payments_to_verify");
    expect(keys("Field Executive")).toContain("my_attendance");
    expect(keys("Field Executive")).not.toContain("case_team");
    expect(keys("Read-only Auditor")).not.toContain("cases_unassigned");
    for (const t of ROLE_TEMPLATES) {
      const offered = new Set(widgetsFor(viewer(t.name)).map((w) => w.key));
      expect(keys(t.name).filter((k) => !offered.has(k))).toEqual([]);
    }
  });

  test("a saved layout is cut to what the person may see, with sizes that exist", () => {
    const items = [
      { key: "visits_today", w: 5, h: 2 },
      { key: "visits_today", w: 3, h: 1 },
      { key: "case_team", w: 8, h: 3 },
      { key: "gone", w: 3, h: 1 },
      { key: "my_tasks", w: 4.5, h: 99 },
      { key: "case_visits_list", w: 12, h: 1 },
    ];
    expect(cleanLayout(items, viewer("Field Executive"))).toEqual([
      { key: "visits_today", w: 5, h: 2 },
      { key: "my_tasks", w: 6, h: 3 },
      { key: "case_visits_list", w: 12, h: 3 },
    ]);
    expect(findWidget("gone")).toBeUndefined();
  });
});

describe("resizing a card", () => {
  const pitch = { x: 100, y: 120, gap: 16 };
  const panel = { minW: 3, minH: 2, maxH: 8 };
  const size = (edge: Parameters<typeof snap>[0], x: number, y: number, column = 0) =>
    snap(edge, { w: 6, h: 3 }, { x, y }, pitch, column, panel);

  test("jumps to the nearest column or row, never between", () => {
    expect(size("right", 49, 500)).toEqual({ w: 6, h: 3 });
    expect(size("right", 51, 0)).toEqual({ w: 7, h: 3 });
    expect(size("bottom", 500, -70)).toEqual({ w: 6, h: 2 });
    expect(size("corner", -210, 130)).toEqual({ w: 4, h: 4 });
    expect(size("left", -220, 0, 6)).toEqual({ w: 8, h: 3 });
  });

  test("stays inside the grid and a readable size", () => {
    expect(size("right", 5000, 0)).toEqual({ w: 12, h: 3 });
    expect(size("right", 5000, 0, 4)).toEqual({ w: 8, h: 3 });
    expect(size("left", -5000, 0, 6)).toEqual({ w: 12, h: 3 });
    expect(size("corner", -5000, -5000)).toEqual({ w: 3, h: 2 });
    expect(size("bottom", 0, 5000)).toEqual({ w: 6, h: 8 });
  });
});
