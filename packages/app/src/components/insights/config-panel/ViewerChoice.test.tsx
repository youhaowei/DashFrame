import type { DataTable, InsightMetric } from "@dashframe/types";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { MetricsSection } from "./MetricsSection";

const table = {
  id: "table-1",
  name: "Orders",
  fields: [
    { id: "field-1", name: "Amount", columnName: "amount", type: "number" },
    {
      id: "field-3",
      name: "Active users",
      columnName: "activeUsers",
      type: "number",
    },
  ],
} as DataTable;

const metric = {
  id: "metric-1",
  name: "Total amount",
  sourceTable: table.id,
  columnName: "amount",
  aggregation: "sum",
} as InsightMetric;

describe("viewer choices on chips", () => {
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

  it("preserves a measure's aggregation contract when renaming it", async () => {
    const user = userEvent.setup({ delay: null });
    const onEdit = vi.fn();
    render(
      <MetricsSection
        metrics={[{ ...metric, contract: { kind: "non-additive" } }]}
        dataTable={table}
        onReorder={vi.fn()}
        onRemove={vi.fn()}
        onAdd={vi.fn()}
        onEdit={onEdit}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Edit Total amount" }));
    await user.clear(screen.getByLabelText("Name"));
    await user.type(screen.getByLabelText("Name"), "Active users");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(onEdit).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Active users",
          contract: { kind: "non-additive" },
        }),
      ),
    );
  });
});
