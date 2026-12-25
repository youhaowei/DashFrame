import { fieldIdToColumnAlias, metricIdToColumnAlias } from "@dashframe/engine";
import { expect, it, vi } from "vite-plus/test";
import type { ApplicationOperations } from "../host/application";
import type { McpTool } from "./tools";
import { createViewTools } from "./view-tools";

const FIELD = "11111111-1111-4111-8111-111111111111";
const METRIC = "22222222-2222-4222-8222-222222222222";
const CHART = "33333333-3333-4333-8333-333333333333";
const DRAFT = "44444444-4444-4444-8444-444444444444";
const PIVOT = "55555555-5555-4555-8555-555555555555";
const x = fieldIdToColumnAlias(FIELD);
const y = metricIdToColumnAlias(METRIC);
const color = fieldIdToColumnAlias(PIVOT);

const answers = {
  getVisualization: {
    id: CHART,
    name: "Orders",
    insightId: "insight",
    visualizationType: "barY",
    encoding: {
      x: `field:${FIELD}`,
      y: `metric:${METRIC}`,
      color: `field:${PIVOT}`,
    },
  },
  getInsight: {
    source: { sourceType: "dataTable", sourceId: "table" },
    selectedFields: [FIELD, PIVOT],
    metrics: [{ id: METRIC, name: "Orders", aggregation: "count" }],
  },
  fetchData: { status: "ready", dataFrameId: "frame" },
  listDrafts: [],
};

function showChart(
  page: {
    schema: object[];
    rows: object[];
    withheld?: string;
    totalCount?: number;
  },
  overrides: Record<string, unknown> = {},
) {
  const calls: string[] = [];
  const app: ApplicationOperations = {
    async execute(operation) {
      calls.push(operation);
      const known: Record<string, unknown> = { ...answers, ...overrides };
      const answer = known[operation];
      return typeof answer === "function" ? answer() : answer;
    },
    forPrincipal: () => app,
  };
  const readFrame: McpTool["execute"] = async () => ({
    content: [],
    structuredContent: { status: "ready", totalCount: 1, ...page },
  });
  const tool = createViewTools(app, { principal: {} }, readFrame).find(
    ({ name }) => name === "show_chart",
  )!;
  return { calls, run: (args: object) => tool.execute({ ...args }) };
}

const columns = [
  { id: x, name: "Region", type: "string" },
  { id: y, name: "Orders", type: "number" },
  { id: color, name: "Plan", type: "string" },
];
const row = { [x]: "EU", [y]: 3, [color]: "Pro" };

it("draws no chart when a column it uses is held back", async () => {
  const withheld = "Not marked Safe yet: Plan.";
  const page = {
    // A held column stays in the schema, marked, and leaves the rows.
    schema: columns.map((column) =>
      column.id === color ? { ...column, restricted: true } : column,
    ),
    rows: [{ [x]: "EU", [y]: 3 }],
    withheld,
  };
  const narrowed = { ...answers.fetchData, leftOut: true, withheld };
  for (const { run } of [
    showChart(page),
    showChart({ schema: columns, rows: [row] }, { fetchData: narrowed }),
  ]) {
    const { structuredContent } = await run({ visualizationId: CHART });
    expect(structuredContent).toMatchObject({
      status: "unavailable",
      withheld,
    });
    expect(structuredContent).not.toHaveProperty("rows");
  }
});

it("blames a missing column on the chart, not on column review", async () => {
  const { run } = showChart({
    schema: columns.slice(0, 2),
    rows: [{ [x]: "EU", [y]: 3 }],
  });
  const { structuredContent } = await run({ visualizationId: CHART });
  expect(structuredContent).toMatchObject({
    status: "unavailable",
    message: expect.stringContaining("no longer has"),
  });
});

it("never shows published data as a draft that changes the source", async () => {
  const { run, calls } = showChart(
    { schema: columns, rows: [row] },
    {
      listDrafts: [{ draftId: DRAFT }],
      draftPublishReview: {
        diff: {
          directNodes: [
            {
              nodeId: "table",
              kind: "dataTable",
              change: "update",
              proposedDefinition: { fields: [] },
            },
          ],
        },
      },
    },
  );
  const { structuredContent } = await run({
    visualizationId: CHART,
    draftId: DRAFT,
  });
  expect(structuredContent).toMatchObject({ status: "unavailable" });
  expect(calls).not.toContain("fetchData");
});

it("counts a stacked bar as one mark, not one per row", async () => {
  const run = (count: number) =>
    showChart(
      { schema: columns, rows: [row], totalCount: 120 },
      {
        measureFrameDensity: {
          mark: "bar",
          count,
          limit: 100,
          tooDense: count > 100,
        },
      },
    ).run({ visualizationId: CHART });
  expect((await run(60)).structuredContent).toMatchObject({ status: "ready" });
  expect((await run(120)).structuredContent).toMatchObject({
    status: "unavailable",
    message: expect.stringContaining("120 bars"),
  });
});

it("waits for a busy host, and sends only the columns the chart draws", async () => {
  vi.useFakeTimers();
  try {
    const fetchData = vi
      .fn()
      .mockReturnValueOnce({ status: "failed", code: "FETCH_BUSY" })
      .mockReturnValue(answers.fetchData);
    const { run } = showChart(
      {
        schema: [...columns, { id: "extra", name: "Email", type: "string" }],
        rows: [{ ...row, extra: "a@example.com" }],
      },
      { fetchData },
    );
    const shown = run({ visualizationId: CHART });
    await vi.runAllTimersAsync();
    expect((await shown).structuredContent?.rows).toEqual([row]);
  } finally {
    vi.useRealTimers();
  }
});

it("reads nothing from a draft that is not the caller's", async () => {
  const { run, calls } = showChart({ schema: columns, rows: [row] });
  await expect(run({ visualizationId: CHART, draftId: DRAFT })).rejects.toThrow(
    "Draft unavailable",
  );
  expect(calls).toEqual(["listDrafts"]);
});
