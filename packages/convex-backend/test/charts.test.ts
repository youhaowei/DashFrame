import { cmd, type Command } from "@dashframe/types";
import { convexTest } from "convex-test";
import { expect, it } from "vitest";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";
import { listAll } from "./listAll";

const modules = import.meta.glob("../convex/**/*.ts");
const id = () => crypto.randomUUID();

async function setup() {
  const t = convexTest(schema, modules);
  const account = (userId: string) =>
    t.withIdentity({
      subject: userId,
      userId,
      workspaceId: "w",
      principalKind: "user",
    });
  const owner = account("alice");
  const commit = (...commands: Command[]) =>
    owner.mutation(api.app.commitBatch, { commands });
  const sourceId = id(),
    tableId = id(),
    reportId = id(),
    fieldId = id();
  await commit(
    cmd("CreateDataSource", { id: sourceId, type: "csv", name: "Sales" }),
    cmd("CreateDataTable", {
      id: tableId,
      dataSourceId: sourceId,
      table: "sales.csv",
      name: "Sales",
    }),
    cmd("AddField", {
      nodeId: tableId,
      field: {
        id: fieldId,
        tableId,
        name: "Region",
        type: "string",
        columnName: "region",
      },
    }),
    cmd("CreateDashboard", { id: reportId, name: "Weekly" }),
  );
  const start = () =>
    owner.mutation(api.charts.start, { reportId, tableId, name: "Sales" });
  return {
    t,
    owner,
    other: account("bob"),
    start,
    commit,
    reportId,
    sourceId,
    tableId,
    fieldId,
  };
}

it("recovers the committed version and rejects a stale discard and an unversioned delete", async () => {
  const { owner, commit, start, reportId, tableId, fieldId } = await setup();
  await expect(
    owner.mutation(api.charts.start, { reportId: id(), tableId, name: "lost" }),
  ).rejects.toThrow();
  const chart = await start();
  const before = await listAll(owner, api.app.listInsights, {});
  expect(before).toMatchObject([
    {
      id: chart.insightId,
      unfinishedChart: { reportId, chartId: chart.chartId, revision: 1 },
    },
  ]);
  await commit(
    cmd("SelectFields", { id: chart.insightId, fieldIds: [fieldId] }),
  );
  await expect(
    owner.mutation(api.charts.discard, { ...chart, revision: 1 }),
  ).rejects.toThrow("Chart changed");
  await expect(
    commit(cmd("DeleteNode", { id: chart.insightId, ifUnused: true })),
  ).rejects.toThrow("revision");
  await expect(commit(cmd("DeleteNode", { id: reportId }))).rejects.toThrow(
    "unfinished_charts",
  );
  expect(await listAll(owner, api.app.listInsights, {})).toMatchObject([
    { selectedFields: [fieldId], unfinishedChart: { revision: 2 } },
  ]);
  await owner.mutation(api.charts.discard, { ...chart, revision: 2 });
  expect(await listAll(owner, api.app.listInsights, {})).toEqual([]);
});

it("keeps unfinished work private on direct, graph, host and recovery paths", async () => {
  const { t, other, start, reportId, owner } = await setup();
  const chart = await start();
  const { insightId } = chart;
  const commands = [cmd("RenameNode", { id: insightId, name: "changed" })];
  expect(await listAll(other, api.app.listInsights, {})).toEqual([]);
  expect(await other.query(api.app.getInsight, { id: insightId })).toBeNull();
  expect(
    await t.query(internal.host.getInsight, {
      workspaceId: "w",
      id: insightId,
      principal: { kind: "user", userId: "bob" },
    }),
  ).toBeNull();
  await expect(
    other.mutation(api.app.commitBatch, { commands }),
  ).rejects.toThrow("unavailable");
  await expect(
    other.mutation(api.app.draftBatch, { commands }),
  ).rejects.toThrow("unavailable");
  await expect(
    other.mutation(api.charts.land, { ...chart, revision: 1, commands: [] }),
  ).rejects.toThrow("unavailable");
  await expect(
    other.mutation(api.charts.discard, { ...chart, revision: 1 }),
  ).rejects.toThrow("unavailable");
  await other.mutation(api.charts.retireUnowned, { reportId });
  expect(await listAll(owner, api.app.listInsights, {})).toMatchObject([
    { id: insightId, unfinishedChart: { revision: 1 } },
  ]);
});

it("protects hidden dependencies during unused cleanup without blocking an explicit delete", async () => {
  const { owner, other, commit, start, sourceId, tableId } = await setup();
  const chart = await start();
  const remove = (id: string, ifUnused: boolean) =>
    other.mutation(api.app.commitBatch, {
      commands: [cmd("DeleteNode", { id, ifUnused })],
    });
  expect((await remove(tableId, true)).results[0]?.value).toMatchObject({
    kept: { id: tableId },
    usedBy: [],
  });
  const upstream = id();
  await commit(
    cmd("CreateInsight", {
      id: upstream,
      name: "Upstream",
      source: { sourceType: "dataTable", sourceId: tableId },
      selectedFields: [],
    }),
    cmd("SetInsightSource", {
      id: chart.insightId,
      source: { sourceType: "insight", sourceId: upstream },
    }),
  );
  expect((await remove(upstream, true)).results[0]?.value).toMatchObject({
    kept: { id: upstream },
    usedBy: [],
  });
  expect((await remove(upstream, false)).results[0]?.value).toMatchObject({
    deleted: { id: upstream },
    orphanedNodes: [],
  });
  const second = await start();
  expect((await remove(sourceId, false)).results[0]?.value).toMatchObject({
    deleted: { id: sourceId },
    orphanedNodes: [],
  });
  await owner.mutation(api.charts.discard, { ...second, revision: 1 });
  await owner.mutation(api.charts.discard, { ...chart, revision: 2 });
  expect(await listAll(owner, api.app.listInsights, {})).toEqual([]);
});

it("discards recovery even when a downstream insight keeps the definition alive", async () => {
  const { owner, commit, start } = await setup();
  const chart = await start();
  await commit(
    cmd("CreateInsight", {
      id: id(),
      name: "Summary",
      source: { sourceType: "insight", sourceId: chart.insightId },
      selectedFields: [],
    }),
  );
  const discard = () =>
    owner.mutation(api.charts.discard, { ...chart, revision: 1 });
  await discard();
  expect(
    await owner.query(api.app.getInsight, { id: chart.insightId }),
  ).toMatchObject({ name: "Sales" });
  expect(
    (await listAll(owner, api.app.listInsights, {})).map(
      (row) => row.unfinishedChart,
    ),
  ).toEqual([undefined, undefined]);
  await expect(discard()).rejects.toThrow("unavailable");
});

it.each(["report deletion", "ownerless cleanup"] as const)(
  "protects saved work, dependents and source data during %s",
  checkRetirement,
);

async function checkRetirement(mode: "report deletion" | "ownerless cleanup") {
  const { t, owner, other, commit, start, reportId, tableId } = await setup();
  const stale = await start(),
    withSourceFrame = await start(),
    referenced = await start(),
    saved = await start();
  // Another report's unfinished dependent must keep its own mark.
  const mineReport = mode === "report deletion" ? id() : reportId;
  if (mineReport !== reportId)
    await commit(cmd("CreateDashboard", { id: mineReport, name: "Other" }));
  const mine = await owner.mutation(api.charts.start, {
    reportId: mineReport,
    tableId,
    name: "Mine",
  });
  const ordinary = id(),
    frameId = id(),
    unusedFrame = id();
  await commit(
    cmd("SetInsightSource", {
      id: mine.insightId,
      source: { sourceType: "insight", sourceId: referenced.insightId },
    }),
  );
  await commit(
    cmd("CreateInsight", {
      id: ordinary,
      name: "Standalone",
      source: { sourceType: "dataTable", sourceId: tableId },
      selectedFields: [],
    }),
  );
  await t.run(async (ctx) => {
    for (const chart of mode === "report deletion"
      ? [saved]
      : [stale, saved, referenced, withSourceFrame]) {
      const row = await ctx.db
        .query("insights")
        .withIndex("by_workspaceId_and_id", (q) =>
          q.eq("workspaceId", "w").eq("id", chart.insightId),
        )
        .unique();
      await ctx.db.patch(row!._id, {
        newChart: { reportId, chartId: chart.chartId },
        dataFrameId: chart === saved ? frameId : undefined,
      });
    }
    // Even a historical source frame associated with a legacy insight is
    // source data, including after the table has advanced to another frame.
    await ctx.db.insert("dataFrames", {
      workspaceId: "w",
      id: frameId,
      name: "Sales",
      revision: 1,
      createdAt: 1,
      definitionId: tableId,
      insightId: withSourceFrame.insightId,
      storage: { type: "file", key: frameId },
    });
    await ctx.db.insert("dataFrames", {
      workspaceId: "w",
      id: unusedFrame,
      name: "Unused",
      revision: 1,
      createdAt: 1,
      insightId: stale.insightId,
      storage: { type: "file", key: unusedFrame },
    });
    await ctx.db.insert("visualizations", {
      workspaceId: "w",
      id: id(),
      createdAt: 1,
      revision: 1,
      name: "Chart",
      insightId: saved.insightId,
      chartType: "barY",
    });
  });
  await expect(
    t.mutation(api.charts.retireUnowned, { reportId }),
  ).rejects.toThrow("Authentication");
  expect(await t.run((ctx) => ctx.db.query("insights").collect())).toHaveLength(
    6,
  );
  if (mode === "report deletion") {
    const commands = [cmd("DeleteNode", { id: reportId })];
    await expect(
      owner.mutation(api.app.commitBatch, { commands }),
    ).rejects.toThrow("unfinished_charts");
    // A failed retained-row write must roll back the report, pruned frame
    // and cleanup job together, even after processing other marks.
    const tombstone = await t.run((ctx) =>
      ctx.db.insert("resourceTombstones", {
        workspaceId: "w",
        kind: "frame",
        resourceId: frameId,
      }),
    );
    await expect(
      other.mutation(api.app.commitBatch, { commands }),
    ).rejects.toThrow("retired for cleanup");
    expect(
      await owner.query(api.app.getDashboard, { id: reportId }),
    ).not.toBeNull();
    expect(
      await t.run((ctx) => ctx.db.query("dataFrames").collect()),
    ).toHaveLength(2);
    expect(await t.run((ctx) => ctx.db.query("cleanupJobs").collect())).toEqual(
      [],
    );
    await t.run((ctx) => ctx.db.delete(tombstone));
    await other.mutation(api.app.commitBatch, { commands });
    expect(
      await owner.query(api.app.getDashboard, { id: reportId }),
    ).toBeNull();
  } else {
    for (let n = 0; n < 4; n++)
      expect(await owner.mutation(api.charts.retireUnowned, { reportId })).toBe(
        n < 3,
      );
  }
  const rows = await t.run((ctx) => ctx.db.query("insights").collect());
  expect(rows.map((row) => row.id)).toEqual([
    withSourceFrame.insightId,
    referenced.insightId,
    saved.insightId,
    mine.insightId,
    ordinary,
  ]);
  expect(rows[0]?.newChart).toBeUndefined();
  expect(rows[1]?.newChart).toBeUndefined();
  expect(
    await t.run((ctx) => ctx.db.query("dataFrames").unique()),
  ).toMatchObject({ id: frameId, definitionId: tableId });
  expect(
    await t.run((ctx) => ctx.db.query("cleanupJobs").unique()),
  ).toMatchObject({ resourceId: unusedFrame, state: "pending" });
  expect(rows[2]?.newChart).toBeUndefined();
  expect(rows[3]?.newChart?.owner).toBe("user:alice");
  expect(await listAll(owner, api.app.listVisualizations, {})).toHaveLength(1);
  expect(
    await owner.query(api.app.getDataTable, { id: tableId }),
  ).toMatchObject({ name: "Sales" });
}

it("promotes the chart and tile atomically, and a stale discard cannot delete the saved chart", async () => {
  const { owner, commit, start, reportId, fieldId, tableId } = await setup();
  const chart = await start();
  const { insightId, chartId } = chart;
  const noteId = id();
  await commit(
    cmd("SelectFields", { id: insightId, fieldIds: [fieldId] }),
    cmd("SetInsightMetrics", {
      id: insightId,
      metrics: [
        { id: id(), name: "Count", sourceTable: tableId, aggregation: "count" },
      ],
    }),
    cmd("AddDashboardItem", {
      dashboardId: reportId,
      item: { id: noteId, type: "markdown", x: 6, y: 6, width: 4, height: 3 },
    }),
  );
  const moveNote = (updates: { x?: number; y?: number }) =>
    cmd("UpdateDashboardItem", {
      dashboardId: reportId,
      itemId: noteId,
      updates,
    });
  const [create, add] = [
    cmd("CreateVisualization", {
      id: chartId,
      name: "Count",
      insightId,
      visualizationType: "barY",
      encoding: {},
      spec: {},
    }),
    cmd("AddDashboardItem", {
      dashboardId: reportId,
      item: {
        id: id(),
        type: "visualization",
        visualizationId: chartId,
        x: 0,
        y: 0,
        width: 6,
        height: 6,
      },
    }),
  ];
  // The other tiles may only be saved at the rows they are drawn.
  await expect(
    owner.mutation(api.charts.land, {
      ...chart,
      revision: 2,
      commands: [create, moveNote({ x: 0 }), add],
    }),
  ).rejects.toThrow("Invalid chart placement");
  const commands = [create, moveNote({ y: 0 }), add];
  await expect(commit(...commands)).rejects.toThrow("Finish the chart");
  await owner.mutation(api.charts.land, { ...chart, revision: 2, commands });
  await expect(
    owner.mutation(api.charts.discard, { ...chart, revision: 2 }),
  ).rejects.toThrow("unavailable");
  expect(
    (await listAll(owner, api.app.listInsights, {}))[0]?.unfinishedChart,
  ).toBeUndefined();
  expect(
    await owner.query(api.app.getDashboard, { id: reportId }),
  ).toMatchObject({
    items: [{ id: noteId, y: 0 }, { visualizationId: chartId }],
  });
});
