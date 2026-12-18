import { describe, expect, test } from "bun:test";
import {
  eventId,
  leadEvent,
  type ReminderRow,
  reminderEvent,
  reminderRule,
  type TaskRow,
  taskEvent,
} from "./events";

const task: TaskRow = {
  id: 7,
  title: "Send proposal",
  description: null,
  status: "To Do",
  priority: null,
  closedAs: null,
  startDate: null,
  dueDate: null,
  startTime: null,
  dueTime: null,
  estimateMinutes: null,
  projectName: null,
};
const ist = (dateTime: string) => ({ dateTime, timeZone: "Asia/Kolkata" });

describe("task events", () => {
  test("no dates: no event", () => {
    expect(taskEvent(task, 1)).toBeNull();
  });

  test("dates only: all-day, end exclusive, does not block time", () => {
    const e = taskEvent({ ...task, startDate: "2026-12-14", dueDate: "2026-12-16" }, 1)!;
    expect(e.start).toEqual({ date: "2026-12-14" });
    expect(e.end).toEqual({ date: "2026-12-17" });
    expect(e.transparency).toBe("transparent");
  });

  test("start and due times: that span", () => {
    const e = taskEvent(
      { ...task, startDate: "2026-12-14", startTime: "10:00", dueDate: "2026-12-15", dueTime: "12:30" },
      1,
    )!;
    expect(e.start).toEqual(ist("2026-12-14T10:00:00"));
    expect(e.end).toEqual(ist("2026-12-15T12:30:00"));
    expect(e.transparency).toBe("opaque");
  });

  test("due at a time: ends then and lasts the estimate", () => {
    const e = taskEvent({ ...task, dueDate: "2026-12-14", dueTime: "00:30", estimateMinutes: 90 }, 1)!;
    expect(e.start).toEqual(ist("2026-12-13T23:00:00"));
    expect(e.end).toEqual(ist("2026-12-14T00:30:00"));
  });

  test("starts at a time with no estimate: 30 minutes", () => {
    const e = taskEvent({ ...task, startDate: "2026-12-14", dueDate: "2026-12-14", startTime: "09:00" }, 1)!;
    expect(e.end).toEqual(ist("2026-12-14T09:30:00"));
  });

  test("done: ticked, project and link in the description", () => {
    const e = taskEvent(
      { ...task, dueDate: "2026-12-14", status: "Complete", closedAs: "won", projectName: "Website" },
      3,
    )!;
    expect(e.summary).toBe("✓ Send proposal");
    expect(e.description).toContain("Project: Website");
    expect(e.description).toContain("/tasks/7");
    expect(e.id).toBe(eventId("task", 7, 3));
  });

  test("event ids only use characters Google accepts", () => {
    expect(eventId("reminder", 12345, 67)).toMatch(/^[a-v0-9]{5,1024}$/);
  });
});

const reminder: ReminderRow = {
  id: 4,
  title: "Pay GST",
  notes: null,
  remindAt: "2026-12-31T09:00",
  completed: false,
  repeatUnit: "",
  repeatEvery: 1,
  repeatDays: [],
  repeatUntil: null,
};

describe("reminder events and repeat rules", () => {
  test("one-off: 15 minutes with a popup at the time", () => {
    const e = reminderEvent(reminder, 1);
    expect(e.start).toEqual(ist("2026-12-31T09:00:00"));
    expect(e.end).toEqual(ist("2026-12-31T09:15:00"));
    expect(e.recurrence).toBeUndefined();
    expect(e.reminders).toEqual({ useDefault: false, overrides: [{ method: "popup", minutes: 0 }] });
  });

  test("daily every 2 days until a date (end of that day in IST)", () => {
    expect(reminderRule({ ...reminder, repeatUnit: "day", repeatEvery: 2, repeatUntil: "2027-01-31" })).toBe(
      "RRULE:FREQ=DAILY;INTERVAL=2;UNTIL=20270131T182959Z",
    );
  });

  test("weekly on chosen days; none chosen means the start's weekday", () => {
    expect(reminderRule({ ...reminder, repeatUnit: "week", repeatDays: [4, 0, 4] })).toBe(
      "RRULE:FREQ=WEEKLY;WKST=MO;BYDAY=MO,FR",
    );
    // 2026-12-31 is a Thursday
    expect(reminderRule({ ...reminder, repeatUnit: "week" })).toBe("RRULE:FREQ=WEEKLY;WKST=MO;BYDAY=TH");
  });

  test("monthly on the 31st falls back to the month's last day", () => {
    expect(reminderRule({ ...reminder, repeatUnit: "month" })).toBe(
      "RRULE:FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1",
    );
    expect(reminderRule({ ...reminder, repeatUnit: "month", repeatDays: [5], repeatEvery: 3 })).toBe(
      "RRULE:FREQ=MONTHLY;BYMONTHDAY=5;INTERVAL=3",
    );
  });

  test("yearly; 29 February falls back to the 28th", () => {
    expect(reminderRule({ ...reminder, repeatUnit: "year" })).toBe(
      "RRULE:FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=31",
    );
    expect(reminderRule({ ...reminder, remindAt: "2028-02-29T09:00", repeatUnit: "year" })).toBe(
      "RRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=28,29;BYSETPOS=-1",
    );
  });

  test("completed: no repeat, ticked, no popup", () => {
    const e = reminderEvent({ ...reminder, repeatUnit: "day", completed: true }, 1);
    expect(e.recurrence).toBeUndefined();
    expect(e.summary).toBe("✓ Pay GST");
    expect(e.reminders).toEqual({ useDefault: false, overrides: [] });
  });
});

test("lead follow-up: all-day with phone and link", () => {
  const e = leadEvent(
    {
      id: 9,
      name: "Ravi Kumar",
      phone: "98400 00000",
      stage: "Interested",
      followUpDate: "2026-12-20",
      companyName: "Kumar Textiles",
      followupNote: null,
    },
    2,
  );
  expect(e.summary).toBe("Follow up: Ravi Kumar");
  expect(e.start).toEqual({ date: "2026-12-20" });
  expect(e.end).toEqual({ date: "2026-12-21" });
  expect(e.description).toContain("Phone: 98400 00000");
  expect(e.description).toContain("/leads/9");
});
