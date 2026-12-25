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

/** The same Insight with a second table joined to it. */
const COST = "44444444-4444-4444-8444-444444444444";
const JOINED = {
  table: {
    ...TABLE,
    id: "table-2",
    dataFrameId: "frame-2",
    fields: [
      { ...TABLE.fields[0]!, id: "right-region", tableId: "table-2" },
      {
        ...TABLE.fields[1]!,
        id: COST,
        name: "Cost",
        columnName: "cost",
        tableId: "table-2",
      },
    ],
  } as unknown as DataTable,
  join: {
    type: "left",
    rightTableId: "table-2",
    leftKey: "region",
    rightKey: "region",
  },
};

function setup(insight: object = {}, table = TABLE) {
  const stageDraft = vi.fn<SharedToolPort["stageDraft"]>(async () => ({
    draftId: "draft-1",
  }));
  const lists = {
    dataSources: [],
    dataTables: [table, JOINED.table],
    insights: [{ ...INSIGHT, ...insight }],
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

  it("aggregates a joined column from the table it belongs to", async () => {
    const metrics = [{ name: "Cost", aggregation: "sum", fieldId: COST }];
    const { run, staged } = setup({ joins: [JOINED.join] });
    await run("propose_insight_change", { insightId: "insight-1", metrics });
    expect(staged()[0]!.args).toMatchObject({
      metrics: [{ sourceTable: "table-2", columnName: "cost" }],
    });

    // The second copy would silently read the first one's values.
    await expect(
      setup({ joins: [JOINED.join, JOINED.join] }).run(
        "propose_insight_change",
        {
          insightId: "insight-1",
          metrics: [{ ...metrics[0], fieldId: `${COST}_j1` }],
        },
      ),
    ).rejects.toThrow("joined more than once");
  });

  it("clears the old sort before removing the field it uses", async () => {
    const { run, staged } = setup({
      selectedFields: [REGION, REVENUE],
      sorts: [{ field: "revenue", direction: "asc" }],
    });
    await run("propose_insight_change", {
      insightId: "insight-1",
      selectedFieldIds: [REGION],
      sort: [{ field: "region", direction: "asc" }],
    });
    expect(staged().map(({ path }) => path)).toEqual([
      "setInsightSort",
      "selectFields",
      "setInsightSort",
    ]);
    expect(staged()[0]!.args).toMatchObject({ sorts: [] });
  });

  it("filters on a metric the Insight keeps, not on one it drops", async () => {
    const filters = [
      {
        field: `metric_${TOTAL.replaceAll("-", "_")}`,
        operator: "gt",
        value: 10,
      },
    ];
    const { run, staged } = setup();
    await run("propose_insight_change", {
      insightId: "insight-1",
      // By id, as an agent reads it, or by the alias the query uses.
      filters: [
        { field: TOTAL, operator: "gt", value: 10 },
        { field: REGION, operator: "eq", value: "US" },
        ...filters,
      ],
    });
    expect(staged()[0]!.args).toMatchObject({
      filters: [
        ...filters,
        { id: "f1", field: "region", operator: "eq", value: "US" },
        ...filters,
      ],
    });
    await expect(
      run("propose_insight_change", {
        insightId: "insight-1",
        metrics: [],
        filters,
      }),
    ).rejects.toThrow("outside this source");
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

  it("changes appearance and keeps the rest of the encoding", async () => {
    const { run, staged, stageDraft } = setup();
    await run("propose_chart_change", {
      visualizationId: "chart-1",
      appearance: { legend: "hide" },
    });
    expect(staged()).toEqual([
      {
        path: "setChartEncoding",
        args: {
          id: "chart-1",
          encoding: expect.objectContaining({
            x: `field:${REGION}`,
            y: `metric:${TOTAL}`,
            legend: "hide",
          }),
        },
      },
    ]);
    stageDraft.mockClear();
    for (const appearance of [{ legend: "top" }, { x: "field:other" }])
      await expect(
        run("propose_chart_change", { visualizationId: "chart-1", appearance }),
      ).rejects.toThrow("appearance");
    expect(stageDraft).not.toHaveBeenCalled();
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

  it("groups a date axis, and warns when a chart leaves it ungrouped", async () => {
    const DAY = "55555555-5555-4555-8555-555555555555";
    const table = {
      ...TABLE,
      fields: [
        ...TABLE.fields,
        { ...TABLE.fields[0]!, id: DAY, name: "Day", type: "date" },
      ],
    } as unknown as DataTable;
    const { run, staged, stageDraft } = setup({ selectedFields: [DAY] }, table);
    const encoding = { x: `field:${DAY}`, color: "" };
    await run("propose_chart_change", {
      visualizationId: "chart-1",
      encoding,
      groupDates: "month",
    });
    expect(staged()[0]!.args).toMatchObject({
      encoding: {
        x: encoding.x,
        xTransform: {
          type: "date",
          transform: { kind: "temporal", aggregation: "yearMonth" },
        },
      },
    });
    const ungrouped = { visualizationId: "chart-1", encoding };
    expect(await run("propose_chart_change", ungrouped)).toMatchObject({
      warnings: [expect.stringContaining("groupDates")],
    });
    stageDraft.mockClear();
    await expect(
      run("propose_chart_change", {
        ...ungrouped,
        encoding: { ...encoding, color: encoding.x },
        groupDates: "month",
      }),
    ).rejects.toThrow("a color other than the date itself");
    expect(stageDraft).not.toHaveBeenCalled();
  });
});
