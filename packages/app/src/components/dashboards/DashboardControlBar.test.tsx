import type { CombinedField } from "@/lib/insights/compute-combined-fields";
import type { DashboardControl, InsightFilter, UUID } from "@dashframe/types";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vite-plus/test";
import { DashboardControlBar } from "./DashboardControlBar";

function field(name: string, type: CombinedField["type"]): CombinedField {
  return {
    id: `${name}-field` as UUID,
    tableId: "table" as UUID,
    sourceTableId: "table" as UUID,
    name,
    displayName: name,
    columnName: name.toLowerCase(),
    type,
  };
}

function control(
  id: string,
  fieldName: string,
  defaultValue: InsightFilter["value"],
): DashboardControl {
  return {
    id: id as UUID,
    field: fieldName,
    label: fieldName,
    defaultValue,
    boundInstances: [],
  };
}

it("emits typed boolean values and a blank include-all value", async () => {
  const user = userEvent.setup({ delay: null });
  const onTransientChange = vi.fn();
  const active = control("active-control", "active", false);
  render(
    <DashboardControlBar
      controls={[active]}
      fieldsByName={new Map([["active", field("active", "boolean")]])}
      transientValues={new Map()}
      onTransientChange={onTransientChange}
    />,
  );
  const input = screen.getByRole("combobox", { name: "Control: active" });
  expect(input.textContent).toContain("False");

  await user.click(input);
  await user.click(await screen.findByRole("option", { name: "True" }));
  let values = onTransientChange.mock.calls.at(-1)?.[0] as Map<string, unknown>;
  expect(values.get(active.id)).toBe(true);

  await user.click(input);
  await user.click(await screen.findByRole("option", { name: "Include all" }));
  values = onTransientChange.mock.calls.at(-1)?.[0] as Map<string, unknown>;
  expect(values.get(active.id)).toBe("");
});
