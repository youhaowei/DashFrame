import type { CombinedField } from "@/lib/insights/compute-combined-fields";
import type { DataTable, InsightMetric } from "@dashframe/types";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { FieldsSection } from "./FieldsSection";
import { MetricsSection } from "./MetricsSection";

const table = {
  id: "table-1",
  name: "Orders",
  fields: [
    {
      id: "field-1",
      name: "Amount",
      columnName: "amount",
      type: "number",
    },
  ],
} as DataTable;

const field = {
  id: "field-1",
  name: "Amount",
  displayName: "Amount",
  columnName: "amount",
  type: "number",
  sourceTableId: "table-1",
} as CombinedField;

const metric = {
  id: "metric-1",
  name: "Total amount",
  sourceTable: table.id,
  columnName: "amount",
  aggregation: "sum",
} as InsightMetric;

function metrics(
  onAdd = vi.fn(),
  onEdit = vi.fn(),
  values: InsightMetric[] = [],
) {
  return (
    <MetricsSection
      metrics={values}
      dataTable={table}
      onReorder={vi.fn()}
      onRemove={vi.fn()}
      onAdd={onAdd}
      onEdit={onEdit}
    />
  );
}

describe("insight config popover saves", () => {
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

  it("starts one field save when Enter is pressed again mid-save", async () => {
    let release: () => void = () => undefined;
    const onSave = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    render(
      <FieldsSection
        selectedFields={[field]}
        availableFields={[]}
        tables={[table]}
        baseTableId={table.id}
        onReorder={vi.fn()}
        onRemove={vi.fn()}
        onSave={onSave}
        onAdd={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit Amount" }));
    const input = screen.getByLabelText("Display name");
    fireEvent.change(input, { target: { value: "Revenue" } });
    fireEvent.keyDown(input, { key: "Enter", code: "Enter" });
    fireEvent.keyDown(input, { key: "Enter", code: "Enter" });
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    release();
    await waitFor(() =>
      expect(screen.queryByLabelText("Display name")).toBeNull(),
    );
    expect(onSave).toHaveBeenCalledOnce();
  });

  it("repairs a stored count metric that still carries a column", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const stored = {
      ...metric,
      id: "metric-2",
      name: "Orders",
      aggregation: "count",
    } as InsightMetric;
    render(metrics(vi.fn(), onSave, [stored]));
    fireEvent.click(screen.getByRole("button", { name: "Edit Orders" }));
    expect(screen.getByLabelText("Column").hasAttribute("disabled")).toBe(true);
    expect(
      screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
    ).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({
      aggregation: "count",
      columnName: undefined,
    });
  });
});
