import { expect, test } from "vitest";
import { entityLink } from "./links";

test("a log entry links to what it is about, for someone who has that module", () => {
  const all = ["cases", "tasks", "leads", "projects"] as const;
  expect(entityLink("case", 7, all)).toEqual({ to: "/cases/$id", params: { id: "7" } });
  expect(entityLink("task", 3, all)).toEqual({ to: "/tasks/$id", params: { id: "3" } });
  expect(entityLink("user", 2, [])).toEqual({ to: "/profile/$id", params: { id: "2" } });
  expect(entityLink("auth", 2, [])).toEqual({ to: "/profile/$id", params: { id: "2" } });
  expect(entityLink("lead", 9, all)).toEqual({ to: "/leads/$id", params: { id: "9" } });
  expect(entityLink("project", 4, all)).toEqual({ to: "/projects/$id", params: { id: "4" } });
  expect(entityLink("case", 7, ["tasks"])).toBeNull();
  expect(entityLink("case", null, all)).toBeNull();
  expect(entityLink("lender", 1, all)).toBeNull();
});
