import { expect, test } from "vitest";
import { shortDay, visitStatusOf } from "./bits";

test("a planned visit whose day has gone reads Missed, as on the Visits tab", () => {
  expect(visitStatusOf("scheduled", "2026-12-20", "2026-12-22")).toEqual(["Missed", "danger"]);
  expect(visitStatusOf("scheduled", "2026-12-22", "2026-12-22")).toEqual(["Planned", "blue"]);
  expect(visitStatusOf("completed", "2026-12-20", "2026-12-22")).toEqual(["Completed", "success"]);
  expect(visitStatusOf("scheduled")).toEqual(["Planned", "blue"]);
});

test("a day in another year keeps its year", () => {
  const year = new Date().getFullYear();
  expect(shortDay(`${year}-01-05`)).not.toContain(String(year));
  expect(shortDay(`${year + 1}-12-29`)).toContain(String(year + 1));
  expect(shortDay(`${year - 1}-12-29`)).toContain(String(year - 1));
});
