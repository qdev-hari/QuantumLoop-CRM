// @vitest-environment jsdom
import { PROJECT_DELIVERABLES, PROJECT_TYPES } from "@crm/shared/enums";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test } from "vitest";
import { DeliverablesSelect, ProjectTypeSelect } from "./option-fields";

afterEach(cleanup);
const list = (names: readonly string[]) => names.map((n) => ({ key: n, label: n }));

function TypeHarness({ initial = "" }: { initial?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <ProjectTypeSelect options={list(PROJECT_TYPES)} value={value} onChange={setValue} />
      <output data-testid="value">{value}</output>
    </>
  );
}

function DeliverablesHarness() {
  const [value, setValue] = useState<string[]>([]);
  return (
    <>
      <DeliverablesSelect options={list(PROJECT_DELIVERABLES)} value={value} onChange={setValue} />
      <output data-testid="value">{value.join("|")}</output>
    </>
  );
}

test("project type: listed options, then a custom one", () => {
  render(<TypeHarness />);
  const select = screen.getByRole("combobox") as HTMLSelectElement;
  expect([...select.options].map((o) => o.text)).toEqual([
    "Choose a type",
    "Website",
    "Software",
    "Branding",
    "Custom…",
  ]);
  fireEvent.change(select, { target: { value: "Software" } });
  expect(screen.getByTestId("value").textContent).toBe("Software");
  expect(screen.queryByLabelText("Custom project type")).toBeNull();

  fireEvent.change(select, { target: { value: "__custom__" } });
  fireEvent.change(screen.getByLabelText("Custom project type"), { target: { value: "Mobile App" } });
  expect(screen.getByTestId("value").textContent).toBe("Mobile App");
});

test("project type: a saved type that is not listed opens as custom", () => {
  render(<TypeHarness initial="SEO" />);
  expect((screen.getByLabelText("Custom project type") as HTMLInputElement).value).toBe("SEO");
});

test("deliverables: add listed and custom ones, remove one", () => {
  render(<DeliverablesHarness />);
  const select = screen.getByRole("combobox") as HTMLSelectElement;
  expect(select.options.length).toBe(9); // placeholder + 7 listed + Custom…
  fireEvent.change(select, { target: { value: "Hosting" } });
  fireEvent.change(select, { target: { value: "Logo Design" } });
  expect([...select.options].some((o) => o.value === "Hosting")).toBe(false);

  fireEvent.change(select, { target: { value: "__custom__" } });
  const input = screen.getByLabelText("Custom deliverable");
  fireEvent.change(input, { target: { value: "  Brochure   print " } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(screen.getByTestId("value").textContent).toBe("Hosting|Logo Design|Brochure print");

  fireEvent.click(screen.getByRole("button", { name: "Remove Hosting" }));
  expect(screen.getByTestId("value").textContent).toBe("Logo Design|Brochure print");
});
