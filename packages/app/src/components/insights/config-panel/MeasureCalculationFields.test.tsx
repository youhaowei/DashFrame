import type { DataTable } from "@dashframe/types";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { MetricsSection } from "./MetricsSection";

function table(type: "number" | "boolean"): DataTable {
  return {
    id: "orders",
    name: "Orders",
    fields: [
      {
        id: "filter-field",
        name: type === "number" ? "Amount" : "Is active",
        columnName: type === "number" ? "amount" : "is_active",
        type,
      },
    ],
  } as DataTable;
}

function renderMetrics(dataTable: DataTable, onAdd = vi.fn()) {
  render(
    <MetricsSection
      metrics={[]}
      dataTable={dataTable}
      onReorder={vi.fn()}
      onRemove={vi.fn()}
      onAdd={onAdd}
      onEdit={vi.fn()}
    />,
  );
  return onAdd;
}

describe("measure filter values", () => {
  beforeEach(() => {
    vi.stubGlobal("PointerEvent", MouseEvent);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });

  it("keeps an incomplete numeric draft, blocks save, and emits a finite number", async () => {
    const onAdd = renderMetrics(table("number"));
    fireEvent.click(screen.getByRole("button", { name: "Add metric" }));
    fireEvent.click(screen.getByRole("button", { name: "Filter this metric" }));
    const input = screen.getByLabelText("Metric filter 1 value");

    fireEvent.change(input, { target: { value: "-" } });
    expect((input as HTMLInputElement).value).toBe("-");
    await waitFor(() =>
      expect(input.getAttribute("aria-invalid")).toBe("true"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    expect(
      await screen.findByText("Metric filter 1 needs a valid number."),
    ).toBeTruthy();
    expect(onAdd).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "-1.5" } });
    await waitFor(() => expect(input.getAttribute("aria-invalid")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    await waitFor(() => expect(onAdd).toHaveBeenCalledTimes(1));
    expect(onAdd.mock.calls[0]![0].filters).toEqual([
      { field: "amount", operator: "eq", value: -1.5 },
    ]);
    expect(Number.isNaN(onAdd.mock.calls[0]![0].filters?.[0]?.value)).toBe(
      false,
    );
  });

  it("saves booleans from an explicit true or false choice", async () => {
    const user = userEvent.setup({ delay: null });
    const onAdd = renderMetrics(table("boolean"));
    await user.click(screen.getByRole("button", { name: "Add metric" }));
    await user.click(
      screen.getByRole("button", { name: "Filter this metric" }),
    );
    await user.click(screen.getByLabelText("Metric filter 1 value"));
    await user.click(await screen.findByRole("option", { name: "True" }));
    await user.click(screen.getByRole("button", { name: "Add" }));

    await waitFor(() => expect(onAdd).toHaveBeenCalledTimes(1));
    expect(onAdd.mock.calls[0]![0].filters).toEqual([
      { field: "is_active", operator: "eq", value: true },
    ]);
  });
});
