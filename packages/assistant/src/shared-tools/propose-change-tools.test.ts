import type {
  Command,
  DataTable,
  Insight,
  Visualization,
} from "@dashframe/types";
import { describe, expect, it, vi } from "vite-plus/test";
import type { SharedToolPort } from "./contract";
import { PROPOSE_CHANGE_TOOLS } from "./propose-change-tools";

const REGION = "11111111-1111-4111-8111-111111111111";
const REVENUE = "22222222-2222-4222-8222-222222222222";
const TOTAL = "33333333-3333-4333-8333-333333333333";

const TABLE = {
  id: "table-1",
  name: "Orders",
  dataSourceId: "source-1",
  table: "orders",
  fields: [
    {
      id: REGION,
      name: "Region",
      columnName: "region",
      tableId: "table-1",
      type: "string",
    },
    {
      id: REVENUE,
      name: "Revenue",
      columnName: "revenue",
      tableId: "table-1",
      type: "number",
    },
  ],
  metrics: [],
  createdAt: 1,
} as unknown as DataTable;
const INSIGHT = {
  id: "insight-1",
  name: "Sales",
  source: { sourceType: "dataTable", sourceId: "table-1" },
  selectedFields: [REGION],
  metrics: [
    {
      id: TOTAL,
      name: "Total",
      sourceTable: "table-1",
      aggregation: "sum",
      columnName: "revenue",
    },
  ],
  filters: [{ id: "f1", field: "region", operator: "eq", value: "EU" }],
  createdAt: 1,
} as unknown as Insight;
const CHART = {
  id: "chart-1",
  name: "Sales by region",
  insightId: "insight-1",
  visualizationType: "barY",
  encoding: {
    x: `field:${REGION}`,
    y: `metric:${TOTAL}`,
    color: `field:${REGION}`,
    seriesOrder: ["EU"],
  },
  spec: {},
  createdAt: 1,
} as unknown as Visualization;

function setup() {
  const stageDraft = vi.fn<SharedToolPort["stageDraft"]>(async () => ({
    draftId: "draft-1",
  }));
  const lists = {
    dataSources: [],
    dataTables: [TABLE],
    insights: [INSIGHT],
    visualizations: [CHART],
    dashboards: [],
  };
  const port: SharedToolPort = {
    listConnectors: async () => [],
    list: async (kind) => lists[kind] as never,
    queryRows: vi.fn(),
    stageDraft,
    requestColumnReview: vi.fn(),
  };
  const run = (name: string, input: Record<string, unknown>) =>
    PROPOSE_CHANGE_TOOLS.find((tool) => tool.name === name)!.run(port, input);
  const staged = (): Pick<Command, "path" | "args">[] =>
    stageDraft.mock.calls[0]![0].commands.map(({ path, args }) => ({
      path,
      args,
    })) as Pick<Command, "path" | "args">[];
  return { run, staged, stageDraft };
}

describe("propose_insight_change", () => {
  it("stages only the parts given and keeps the filter's identity", async () => {
    const { run, staged } = setup();
    await expect(
      run("propose_insight_change", {
        insightId: "insight-1",
        filters: [{ field: "region", operator: "eq", value: "US" }],
      }),
    ).resolves.toMatchObject({ draftId: "draft-1", status: "draft" });
    expect(staged()).toEqual([
      {
        path: "setInsightFilter",
        args: {
          id: "insight-1",
          filters: [{ id: "f1", field: "region", operator: "eq", value: "US" }],
        },
      },
    ]);
  });

  it("keeps a metric by id beside a new one, so charts still find it", async () => {
    const { run, staged } = setup();
    const result = await run("propose_insight_change", {
      insightId: "insight-1",
      metrics: [{ id: TOTAL }, { name: "Orders", aggregation: "count" }],
    });
    expect(staged()[0]!.args).toMatchObject({
      metrics: [INSIGHT.metrics![0], { name: "Orders", aggregation: "count" }],
    });
    expect(result).not.toHaveProperty("warnings");
  });

  it("names the charts a removed metric would break", async () => {
    await expect(
      setup().run("propose_insight_change", {
        insightId: "insight-1",
        metrics: [{ name: "Orders", aggregation: "count" }],
      }),
    ).resolves.toMatchObject({
      warnings: [expect.stringContaining("Sales by region")],
    });
  });

  it.each([
    [{}, "Give at least one"],
    [{ selectedFieldIds: ["other"] }, "outside this source"],
    [{ metrics: [{ id: "other" }] }, "an id this Insight lacks"],
    [{ metrics: [{ id: TOTAL, name: "Renamed" }] }, "kept as it is"],
    // Not in the result, so it cannot be sorted by.
    [{ sort: [{ field: "revenue", direction: "asc" }] }, "outside this source"],
  ])("refuses %j", async (change, message) => {
    const { run, stageDraft } = setup();
    await expect(
      run("propose_insight_change", { insightId: "insight-1", ...change }),
    ).rejects.toThrow(message);
    expect(stageDraft).not.toHaveBeenCalled();
  });
});

describe("propose_chart_change", () => {
  it("changes one channel and drops the settings its old field left", async () => {
    const { run, staged } = setup();
    await run("propose_chart_change", {
      visualizationId: "chart-1",
      chartType: "line",
      encoding: { color: "" },
    });
    expect(staged()).toEqual([
      {
        path: "setChartType",
        args: { id: "chart-1", visualizationType: "line" },
      },
      {
        path: "setChartEncoding",
        args: {
          id: "chart-1",
          encoding: { x: `field:${REGION}`, y: `metric:${TOTAL}` },
        },
      },
    ]);
  });

  it("checks a new chart type against the channels it keeps", async () => {
    const { run, stageDraft } = setup();
    await expect(
      run("propose_chart_change", {
        visualizationId: "chart-1",
        chartType: "barX",
      }),
    ).rejects.toThrow("needs a metric on x");
    expect(stageDraft).not.toHaveBeenCalled();
  });
});
