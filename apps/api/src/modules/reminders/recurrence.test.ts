// Hand-computed cases for the reminder repeat rules (app.py L2682-2720). 2026-11-26 is a Thursday.
import { describe, expect, test } from "bun:test";
import {
  advancePast,
  buildReminder,
  fromWall,
  nextReminderTime,
  REMINDER_ERRORS,
  reminderOccurrences,
  repeatLabel,
  repeatPreset,
  toWall,
  weekdayOf,
} from "./recurrence";

/** Follow the chain n times. */
function chain(start: string, unit: string, every: number, days: number[], n: number) {
  const out: string[] = [];
  let when: string | null = start;
  for (let i = 0; i < n && when; i += 1) {
    when = nextReminderTime(when, unit, every, days);
    if (when) out.push(when);
  }
  return out;
}

describe("wall-clock conversion", () => {
  test("IST wall time round-trips through the stored instant", () => {
    const at = fromWall("2026-11-26T09:30");
    expect(at.toISOString()).toBe("2026-11-26T04:00:00.000Z");
    expect(toWall(at)).toBe("2026-11-26T09:30");
    expect(toWall(new Date("2026-11-26T20:15:59Z"))).toBe("2026-11-27T01:45");
  });
  test("weekday is Monday-based", () => {
    expect(weekdayOf("2026-11-23")).toBe(0);
    expect(weekdayOf("2026-11-26")).toBe(3);
    expect(weekdayOf("2026-11-29")).toBe(6);
  });
});

describe("daily", () => {
  test("adds N days, across months and years, keeping the time", () => {
    expect(nextReminderTime("2026-11-26T09:00", "day", 1, [])).toBe("2026-11-27T09:00");
    expect(nextReminderTime("2026-11-30T18:45", "day", 1, [])).toBe("2026-12-01T18:45");
    expect(nextReminderTime("2026-12-30T07:00", "day", 3, [])).toBe("2027-01-02T07:00");
  });
  test("every below 1 counts as 1", () => {
    expect(nextReminderTime("2026-11-26T09:00", "day", 0, [])).toBe("2026-11-27T09:00");
    expect(nextReminderTime("2026-11-26T09:00", "day", -4, [])).toBe("2026-11-27T09:00");
  });
});

describe("weekly", () => {
  test("multiple chosen weekdays, every week", () => {
    // Thu 26 Nov → Mon 30 Nov → Thu 3 Dec → Mon 7 Dec
    expect(chain("2026-11-26T10:00", "week", 1, [0, 3], 3)).toEqual([
      "2026-11-30T10:00",
      "2026-12-03T10:00",
      "2026-12-07T10:00",
    ]);
  });
  test("weekdays Mon-Fri skip the weekend", () => {
    expect(chain("2026-11-26T09:00", "week", 1, [0, 1, 2, 3, 4], 3)).toEqual([
      "2026-11-27T09:00",
      "2026-11-30T09:00",
      "2026-12-01T09:00",
    ]);
  });
  test("every 2 weeks counts Monday-based week offsets from the current time", () => {
    // From Thu 26 Nov (week of Mon 23 Nov): Mon 30 Nov and Thu 3 Dec are in an odd week, so Mon 7 Dec.
    // From Mon 7 Dec the offset restarts: Thu 10 Dec is in week 0, then Mon 21 Dec.
    expect(chain("2026-11-26T08:00", "week", 2, [0, 3], 3)).toEqual([
      "2026-12-07T08:00",
      "2026-12-10T08:00",
      "2026-12-21T08:00",
    ]);
  });
  test("no valid days uses the start's weekday", () => {
    expect(nextReminderTime("2026-11-26T08:00", "week", 2, [])).toBe("2026-12-10T08:00");
    expect(nextReminderTime("2026-11-26T08:00", "week", 1, [9, -1])).toBe("2026-12-03T08:00");
  });
  test("every 3 weeks on Sunday from a Sunday", () => {
    expect(nextReminderTime("2026-11-29T20:00", "week", 3, [6])).toBe("2026-12-20T20:00");
  });
});

describe("monthly and yearly", () => {
  test("the 31st clamps to February and returns to the 31st", () => {
    expect(chain("2027-01-31T08:00", "month", 1, [31], 4)).toEqual([
      "2027-02-28T08:00",
      "2027-03-31T08:00",
      "2027-04-30T08:00",
      "2027-05-31T08:00",
    ]);
    expect(nextReminderTime("2028-01-31T08:00", "month", 1, [31])).toBe("2028-02-29T08:00");
  });
  test("without a stored day the current day is the target", () => {
    expect(nextReminderTime("2027-02-28T08:00", "month", 1, [])).toBe("2027-03-28T08:00");
  });
  test("every N months crosses year ends", () => {
    expect(nextReminderTime("2026-11-15T12:00", "month", 3, [15])).toBe("2027-02-15T12:00");
    expect(nextReminderTime("2026-12-15T12:00", "month", 1, [15])).toBe("2027-01-15T12:00");
  });
  test("yearly on 29 February falls back to the 28th and returns in leap years", () => {
    expect(chain("2028-02-29T10:00", "year", 1, [29], 4)).toEqual([
      "2029-02-28T10:00",
      "2030-02-28T10:00",
      "2031-02-28T10:00",
      "2032-02-29T10:00",
    ]);
    expect(nextReminderTime("2028-02-29T10:00", "year", 4, [29])).toBe("2032-02-29T10:00");
  });
  test("no time after year 9998", () => {
    expect(nextReminderTime("9998-06-01T09:00", "year", 1, [1])).toBeNull();
    expect(nextReminderTime("9998-12-15T09:00", "month", 1, [15])).toBeNull();
    expect(nextReminderTime("9998-11-15T09:00", "month", 1, [15])).toBe("9998-12-15T09:00");
  });
  test("an unknown unit has no next time", () => {
    expect(nextReminderTime("2026-11-26T09:00", "", 1, [])).toBeNull();
    expect(nextReminderTime("2026-11-26T09:00", "fortnight", 1, [])).toBeNull();
  });
});

describe("occurrences in a month", () => {
  const base = { completed: false, repeatEvery: 1, repeatDays: [] as number[], repeatUntil: null };
  test("later repeats within first..last, stopping after repeat_until", () => {
    const row = { ...base, remindAt: "2026-11-27T09:00", repeatUnit: "day" };
    expect(reminderOccurrences(row, "2026-11-01", "2026-11-30")).toEqual([
      "2026-11-28T09:00",
      "2026-11-29T09:00",
      "2026-11-30T09:00",
    ]);
    expect(reminderOccurrences({ ...row, repeatUntil: "2026-11-29" }, "2026-11-01", "2026-11-30")).toEqual([
      "2026-11-28T09:00",
      "2026-11-29T09:00",
    ]);
  });
  test("a series stored in an earlier month shows only this month's repeats", () => {
    const row = { ...base, remindAt: "2026-10-31T09:00", repeatUnit: "month", repeatDays: [31] };
    expect(reminderOccurrences(row, "2027-02-01", "2027-02-28")).toEqual(["2027-02-28T09:00"]);
  });
  test("completed or one-off reminders have none", () => {
    expect(
      reminderOccurrences(
        { ...base, remindAt: "2026-11-01T09:00", repeatUnit: "day", completed: true },
        "2026-11-01",
        "2026-11-30",
      ),
    ).toEqual([]);
    expect(
      reminderOccurrences(
        { ...base, remindAt: "2026-11-01T09:00", repeatUnit: "" },
        "2026-11-01",
        "2026-11-30",
      ),
    ).toEqual([]);
  });
  test("at most 800 steps", () => {
    const row = { ...base, remindAt: "2020-01-01T09:00", repeatUnit: "day" };
    // 800 days after 1 Jan 2020 is 11 Mar 2022; nothing in 2023 is reached.
    expect(reminderOccurrences(row, "2023-01-01", "2023-01-31")).toEqual([]);
    expect(reminderOccurrences(row, "2022-03-01", "2022-03-31").at(-1)).toBe("2022-03-11T09:00");
  });
});

describe("completing a repeating reminder", () => {
  const row = {
    remindAt: "2026-11-20T09:00",
    repeatUnit: "day",
    repeatEvery: 1,
    repeatDays: [],
    repeatUntil: null,
  };
  test("skips missed occurrences to the first one after now", () => {
    expect(advancePast(row, "2026-11-26T10:00")).toBe("2026-11-27T09:00");
    expect(advancePast(row, "2026-11-26T08:59")).toBe("2026-11-26T09:00");
    expect(advancePast(row, "2026-11-26T09:00")).toBe("2026-11-27T09:00");
  });
  test("ends the series past repeat_until or year 9998", () => {
    expect(advancePast({ ...row, repeatUntil: "2026-11-26" }, "2026-11-26T10:00")).toBeNull();
    expect(advancePast({ ...row, repeatUntil: "2026-11-27" }, "2026-11-26T10:00")).toBe("2026-11-27T09:00");
    expect(
      advancePast(
        { ...row, remindAt: "9998-03-01T09:00", repeatUnit: "year", repeatDays: [1] },
        "2026-11-26T10:00",
      ),
    ).toBeNull();
  });
});

describe("labels and presets", () => {
  test("repeat labels", () => {
    expect(repeatLabel({ repeatUnit: "", repeatEvery: 1, repeatDays: [], repeatUntil: null })).toBe("");
    expect(
      repeatLabel({ repeatUnit: "week", repeatEvery: 1, repeatDays: [0, 1, 2, 3, 4], repeatUntil: null }),
    ).toBe("Every weekday");
    expect(
      repeatLabel({ repeatUnit: "week", repeatEvery: 2, repeatDays: [0, 3], repeatUntil: "2027-03-05" }),
    ).toBe("Every 2 weeks on Mon, Thu until 5 Mar 2027");
    expect(repeatLabel({ repeatUnit: "month", repeatEvery: 1, repeatDays: [31], repeatUntil: null })).toBe(
      "Every month",
    );
  });
  test("presets", () => {
    const r = { remindAt: "2026-11-26T09:00", repeatEvery: 1 };
    expect(repeatPreset({ ...r, repeatUnit: "", repeatDays: [] })).toBe("");
    expect(repeatPreset({ ...r, repeatUnit: "day", repeatDays: [] })).toBe("daily");
    expect(repeatPreset({ ...r, repeatUnit: "week", repeatDays: [0, 1, 2, 3, 4] })).toBe("weekdays");
    expect(repeatPreset({ ...r, repeatUnit: "week", repeatDays: [3] })).toBe("weekly");
    expect(repeatPreset({ ...r, repeatUnit: "week", repeatDays: [0, 3] })).toBe("custom");
    expect(repeatPreset({ ...r, repeatUnit: "month", repeatDays: [26] })).toBe("monthly");
    expect(repeatPreset({ ...r, repeatUnit: "year", repeatDays: [26] })).toBe("yearly");
    expect(repeatPreset({ ...r, repeatUnit: "day", repeatEvery: 2, repeatDays: [] })).toBe("custom");
  });
});

describe("form rules", () => {
  const input = {
    title: "Call Ravi",
    date: "2026-11-26",
    time: "09:00",
    notes: "",
    repeat: "",
    unit: "week",
    every: 1,
    days: [] as number[],
    until: "",
  };
  const fields = (extra: Partial<typeof input>) => {
    const r = buildReminder({ ...input, ...extra });
    if (!r.ok) throw new Error(r.error);
    return r.fields;
  };
  const error = (extra: Partial<typeof input>) => {
    const r = buildReminder({ ...input, ...extra });
    return r.ok ? null : r.error;
  };
  test("one-off reminders store no repeat, even with an end date", () => {
    expect(fields({ until: "2027-01-01" })).toEqual({
      title: "Call Ravi",
      notes: "",
      remindAt: "2026-11-26T09:00",
      repeatUnit: "",
      repeatEvery: 1,
      repeatDays: [],
      repeatUntil: null,
    });
  });
  test("title and notes are trimmed and cut", () => {
    const f = fields({ title: `  ${"x".repeat(400)} `, notes: "y".repeat(2500) });
    expect(f.title).toHaveLength(300);
    expect(f.notes).toHaveLength(2000);
  });
  test("presets map to units and days", () => {
    expect(fields({ repeat: "daily" })).toMatchObject({ repeatUnit: "day", repeatDays: [] });
    expect(fields({ repeat: "weekly" })).toMatchObject({ repeatUnit: "week", repeatDays: [3] });
    expect(fields({ repeat: "monthly" })).toMatchObject({ repeatUnit: "month", repeatDays: [26] });
    expect(fields({ repeat: "yearly" })).toMatchObject({ repeatUnit: "year", repeatDays: [26] });
    // Weekdays from a Saturday start on the Monday.
    expect(fields({ repeat: "weekdays", date: "2026-11-28" })).toMatchObject({
      repeatUnit: "week",
      repeatDays: [0, 1, 2, 3, 4],
      remindAt: "2026-11-30T09:00",
    });
  });
  test("a custom weekly reminder starts on the first chosen weekday", () => {
    expect(fields({ repeat: "custom", unit: "week", every: 2, days: [5, 0, 0, 9] })).toMatchObject({
      repeatUnit: "week",
      repeatEvery: 2,
      repeatDays: [0, 5],
      remindAt: "2026-11-28T09:00",
    });
    expect(fields({ repeat: "custom", unit: "day", every: 3, days: [1] })).toMatchObject({
      repeatUnit: "day",
      repeatEvery: 3,
      repeatDays: [],
    });
  });
  test("errors, the last one winning as in Flask", () => {
    expect(error({ title: "  " })).toBe(REMINDER_ERRORS.when);
    expect(error({ date: "2026-02-30" })).toBe(REMINDER_ERRORS.when);
    expect(error({ time: "24:00" })).toBe(REMINDER_ERRORS.when);
    expect(error({ repeat: "custom", unit: "day", every: 400 })).toBe(REMINDER_ERRORS.custom);
    expect(error({ repeat: "custom", unit: "fortnight" })).toBe(REMINDER_ERRORS.custom);
    expect(error({ repeat: "sometimes" })).toBe(REMINDER_ERRORS.preset);
    expect(error({ repeat: "daily", until: "2026-11-25" })).toBe(REMINDER_ERRORS.untilBefore);
    expect(error({ repeat: "daily", until: "soon" })).toBe(REMINDER_ERRORS.untilInvalid);
    expect(error({ repeat: "custom", unit: "day", every: 400, until: "soon" })).toBe(
      REMINDER_ERRORS.untilInvalid,
    );
    expect(fields({ repeat: "daily", until: "2026-11-26" }).repeatUntil).toBe("2026-11-26");
  });
});
