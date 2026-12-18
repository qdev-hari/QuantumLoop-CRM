import { expect, test } from "vitest";
import { listDate } from "./money";

test("a list shows an invoice's date without its time", () => {
  expect(listDate("19/10/2026 11:00 AM")).toBe("19 Oct 2026");
  expect(listDate("03/11/2026 9:05 PM")).toBe("3 Nov 2026");
  expect(listDate("1-2-2027")).toBe("1 Feb 2027");
});

test("a date typed some other way is shown as it is", () => {
  expect(listDate("19 October 2026")).toBe("19 October 2026");
  expect(listDate("40/13/2026")).toBe("40/13/2026");
  expect(listDate("")).toBe("");
  expect(listDate(null)).toBe("");
});
