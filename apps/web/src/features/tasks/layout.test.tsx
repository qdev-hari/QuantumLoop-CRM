import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { isWhen, TasksLayout, useTasksView, withoutFinished } from "./layout";
import { parseTaskSearch } from "./search";

const { mutate } = vi.hoisted(() => ({ mutate: vi.fn() }));

vi.mock("@tanstack/react-query", async (original) => ({
  ...(await original<typeof import("@tanstack/react-query")>()),
  useSuspenseQuery: () => ({ data: { items: [] } }),
  useQuery: ({ queryKey }: { queryKey: string[] }) => ({
    data: queryKey[0] === "projects" ? { items: [{ id: 7, name: "Website" }] } : { users: [] },
  }),
}));
vi.mock("@tanstack/react-router", () => ({
  useMatch: () => null,
  useNavigate: () => vi.fn(),
  useRouterState: () => "/tasks/board",
  useSearch: () => ({ project: 7 }),
  Outlet: () => <PresetButtons />,
}));
vi.mock("@/lib/auth", () => ({ useMe: () => ({ id: 1, modules: [] }) }));
vi.mock("@/components/layout/app-shell", () => ({
  PageHeader: ({ actions }: { actions: ReactNode }) => <div>{actions}</div>,
}));
vi.mock("./api", () => ({
  tasksQuery: { queryKey: ["tasks"] },
  directoryQuery: { queryKey: ["directory"] },
  taskProjectsQuery: { queryKey: ["projects"] },
  useCreateTask: () => ({ mutate, isPending: false }),
}));
vi.mock("./bits", async () => {
  const { createContext } = await import("react");
  return { TaskOpenContext: createContext(null) };
});
vi.mock("@/lib/setup", async () => {
  const { defaultConfig } = await import("@crm/shared/records");
  return {
    useSetup: (type: "task") => defaultConfig(type, true),
    useNames: (type: "task") => {
      const { one, many } = defaultConfig(type, true).names;
      return { One: one, Many: many, one: one.toLowerCase(), many: many.toLowerCase() };
    },
  };
});
vi.mock("./case-picker", () => ({ CasePicker: () => null }));
vi.mock("./task-panel", () => ({ TaskDialog: () => null }));

function PresetButtons() {
  const { newTask } = useTasksView();
  return (
    <>
      <button type="button" onClick={() => newTask({ status: "In Progress", dueDate: "2026-12-15" })}>
        Add from board
      </button>
      <button type="button" onClick={() => newTask({ dueDate: "2026-12-20" })}>
        Add from calendar
      </button>
    </>
  );
}

afterEach(cleanup);
beforeEach(() => mutate.mockClear());

test("new tasks use the board status, calendar date and filtered project", () => {
  render(<TasksLayout />);
  fireEvent.click(screen.getByRole("button", { name: "Add from board" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByLabelText("Status")).toHaveValue("In Progress");
  expect(dialog.getByLabelText("Due")).toHaveValue("2026-12-15");
  expect(dialog.getByLabelText("Project")).toHaveValue("7");
  fireEvent.change(dialog.getByLabelText(/Task name/), { target: { value: "  Ship website  " } });
  fireEvent.click(dialog.getByRole("button", { name: "Create task" }));
  expect(mutate).toHaveBeenCalledWith(
    {
      title: "Ship website",
      status: "In Progress",
      dueDate: "2026-12-15",
      projectId: 7,
      caseId: null,
      priority: null,
      description: "",
      custom: {},
      assigneeIds: [],
    },
    expect.objectContaining({ onSuccess: expect.any(Function) }),
  );
});

test("reopening the dialog clears the previous draft and applies the new preset", () => {
  render(<TasksLayout />);
  fireEvent.click(screen.getByRole("button", { name: "Add from board" }));
  fireEvent.change(screen.getByLabelText(/Task name/), { target: { value: "Discarded draft" } });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Add from calendar" }));
  expect(screen.getByLabelText(/Task name/)).toHaveValue("");
  expect(screen.getByLabelText("Status")).toHaveValue("To Do");
  expect(screen.getByLabelText("Due")).toHaveValue("2026-12-20");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  fireEvent.click(screen.getByRole("button", { name: "New task" }));
  expect(screen.getByLabelText("Status")).toHaveValue("To Do");
  expect(screen.getByLabelText("Due")).toHaveValue("");
  expect(screen.getByLabelText("Project")).toHaveValue("7");
});

test("finished tasks are hidden unless asked for", () => {
  expect(parseTaskSearch({}).closed).toBeUndefined();
  expect(parseTaskSearch({ closed: 1 }).closed).toBe("1");
  render(<TasksLayout />);
  expect(screen.getByLabelText("Show finished")).not.toBeChecked();
});

test("hiding finished tasks keeps open work under a finished parent", () => {
  const t = (id: number, parentId: number | null, closedAs: string | null) => ({ id, parentId, closedAs });
  const list = [
    t(1, null, null),
    t(2, 1, "won"),
    t(3, null, "won"),
    t(4, 3, null),
    t(5, 3, "won"),
    t(6, 99, "won"),
  ];
  expect(withoutFinished(list).map((x) => x.id)).toEqual([1, 2, 4]);
});

test("today, upcoming, overdue and completed sort tasks by their due date and status", () => {
  const of = (closedAs: string | null, dueDate: string | null) =>
    (["today", "upcoming", "overdue", "completed"] as const).filter((w) =>
      isWhen({ closedAs, dueDate }, w, "2026-12-17"),
    );
  expect(of(null, "2026-12-17")).toEqual(["today"]);
  expect(of(null, "2026-12-18")).toEqual(["upcoming"]);
  expect(of(null, "2026-12-16")).toEqual(["overdue"]);
  expect(of("won", "2026-12-16")).toEqual(["completed"]);
  expect(of("stopped", "2026-12-16")).toEqual([]);
  expect(of(null, null)).toEqual([]);
});
