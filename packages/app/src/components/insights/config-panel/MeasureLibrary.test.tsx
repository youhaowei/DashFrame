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
  ],
} as DataTable;

const revenue = {
  id: "metric-1",
  name: "Revenue",
  sourceTable: table.id,
  columnName: "amount",
  aggregation: "sum",
} as InsightMetric;

function section(props: Partial<Parameters<typeof MetricsSection>[0]> = {}) {
  return (
    <MetricsSection
      metrics={[revenue]}
      dataTable={table}
      onReorder={vi.fn()}
      onRemove={vi.fn()}
      onAdd={vi.fn()}
      onEdit={vi.fn()}
      {...props}
    />
  );
}

describe("measure library in the metric editor", () => {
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

  it("returns focus to the menu trigger when saving to the source fails", async () => {
    const user = userEvent.setup({ delay: null });
    let fail!: (cause: Error) => void;
    const onSaveToSource = vi.fn(
      () =>
        new Promise<void>((_, reject) => {
          fail = reject;
        }),
    );
    render(section({ onSaveToSource }));

    await user.click(screen.getByRole("button", { name: "Edit Revenue" }));
    await user.click(moreActions());
    await user.click(
      await screen.findByRole("menuitem", { name: /Save to source/ }),
    );
    // A browser drops focus from the trigger once it is disabled for the
    // save; jsdom keeps it there, so drop it the way a browser does.
    await waitFor(() =>
      expect(moreActions().hasAttribute("disabled")).toBe(true),
    );
    (document.activeElement as HTMLElement | null)?.blur();
    fail(new Error("write failed"));

    expect(
      await screen.findByText("Failed to save metric to source. Try again."),
    ).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(moreActions()));
  });
});

const moreActions = () =>
  screen.getByRole("button", { name: "More metric actions" });
