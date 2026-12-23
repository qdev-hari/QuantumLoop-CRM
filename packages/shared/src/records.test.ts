import { expect, test } from "bun:test";
import { cleanValue } from "./records";

const money = { type: "money" as const, label: "Amount due", options: [] };
const phone = { type: "phone" as const, label: "Phone", options: [] };
const problem = (r: ReturnType<typeof cleanValue>) => ("problem" in r ? r.problem : null);

test("money below zero is refused; zero and more are kept", () => {
  expect(problem(cleanValue(money, "-2500"))).toBe("Amount due: enter 0 or more.");
  expect(problem(cleanValue(money, -1))).toBe("Amount due: enter 0 or more.");
  expect(cleanValue(money, "0")).toEqual({ value: 0 });
  expect(cleanValue(money, "₹1,25,000")).toEqual({ value: 125000 });
  // A plain number may still be negative.
  expect(cleanValue({ ...money, type: "number" }, "-3")).toEqual({ value: -3 });
});

test("a phone number has 7 to 15 digits and only the usual marks", () => {
  for (const ok of ["98480 12345", "+91 98480-12345", "(040) 2345.6789", "040/23456789", "1234567"])
    expect([ok, cleanValue(phone, ok)]).toEqual([ok, { value: ok }]);
  for (const bad of ["call me", "12", "123456", "1234567890123456", "98480x12345"])
    expect([bad, problem(cleanValue(phone, bad))]).toEqual([bad, "Phone: enter a phone number."]);
  // An old odd value that is not being changed stays, so it does not block an unrelated edit.
  expect(cleanValue(phone, "call me", "call me")).toEqual({ value: "call me" });
  expect(cleanValue(phone, "", "call me")).toEqual({ value: null });
});
