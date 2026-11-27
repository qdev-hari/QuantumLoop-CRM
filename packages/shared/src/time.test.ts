import { describe, expect, test } from "bun:test";
import {
  addDays,
  clockLabel,
  daysBetween,
  dueView,
  durationLabel,
  initials,
  isIsoDate,
  istParts,
  istStamp,
  istToDate,
  monthStartIst,
  parseDuration,
  shortDate,
  timeAgo,
  todayIst,
} from "./time";

describe("IST conversion", () => {
  test("IST is UTC+05:30 with no daylight saving", () => {
    const at = new Date("2026-11-26T18:45:00Z"); // 00:15 next day in IST
    expect(todayIst(at)).toBe("2026-11-27");
    expect(istParts(at).hour).toBe(0);
    expect(istToDate("2026-11-27", "00:15").toISOString()).toBe("2026-11-26T18:45:00.000Z");
    expect(istStamp(at)).toBe("2026-11-27 00:15:00");
    expect(monthStartIst(at)).toBe("2026-11-01");
  });
  test("date arithmetic", () => {
    expect(addDays("2026-02-27", 2)).toBe("2026-03-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(daysBetween("2026-11-20", "2026-11-26")).toBe(6);
    expect(isIsoDate("2026-02-29")).toBe(false);
    expect(isIsoDate("2028-02-29")).toBe(true);
  });
});

describe("labels ported from Flask", () => {
  const now = new Date("2026-11-26T06:00:00Z"); // 11:30 IST
  test("dueView (app.py _due_view)", () => {
    expect(dueView("2026-11-26", "New", now)).toEqual({ label: "Today", overdue: false, today: true });
    expect(dueView("2026-11-27", "New", now)?.label).toBe("Tomorrow");
    expect(dueView("2026-11-25", "New", now)).toEqual({ label: "Yesterday", overdue: true, today: false });
    expect(dueView("2026-11-21", "New", now)?.label).toBe("5 days ago");
    expect(dueView("2026-11-10", "New", now)?.label).toBe("10 Nov");
    expect(dueView("2025-11-10", "New", now)?.label).toBe("10 Nov 2025");
    expect(dueView("2026-11-20", "Won", now)?.overdue).toBe(false);
    expect(dueView("", "New", now)).toBeNull();
  });
  test("timeAgo", () => {
    expect(timeAgo(new Date(now.getTime() - 30_000), now)).toBe("just now");
    expect(timeAgo(new Date(now.getTime() - 5 * 60_000), now)).toBe("5m ago");
    expect(timeAgo(new Date(now.getTime() - 3 * 3600_000), now)).toBe("3h ago");
    expect(timeAgo(new Date(now.getTime() - 40 * 86400_000), now)).toBe("1mo ago");
  });
  test("initials", () => {
    expect(initials("Ravi Kumar Reddy")).toBe("RR");
    expect(initials("allen")).toBe("A");
    expect(initials("  ")).toBe("?");
  });
  test("shortDate", () => {
    expect(shortDate("2026-01-05", now)).toBe("5 Jan");
  });
});

describe("durations (app.py _parse_duration, _duration_label)", () => {
  test("parse", () => {
    expect(parseDuration("2h 30m")).toBe(150);
    expect(parseDuration("1.5")).toBe(90);
    expect(parseDuration("1.5h")).toBe(90);
    expect(parseDuration("90m")).toBe(90);
    expect(parseDuration("2 hours 5 mins")).toBe(125);
    expect(parseDuration("soon")).toBeNull();
    expect(parseDuration("")).toBeNull();
    expect(parseDuration("0")).toBeNull();
    expect(parseDuration("1001")).toBeNull();
  });
  test("labels", () => {
    expect(durationLabel(45)).toBe("45s");
    expect(durationLabel(12 * 60)).toBe("12m");
    expect(durationLabel(2 * 3600)).toBe("2h");
    expect(durationLabel(2 * 3600 + 5 * 60 + 9)).toBe("2h 5m");
    expect(clockLabel(3725)).toBe("1:02:05");
  });
});
