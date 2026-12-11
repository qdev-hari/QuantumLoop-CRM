import { describe, expect, test } from "bun:test";
import {
  addToTotals,
  DEFAULT_WORKING_DAYS,
  dayCode,
  dayStatus,
  emptyTotals,
  weekdayIndex,
} from "./attendance";

// 2026-12-07 is a Monday, 2026-12-13 a Sunday.
const base = { today: "2026-12-10", record: null, holiday: false, workingDays: DEFAULT_WORKING_DAYS };

describe("dayStatus", () => {
  test("punched in: office is present; WFH depends on the decision", () => {
    expect(dayStatus({ ...base, date: "2026-12-08", record: { mode: "office", decision: null } })).toBe(
      "present",
    );
    expect(dayStatus({ ...base, date: "2026-12-08", record: { mode: "wfh", decision: null } })).toBe(
      "wfh_pending",
    );
    expect(dayStatus({ ...base, date: "2026-12-08", record: { mode: "wfh", decision: "approved" } })).toBe(
      "wfh_approved",
    );
    expect(dayStatus({ ...base, date: "2026-12-08", record: { mode: "wfh", decision: "rejected" } })).toBe(
      "leave",
    );
  });

  test("no punch: absent in the past, not in yet today, blank in the future", () => {
    expect(dayStatus({ ...base, date: "2026-12-09" })).toBe("absent");
    expect(dayStatus({ ...base, date: "2026-12-10" })).toBe("not_in");
    expect(dayStatus({ ...base, date: "2026-12-11" })).toBe("upcoming");
  });

  test("holidays win over absent and weekly off, and a worked holiday is shown as such", () => {
    expect(dayStatus({ ...base, date: "2026-12-09", holiday: true })).toBe("holiday");
    expect(dayStatus({ ...base, date: "2026-12-13", holiday: true })).toBe("holiday");
    expect(
      dayStatus({ ...base, date: "2026-12-09", holiday: true, record: { mode: "wfh", decision: null } }),
    ).toBe("holiday_worked");
  });

  test("non-working days are weekly offs unless worked", () => {
    expect(dayStatus({ ...base, date: "2026-12-13" })).toBe("weekly_off");
    expect(dayStatus({ ...base, date: "2026-12-13", record: { mode: "office", decision: null } })).toBe(
      "present",
    );
    expect(dayStatus({ ...base, date: "2026-12-12", workingDays: [0, 1, 2, 3, 4] })).toBe("weekly_off");
  });

  test("days before joining or after leaving are blank", () => {
    expect(dayStatus({ ...base, date: "2026-12-08", from: "2026-12-09" })).toBe("none");
    expect(dayStatus({ ...base, date: "2026-12-09", until: "2026-12-08" })).toBe("none");
  });
});

test("weekdayIndex is Monday-first", () => {
  expect(weekdayIndex("2026-12-07")).toBe(0);
  expect(weekdayIndex("2026-12-13")).toBe(6);
});

test("totals count hours only for days that count as worked", () => {
  const t = emptyTotals();
  addToTotals(t, "present", 480);
  addToTotals(t, "wfh_pending", 300);
  addToTotals(t, "leave", 200);
  addToTotals(t, "absent", null);
  expect(t).toMatchObject({ present: 1, wfhPending: 1, leave: 1, absent: 1, minutes: 480 });
});

describe("approved leave", () => {
  test("covers working days; weekly offs and holidays stay; a worked day stays worked", () => {
    expect(dayStatus({ ...base, date: "2026-12-09", leave: "sick" })).toBe("on_leave");
    expect(dayStatus({ ...base, date: "2026-12-11", leave: "sick" })).toBe("on_leave");
    expect(dayStatus({ ...base, date: "2026-12-13", leave: "sick" })).toBe("weekly_off");
    expect(dayStatus({ ...base, date: "2026-12-09", leave: "sick", holiday: true })).toBe("holiday");
    expect(
      dayStatus({ ...base, date: "2026-12-09", leave: "sick", record: { mode: "office", decision: null } }),
    ).toBe("present");
  });

  test("codes and totals", () => {
    expect(dayCode("on_leave", "casual")).toBe("CL");
    expect(dayCode("on_leave", "sick")).toBe("SL");
    expect(dayCode("leave")).toBe("L");
    expect(dayCode("upcoming")).toBe("");
    const t = emptyTotals();
    addToTotals(t, "on_leave", null);
    addToTotals(t, "leave", null);
    expect(t.leave).toBe(2);
  });
});
