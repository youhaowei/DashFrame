import { beforeEach, describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { cmd, type Command, type UUID } from "@dashframe/types";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";

const modules = import.meta.glob("../convex/**/*.ts");
const uuid = () => crypto.randomUUID() as UUID;
const field = (id: UUID) => `field:${id}` as const;
const metric = (id: UUID) => `metric:${id}` as const;

let user: ReturnType<ReturnType<typeof convexTest>["withIdentity"]>;
let ids: Record<
  | "table"
  | "product"
  | "channel"
  | "revenue"
  | "insight"
  | "chart"
  | "other"
  | "dashboard"
  | "chartTile"
  | "otherTile"
  | "note"
  | "heading",
  UUID
>;

const commit = (...commands: Command[]) =>
  user.mutation(api.app.commitBatch, { commands });
const marks = async () =>
  (await user.query(api.app.getDashboard, { id: ids.dashboard }))
    ?.outdatedNotes;
/** The marks by tile, without the token for what each chart shows. */
const outdated = async () =>
  (await marks())?.map(({ noteId, charts }) => ({
    noteId,
    chartItemIds: charts.map(({ itemId }) => itemId),
  }));
/** Confirms the note against the given charts, as the reader saw them. */
const confirm = async (seen: Awaited<ReturnType<typeof marks>>) =>
  user.mutation(api.notes.confirm, {
    dashboardId: ids.dashboard,
    noteId: ids.note,
    charts: seen!.flatMap(({ charts }) => charts),
  });
const setChartTile = (updates: object) =>
  cmd("SetDashboardLayout", {
    dashboardId: ids.dashboard,
    items: [
      {
        id: ids.chartTile,
        type: "visualization",
        visualizationId: ids.chart,
        x: 0,
        y: 0,
        width: 3,
        height: 3,
        ...updates,
      },
      {
        id: ids.note,
        type: "markdown",
        content: "## Summary\nproj-001 leads.",
        x: 6,
        y: 0,
        width: 3,
        height: 3,
      },
    ],
  });
const offer = (runtimeControls: object) =>
  cmd("SetInsightRuntimeControls", {
    id: ids.insight,
    runtimeControls: runtimeControls as never,
  });
const sortTile = (direction: "asc" | "desc") =>
  setChartTile({ overrides: { sorts: [{ field: ids.product, direction }] } });
const addMetric = (id: UUID) =>
  cmd("AddMetric", {
    nodeId: ids.insight,
    metric: {
      id,
      name: "Rows",
      sourceTable: ids.table,
      aggregation: "count",
    },
  });
const encode = (id: UUID, x: UUID, extra = {}) =>
  cmd("SetChartEncoding", {
    id,
    encoding: { x: field(x), y: metric(ids.revenue), ...extra },
  });
const updateNote = (updates: {
  content?: string;
  aboutItemIds?: UUID[] | null;
}) =>
  cmd("UpdateDashboardItem", {
    dashboardId: ids.dashboard,
    itemId: ids.note,
    updates,
  });
const mark = (...chartItemIds: UUID[]) => [{ noteId: ids.note, chartItemIds }];

beforeEach(async () => {
  user = convexTest(schema, modules).withIdentity({
    subject: "user",
    workspaceId: "w",
    principalKind: "user",
    userId: "user",
  });
  ids = {
    table: uuid(),
    product: uuid(),
    channel: uuid(),
    revenue: uuid(),
    insight: uuid(),
    chart: uuid(),
    other: uuid(),
    dashboard: uuid(),
    chartTile: uuid(),
    otherTile: uuid(),
    note: uuid(),
    heading: uuid(),
  };
  const source = uuid();
  const chart = (id: UUID, name: string) =>
    cmd("CreateVisualization", {
      id,
      name,
      insightId: ids.insight,
      visualizationType: "barY",
      spec: { mark: "bar" } as never,
      encoding: { x: field(ids.product), y: metric(ids.revenue) },
    });
  const tile = (id: UUID, x: number, item: object) =>
    cmd("AddDashboardItem", {
      dashboardId: ids.dashboard,
      item: { id, x, y: 0, width: 3, height: 3, ...item } as never,
    });
  await commit(
    cmd("CreateDataSource", { id: source, type: "csv", name: "Files" }),
    cmd("CreateDataTable", {
      id: ids.table,
      dataSourceId: source,
      name: "Revenue",
      table: "revenue.csv",
      fields: (["product", "channel"] as const).map((name) => ({
        id: ids[name],
        name,
        tableId: ids.table,
        columnName: name,
        type: "string",
      })),
    }),
    cmd("CreateInsight", {
      id: ids.insight,
      name: "Revenue",
      source: { sourceType: "dataTable", sourceId: ids.table },
      selectedFields: [ids.product, ids.channel],
      metrics: [
        {
          id: ids.revenue,
          name: "Revenue",
          sourceTable: ids.table,
          aggregation: "count",
        },
      ],
    }),
    chart(ids.chart, "Revenue by product"),
    chart(ids.other, "Orders"),
    cmd("CreateDashboard", { id: ids.dashboard, name: "Sales" }),
    tile(ids.chartTile, 0, {
      type: "visualization",
      visualizationId: ids.chart,
    }),
    tile(ids.otherTile, 3, {
      type: "visualization",
      visualizationId: ids.other,
    }),
    tile(ids.note, 6, {
      type: "markdown",
      content: "## Summary\nproj-001 leads.",
    }),
    tile(ids.heading, 9, { type: "markdown", content: "## Sales" }),
  );
});

describe("marks a note when a chart it is about", () => {
  it.each<[string, () => Command[], () => Command[]]>([
    [
      "compares by another field",
      () => [],
      () => [encode(ids.chart, ids.channel)],
    ],
    [
      "gets a limit on its tile",
      () => [offer({ limit: { min: 1, max: 10 } }), setChartTile({})],
      () => [setChartTile({ overrides: { limit: 1 } })],
    ],
    [
      "is no longer offered the limit its tile uses",
      () => [
        offer({ limit: { min: 1, max: 10 } }),
        setChartTile({ overrides: { limit: 1 } }),
      ],
      () => [offer({ limit: { min: 5, max: 10 } })],
    ],
    [
      "keeps other rows, by the tile's sort under the insight's limit",
      () => [
        offer({ sort: { allowedFieldIds: [ids.product], maxKeys: 1 } }),
        cmd("SetInsightReporting", {
          id: ids.insight,
          reporting: { limit: 1 },
        }),
        sortTile("asc"),
      ],
      () => [sortTile("desc")],
    ],
    [
      "loses its filter to a blank control",
      () => [
        cmd("SetInsightFilter", {
          id: ids.insight,
          filters: [
            { id: "web", field: "channel", operator: "eq", value: "Web" },
          ] as never,
        }),
        offer({
          filters: [
            {
              key: "channel",
              filterId: "web",
              label: "Channel",
              allowClear: true,
            },
          ],
        }),
        setChartTile({}),
      ],
      () => [
        cmd("SetDashboardControls", {
          dashboardId: ids.dashboard,
          controls: [
            { id: uuid(), field: "channel", boundInstances: [ids.chartTile] },
          ],
        }),
      ],
    ],
  ])("%s", async (_name, setUp, change) => {
    for (const command of setUp()) await commit(command);
    const before = await marks();
    if (before) await confirm(before);
    expect(await outdated()).toBeUndefined();
    await commit(...change());
    expect(await outdated()).toEqual(mark(ids.chartTile));
  });

  it("is built on an insight whose filters change", async () => {
    await commit(
      cmd("SetInsightFilter", {
        id: ids.insight,
        filters: [{ field: "channel", operator: "eq", value: "Web" } as never],
      }),
    );
    expect(await outdated()).toEqual(mark(ids.chartTile, ids.otherTile));
  });

  it("draws a metric calculated from one that changes", async () => {
    const [half, quarter] = [uuid(), uuid()];
    const calculated = (id: UUID, name: string, from: UUID) =>
      cmd("AddMetric", {
        nodeId: ids.insight,
        metric: {
          id,
          name,
          sourceTable: ids.table,
          aggregation: "count",
          expression: {
            kind: "binary",
            operator: "divide",
            left: { kind: "measure", measureId: from },
            right: { kind: "constant", value: 2 },
          },
        },
      });
    await commit(
      calculated(half, "Half", ids.revenue),
      calculated(quarter, "Quarter", half),
      updateNote({ aboutItemIds: [ids.chartTile] }),
    );
    await commit(encode(ids.chart, ids.product, { y: metric(quarter) }));
    await confirm(await marks());
    expect(await outdated()).toBeUndefined();

    await commit(
      cmd("UpdateMetric", {
        nodeId: ids.insight,
        metricId: ids.revenue,
        updates: { aggregation: "count_distinct", columnName: "product" },
      }),
    );
    expect(await outdated()).toEqual(mark(ids.chartTile));
  });
});

it.each<[string, () => Command[]]>([
  [
    "a restyle or rename",
    () => [
      cmd("SetChartType", { id: ids.chart, visualizationType: "barX" }),
      cmd("RenameNode", { id: ids.chart, name: "Renamed" }),
      encode(ids.chart, ids.product, { xType: "nominal" }),
    ],
  ],
  ["a metric the charts do not draw", () => [addMetric(uuid())]],
  [
    "switching a tile to a table",
    () => [addMetric(uuid()), setChartTile({ view: "table" })],
  ],
  [
    "a control that its insight does not let change it",
    () => [
      cmd("SetDashboardControls", {
        dashboardId: ids.dashboard,
        controls: [
          { id: uuid(), field: "channel", boundInstances: [ids.chartTile] },
        ],
      }),
    ],
  ],
  [
    "a chart the note is not about",
    () => [
      updateNote({ aboutItemIds: [ids.otherTile] }),
      encode(ids.chart, ids.channel),
    ],
  ],
  [
    "a chart change that rewrites the note too",
    () => [
      encode(ids.chart, ids.channel),
      updateNote({ content: "Web leads." }),
    ],
  ],
])("does not mark a note for %s", async (_name, commands) => {
  await commit(...commands());
  expect(await outdated()).toBeUndefined();
});

it("clears the mark when the chart is put back, the note is rewritten, or a person confirms it", async () => {
  await commit(encode(ids.chart, ids.channel));
  await commit(encode(ids.chart, ids.product));
  expect(await outdated()).toBeUndefined();

  await commit(encode(ids.chart, ids.channel));
  await commit(updateNote({ content: "Web leads." }));
  expect(await outdated()).toBeUndefined();

  await commit(encode(ids.chart, ids.product), encode(ids.other, ids.channel));
  const [{ charts }] = (await marks())!;
  await confirm([
    {
      noteId: ids.note,
      charts: charts.filter(({ itemId }) => itemId === ids.chartTile),
    },
  ]);
  // Only the chart the person was shown is cleared.
  expect(await outdated()).toEqual(mark(ids.otherTile));
});

it("reports the note in draft review and marks it on publish, without conflicting with another draft of the dashboard", async () => {
  const chartDraft = await user.mutation(api.app.draftBatch, {
    commands: [encode(ids.chart, ids.channel)],
  });
  const layoutDraft = await user.mutation(api.app.draftBatch, {
    commands: [updateNote({ aboutItemIds: [ids.chartTile] })],
  });
  const review = await user.query(api.app.draftPublishReview, {
    draftId: chartDraft.draftId,
  });
  expect(review.diff.outdatedNotes).toEqual([
    {
      dashboardId: ids.dashboard,
      dashboardName: "Sales",
      noteId: ids.note,
      content: "## Summary\nproj-001 leads.",
      chartNames: ["Revenue by product"],
    },
  ]);
  expect(await outdated()).toBeUndefined();

  await user.mutation(api.app.publishDraft, { draftId: chartDraft.draftId });
  expect(await outdated()).toEqual(mark(ids.chartTile));
  await user.mutation(api.app.publishDraft, { draftId: layoutDraft.draftId });
  expect(await outdated()).toEqual(mark(ids.chartTile));
});

it("does not warn in draft review when the draft puts an outdated chart back", async () => {
  await commit(encode(ids.chart, ids.channel));
  const { draftId } = await user.mutation(api.app.draftBatch, {
    commands: [encode(ids.chart, ids.product)],
  });
  const review = await user.query(api.app.draftPublishReview, { draftId });
  expect(review.diff.outdatedNotes ?? []).toEqual([]);
  await user.mutation(api.app.publishDraft, { draftId });
  expect(await outdated()).toBeUndefined();
});

it("keeps the mark when the chart changes again before a person's confirmation arrives", async () => {
  await commit(encode(ids.chart, ids.channel));
  const seen = await marks();
  await commit(encode(ids.chart, ids.channel, { color: field(ids.product) }));
  await confirm(seen);
  expect(await outdated()).toEqual(mark(ids.chartTile));
  await confirm(await marks());
  expect(await outdated()).toBeUndefined();
});
