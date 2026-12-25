import type {
  ColumnAnalysis,
  CompiledInsight,
  DataTable,
  Field,
  UUID,
  Visualization,
} from "@dashframe/types";
import { fieldEncoding, metricEncoding } from "@dashframe/types";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@/components/visualizations/AxisSelectField", () => ({
  AxisSelectField: ({
    axis,
    chartType,
    compiledInsight,
    onChange,
    disabled,
  }: {
    axis: "x" | "y";
    chartType: Visualization["visualizationType"];
    compiledInsight: CompiledInsight;
    onChange: (value: string) => void;
    disabled?: boolean;
  }) => (
    <button
      type="button"
      data-chart-type={chartType}
      disabled={disabled}
      onClick={() => onChange(fieldEncoding(compiledInsight.dimensions[0].id))}
    >
      Set {axis.toUpperCase()} encoding
    </button>
  ),
}));

import { ChartEngineProvider } from "@/components/providers/ChartEngineProvider";
import { VisualizationConfigPanel } from "./VisualizationConfigPanel";

const visualizationId = "11111111-1111-4111-8111-111111111111" as UUID;
const insightId = "22222222-2222-4222-8222-222222222222" as UUID;
const tableId = "33333333-3333-4333-8333-333333333333" as UUID;
const fieldId = "44444444-4444-4444-8444-444444444444" as UUID;
const metricId = "55555555-5555-4555-8555-555555555555" as UUID;
const dimensionId = "66666666-6666-4666-8666-666666666666" as UUID;
const fieldAlias = "field_44444444_4444_4444_8444_444444444444";
const dimensionAlias = "field_66666666_6666_4666_8666_666666666666";
const field: Field = {
  id: fieldId,
  tableId,
  name: "Revenue",
  columnName: "revenue",
  type: "number",
};
const table = {
  id: tableId,
  name: "Orders",
  fields: [field],
} as DataTable;
const compiledInsight = {
  id: insightId,
  name: "Revenue by segment",
  dimensions: [field],
  metrics: [],
  filters: [],
  sorts: [],
} as CompiledInsight;
const analysis: ColumnAnalysis[] = [
  {
    columnName: fieldAlias,
    fieldId,
    dataType: "number",
    semantic: "numerical",
    cardinality: 20,
    uniqueness: 1,
    nullCount: 0,
    sampleValues: [10, 20],
    min: 10,
    max: 20,
  },
];
const visualization = {
  id: visualizationId,
  name: "Revenue chart",
  insightId,
  visualizationType: "barY",
  encoding: { y: fieldEncoding(fieldId) },
  createdAt: 0,
} as Visualization;

describe("VisualizationConfigPanel", () => {
  beforeEach(() => {
    vi.stubGlobal("PointerEvent", MouseEvent);
  });

  it("writes a saved visualization encoding through the shared hook", async () => {
    const updateVisualization = vi.fn().mockResolvedValue(undefined);
    const dotVisualization = {
      ...visualization,
      visualizationType: "dot" as const,
    };
    render(
      <VisualizationConfigPanel
        activeChartType="dot"
        availableChartTypes={new Set(["dot"])}
        activeVisualization={dotVisualization}
        compiledInsight={compiledInsight}
        dataTable={table}
        availableFields={[field]}
        availableColumns={[{ name: fieldAlias, type: "number" }]}
        columnDisplayNames={{ [fieldAlias]: "Revenue" }}
        columnAnalysis={analysis}
        updateVisualization={updateVisualization}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Set X encoding" }));
    await waitFor(() =>
      expect(updateVisualization).toHaveBeenCalledWith({
        id: visualizationId,
        updates: {
          encoding: {
            y: fieldEncoding(fieldId),
            x: fieldEncoding(fieldId),
            xType: "quantitative",
          },
        },
      }),
    );
  });

  it("saves an appearance setting, and removes it when set back to auto", async () => {
    const updateVisualization = vi.fn().mockResolvedValue(undefined);
    render(
      <VisualizationConfigPanel
        activeChartType="barY"
        availableChartTypes={new Set(["barY"])}
        activeVisualization={visualization}
        compiledInsight={compiledInsight}
        dataTable={table}
        availableFields={[field]}
        availableColumns={[{ name: fieldAlias, type: "number" }]}
        columnDisplayNames={{ [fieldAlias]: "Revenue" }}
        columnAnalysis={analysis}
        updateVisualization={updateVisualization}
      />,
    );
    const values = within(screen.getByRole("radiogroup", { name: "Values" }));
    // A chart without a color has no legend to set.
    expect(screen.queryByRole("radiogroup", { name: "Legend" })).toBeNull();
    fireEvent.click(values.getByRole("radio", { name: "Hide" }));
    fireEvent.click(values.getByRole("radio", { name: "Auto" }));
    await waitFor(() => expect(updateVisualization).toHaveBeenCalledTimes(2));
    expect(
      updateVisualization.mock.calls.map(([{ updates }]) => updates.encoding),
    ).toEqual([
      { ...visualization.encoding, valueLabels: "hide" },
      visualization.encoding,
    ]);
  });

  it("uses a pending bar orientation when editing an axis before its echo", async () => {
    let resolveTypeChange: (() => void) | undefined;
    const updateVisualization = vi.fn().mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveTypeChange = resolve;
        }),
    );
    const dimension = {
      id: dimensionId,
      tableId,
      name: "Region",
      columnName: "region",
      type: "string" as const,
    };
    const insightWithMetric = {
      ...compiledInsight,
      dimensions: [dimension],
      metrics: [
        {
          id: metricId,
          name: "Total revenue",
          sourceTable: tableId,
          columnName: "revenue",
          aggregation: "sum" as const,
        },
      ],
    };
    const barVisualization = {
      ...visualization,
      encoding: {
        x: fieldEncoding(dimensionId),
        y: metricEncoding(metricId),
      },
    };
    render(
      <VisualizationConfigPanel
        activeChartType="barY"
        availableChartTypes={new Set(["barY", "barX"])}
        activeVisualization={barVisualization}
        compiledInsight={insightWithMetric}
        dataTable={{ ...table, fields: [field, dimension] }}
        availableFields={[field, dimension]}
        availableColumns={[
          { name: fieldAlias, type: "number" },
          { name: dimensionAlias, type: "string" },
        ]}
        columnDisplayNames={{
          [fieldAlias]: "Revenue",
          [dimensionAlias]: "Region",
        }}
        columnAnalysis={[
          ...analysis,
          {
            columnName: dimensionAlias,
            fieldId: dimensionId,
            dataType: "string",
            semantic: "categorical",
            cardinality: 5,
            uniqueness: 0.25,
            nullCount: 0,
            sampleValues: ["APAC", "EMEA"],
          },
        ]}
        updateVisualization={updateVisualization}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Horizontal bar", exact: true }),
    );
    const xPicker = screen.getByRole("button", { name: "Set X encoding" });
    await waitFor(() =>
      expect(xPicker.getAttribute("data-chart-type")).toBe("barX"),
    );

    // The stale rendered barY would offer this dimension for X. The pending
    // barX requires a metric there, so the mutation boundary must reject it.
    fireEvent.click(xPicker);
    expect(updateVisualization).toHaveBeenCalledOnce();
    expect(updateVisualization).toHaveBeenCalledWith({
      id: visualizationId,
      updates: {
        visualizationType: "barX",
        encoding: {
          x: metricEncoding(metricId),
          y: fieldEncoding(dimensionId),
        },
      },
    });

    resolveTypeChange?.();
  });

  it("keeps saved encoding controls disabled until analysis is ready", () => {
    const updateVisualization = vi.fn();
    render(
      <VisualizationConfigPanel
        activeChartType="barY"
        availableChartTypes={new Set(["barY"])}
        activeVisualization={visualization}
        compiledInsight={compiledInsight}
        dataTable={table}
        availableFields={[field]}
        availableColumns={[{ name: fieldAlias, type: "number" }]}
        columnDisplayNames={{ [fieldAlias]: "Revenue" }}
        columnAnalysis={[]}
        updateVisualization={updateVisualization}
      />,
    );

    const xControl = screen.getByRole("button", { name: "Set X encoding" });
    expect(xControl.hasAttribute("disabled")).toBe(true);
    fireEvent.click(xControl);
    expect(updateVisualization).not.toHaveBeenCalled();
    expect(screen.getByText("Loading encoding options…")).toBeTruthy();
  });

  it("updates a saved visualization type without leaving the saved view", async () => {
    const updateVisualization = vi.fn().mockResolvedValue(undefined);
    render(
      <VisualizationConfigPanel
        activeChartType="barY"
        availableChartTypes={new Set(["barY", "line"])}
        activeVisualization={visualization}
        compiledInsight={compiledInsight}
        dataTable={table}
        availableFields={[field]}
        availableColumns={[{ name: fieldAlias, type: "number" }]}
        columnDisplayNames={{ [fieldAlias]: "Revenue" }}
        columnAnalysis={analysis}
        updateVisualization={updateVisualization}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Bar" }));
    expect(updateVisualization).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Line" }));
    await waitFor(() =>
      expect(updateVisualization).toHaveBeenCalledWith({
        id: visualizationId,
        updates: { visualizationType: "line" },
      }),
    );
  });

  it.each([
    ["queries the saved color column the chart draws", true],
    [
      "skips series colors when a viewer's field choice replaced the color",
      false,
    ],
  ])("%s", async (_name, drawn) => {
    const connector = {
      query: vi.fn().mockResolvedValue({ toArray: () => [{ val: "EMEA" }] }),
    };
    render(colorPanel(connector, drawn, [fieldAlias, dimensionAlias]));
    if (drawn) {
      await screen.findByRole("button", { name: "Color for EMEA" });
      expect(connector.query.mock.calls[0]?.[0].sql).toContain(
        `"${dimensionAlias}"`,
      );
    } else {
      expect(
        screen.getByText(/Series colors follow the saved Color field/),
      ).toBeTruthy();
      expect(connector.query).not.toHaveBeenCalled();
    }
  });

  it("waits for the new frame before querying series after a field reset", async () => {
    const connector = {
      query: vi.fn().mockResolvedValue({ toArray: () => [{ val: "EMEA" }] }),
    };
    // Reset: the saved color is drawn again, but the frame still holds the
    // viewer's replacement column.
    const view = render(colorPanel(connector, true, [fieldAlias]));
    expect(connector.query).not.toHaveBeenCalled();
    view.rerender(colorPanel(connector, true, [fieldAlias, dimensionAlias]));
    await screen.findByRole("button", { name: "Color for EMEA" });
    expect(connector.query.mock.calls[0]?.[0].sql).toContain(
      `"${dimensionAlias}"`,
    );
  });
});

function colorPanel(
  connector: { query: ReturnType<typeof vi.fn> },
  drawn: boolean,
  columns: string[],
) {
  const color = fieldEncoding(dimensionId);
  return (
    <ChartEngineProvider connector={connector}>
      <VisualizationConfigPanel
        frameId="frame"
        activeChartType="barY"
        availableChartTypes={new Set(["barY"])}
        activeVisualization={{
          ...visualization,
          encoding: { ...visualization.encoding, color },
        }}
        drawnColor={() => (drawn ? color : fieldEncoding(fieldId))}
        compiledInsight={compiledInsight}
        dataTable={table}
        availableFields={[field]}
        availableColumns={columns.map((name) => ({ name, type: "string" }))}
        columnDisplayNames={{ [fieldAlias]: "Revenue" }}
        columnAnalysis={analysis}
        updateVisualization={vi.fn()}
      />
    </ChartEngineProvider>
  );
}
