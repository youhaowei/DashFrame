import { nativeMutationMock } from "@/test/native-query-fixture";
/**
 * ChartStarter — an empty chart's canvas.
 *
 * - A suggested chart's card writes its grouping field and metric (and, for a
 *   sorted bar, a largest-first sort) in one batch, the same insight commands
 *   the left pane's pickers send, and reports the chart type it plots.
 * - A column header's menu adds that column as the grouping or a metric.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { mockCommitBatch, pointsState } = vi.hoisted(() => ({
  mockCommitBatch: vi.fn(),
  pointsState: vi.fn(),
}));

vi.mock("convex/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("convex/react")>()),
  useMutation: nativeMutationMock(() => ({ mutateAsync: mockCommitBatch })),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
// Thumbnails query the host; each test says what a card's aggregate found.
vi.mock("@/lib/visualizations/chart-starter-data", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/visualizations/chart-starter-data")
  >()),
  useChartStarterPoints: (
    _insight: unknown,
    suggestion: { key: string },
    revision: string,
  ) => pointsState(suggestion.key, revision),
}));

import { analyzeFrameSample } from "@/lib/visualizations/analyze-frame-sample";
import { suggestChartStarters } from "@/lib/visualizations/chart-starter";
import { metricIdToColumnAlias } from "@dashframe/engine";
import {
  cmd,
  type Command,
  type DataTable,
  type Field,
  type Insight,
  type InsightMetric,
  type UUID,
} from "@dashframe/types";
import {
  buildChartStarterCommands,
  buildColumnActionCommands,
  ChartStarter,
} from "./ChartStarter";

const TABLE_ID = "20000000-0000-4000-8000-000000000000" as UUID;
const INSIGHT_ID = "20000000-0000-4000-8000-0000000000aa" as UUID;

const FIELDS: Field[] = [
  { name: "Category", type: "string" },
  { name: "Sales", type: "number" },
].map((field, index) => ({
  ...field,
  id: `20000000-0000-4000-8000-00000000000${index + 1}` as UUID,
  columnName: field.name,
  tableId: TABLE_ID,
})) as Field[];
const [CATEGORY, SALES] = FIELDS as [Field, Field];

const TABLE = {
  id: TABLE_ID,
  name: "sales_data",
  fields: FIELDS,
  metrics: [],
} as unknown as DataTable;

const INSIGHT = {
  id: INSIGHT_ID,
  name: "sales_data",
  source: { sourceType: "dataTable", sourceId: TABLE_ID },
  selectedFields: [],
  metrics: [],
  createdAt: 0,
} as unknown as Insight;

// The server names result columns by their field alias.
const alias = (field: Field) => `field_${field.id.replace(/-/g, "_")}` as UUID;
const SCHEMA = FIELDS.map((field) => ({
  id: alias(field),
  name: field.name,
  type: field.type,
}));
const ROWS = [
  { [alias(CATEGORY)]: "Electronics", [alias(SALES)]: 1200 },
  { [alias(CATEGORY)]: "Furniture", [alias(SALES)]: 150 },
  { [alias(CATEGORY)]: "Electronics", [alias(SALES)]: 25 },
];
const ANALYSIS = analyzeFrameSample(SCHEMA, ROWS, ROWS.length);

function starter(
  insight: Insight,
  onPickChartType: (type: unknown) => void,
  sourceRevision: string,
  table: DataTable = TABLE,
  suggestions = suggestChartStarters(FIELDS, ANALYSIS, ROWS.length),
) {
  return (
    <ChartStarter
      insight={insight}
      dataTable={table}
      sample={{
        schema: SCHEMA,
        rows: ROWS,
        totalCount: ROWS.length,
        analysis: ANALYSIS,
      }}
      suggestions={suggestions}
      sourceRevision={sourceRevision}
      columnDisplayNames={{
        [alias(CATEGORY)]: "Category",
        [alias(SALES)]: "Sales",
      }}
      onPickChartType={onPickChartType}
    />
  );
}

function renderStarter(insight: Insight = INSIGHT, onPickChartType = vi.fn()) {
  const view = render(starter(insight, onPickChartType, "rev-1"));
  const rerenderAt = (revision: string) =>
    view.rerender(starter(insight, onPickChartType, revision));
  return { onPickChartType, rerenderAt };
}

const withSalesContract = (contract: Record<string, unknown>) =>
  ({
    ...TABLE,
    metrics: [
      {
        id: "20000000-0000-4000-8000-0000000000cc",
        name: "Sales",
        columnName: "Sales",
        aggregation: "sum",
        contract,
      },
    ],
  }) as unknown as DataTable;

async function committed(): Promise<Command[]> {
  await waitFor(() => expect(mockCommitBatch).toHaveBeenCalledTimes(1));
  return (mockCommitBatch.mock.calls[0]![0] as { commands: Command[] })
    .commands;
}

function addedMetric(commands: Command[]): InsightMetric {
  const add = commands.find(
    (command) => (command.args as { metric?: InsightMetric }).metric,
  );
  expect(add).toBeDefined();
  return (add!.args as { metric: InsightMetric }).metric;
}

describe("ChartStarter", () => {
  beforeEach(() => {
    mockCommitBatch.mockReset();
    mockCommitBatch.mockResolvedValue(undefined);
    pointsState.mockReset();
    pointsState.mockReturnValue({ status: "ready", points: [] });
  });

  it("writes a sorted bar's field, metric and sort in one batch", async () => {
    const { onPickChartType } = renderStarter();
    fireEvent.click(
      screen.getByRole("button", { name: "Total Sales by Category" }),
    );

    const commands = await committed();
    const metric = addedMetric(commands);
    expect(metric).toMatchObject({
      name: "Total Sales",
      aggregation: "sum",
      columnName: "Sales",
      sourceTable: TABLE_ID,
    });
    expect(commands).toContainEqual(
      cmd("SelectFields", { id: INSIGHT_ID, fieldIds: [CATEGORY.id] }),
    );
    expect(commands).toContainEqual(
      cmd("SetInsightSort", {
        id: INSIGHT_ID,
        sorts: [{ field: metricIdToColumnAlias(metric.id), direction: "desc" }],
      }),
    );
    expect(onPickChartType).toHaveBeenCalledWith("barX");
  });

  it("saves a line in date order", () => {
    const date = {
      id: "20000000-0000-4000-8000-0000000000d1" as UUID,
      name: "Date",
      columnName: "Date",
      type: "date",
      tableId: TABLE_ID,
    } as Field;
    const commands = buildChartStarterCommands(INSIGHT, TABLE, {
      key: "line-over-time:date:sales",
      rule: "line-over-time",
      chartType: "line",
      group: date,
      aggregation: "sum",
      measure: SALES,
      sortByValue: false,
    });
    expect(commands).toContainEqual(
      cmd("SetInsightSort", {
        id: INSIGHT_ID,
        sorts: [{ field: "Date", direction: "asc" }],
      }),
    );
  });

  it("writes a row-count bar without a sort", async () => {
    const { onPickChartType } = renderStarter();
    fireEvent.click(screen.getByRole("button", { name: "Count by Category" }));

    const commands = await committed();
    expect(addedMetric(commands)).toMatchObject({
      name: "Count",
      aggregation: "count",
      columnName: undefined,
    });
    expect(commands).toContainEqual(
      cmd("SelectFields", { id: INSIGHT_ID, fieldIds: [CATEGORY.id] }),
    );
    const sortPath = cmd("SetInsightSort", { id: INSIGHT_ID, sorts: [] }).path;
    expect(commands.map((command) => command.path)).not.toContain(sortPath);
    expect(onPickChartType).toHaveBeenCalledWith("barY");
  });
});

describe("chart starter metrics", () => {
  it("writes nothing when a ratio column is asked for a total", () => {
    const sales = FIELDS[1]!;
    expect(
      buildColumnActionCommands(
        INSIGHT,
        withSalesContract({ kind: "ratio" }),
        sales,
        "metric",
      ),
    ).toEqual([]);
  });
});
