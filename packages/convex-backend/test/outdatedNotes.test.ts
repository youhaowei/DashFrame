import { beforeEach, expect, it } from "vitest";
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
