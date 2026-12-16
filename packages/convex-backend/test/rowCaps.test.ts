import { beforeEach, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { COMMAND_PATHS } from "@dashframe/types";
import schema from "../convex/schema";
import { api, internal } from "../convex/_generated/api";
import { listAll } from "./listAll";
import {
  scanWorkspaceReferenceRows,
  WORKSPACE_REFERENCE_TABLES,
} from "../convex/cleanup";
import { referencedFrameIds } from "../convex/frameRetention";
import {
  RESOURCE_REFERENCE_SCAN_CAP_CODE,
  resourceReferenceScanCapPayload,
} from "../convex/model";

const modules = import.meta.glob("../convex/**/*.ts");
const makeTest = () => convexTest(schema, modules);

let t: ReturnType<typeof makeTest>;

beforeEach(() => {
  t = makeTest();
});

const user = () =>
  t.withIdentity({
    subject: "u",
    workspaceId: "w",
    principalKind: "user",
    userId: "u",
  });

it("serves draft-less indexed reads without loading unrelated artifact tables", async () => {
  const sourceId = crypto.randomUUID();
  const insightId = crypto.randomUUID();
  const insightFrameId = crypto.randomUUID();
  await t.run(async (ctx) => {
    await ctx.db.insert("dataSources", {
      workspaceId: "w",
      id: sourceId,
      revision: 1,
      name: "Source",
      createdAt: Date.now(),
      kind: "csv",
    });
    await ctx.db.insert("dataFrames", {
      workspaceId: "w",
      id: insightFrameId,
      revision: 1,
      name: "Current insight frame",
      createdAt: Date.now(),
      insightId,
      storage: { type: "file", key: insightFrameId },
      fieldIds: [],
      analysis: { currentInsightResult: true },
    });
    for (let index = 0; index < 1000; index++) {
      const id = crypto.randomUUID();
      await ctx.db.insert("dataFrames", {
        workspaceId: "w",
        id,
        revision: 1,
        name: "Unrelated frame",
        createdAt: index,
        storage: { type: "file", key: id },
        fieldIds: [],
      });
    }
  });

  expect(await listAll(user(), api.app.listDataSources, {})).toHaveLength(1);
  expect(
    (await user().query(api.app.getDataSourceByType, { type: "csv" }))?.id,
  ).toBe(sourceId);
  expect(
    (await user().query(api.app.getDataFrameByInsight, { insightId }))?.id,
  ).toBe(insightFrameId);
}, 15_000);

it.each([
  { table: "retiredTable", cursor: "obsolete" },
  { table: "dataSources", cursor: null, smallPage: true },
])("resumes normal cleanup after a saved $table scan", async (scan) => {
  const workspaceId = "w",
    cleanupId = crypto.randomUUID();
  await t.run(async (ctx) => {
    // More than two three-row retries, but well within one normal page.
    for (let i = 0; i < 10; i++)
      await ctx.db.insert("dataSources", {
        workspaceId,
        id: crypto.randomUUID(),
        name: "Source",
        revision: 1,
        createdAt: i,
      });
    await ctx.db.insert("cleanupJobs", {
      workspaceId,
      cleanupId,
      scan,
      kind: "secret",
      resourceId: `secret:${crypto.randomUUID()}`,
      state: "pending",
      claimToken: null,
      createdAt: Date.now(),
    });
  });
  const claim = () =>
    t.mutation(internal.host.claimCleanup, { workspaceId, cleanupId });
  expect(await claim()).toBeNull();
  expect(await claim()).toMatchObject({ cleanupId });
});

it("protects late log entries and invalidates a scan on a concurrent reference write", async () => {
  const cleanupId = crypto.randomUUID();
  const lateRef = `secret:${crypto.randomUUID()}`;
  const secretRef = `secret:${crypto.randomUUID()}`;
  await t.run(async (ctx) => {
    for (let sequence = 0; sequence < 1001; sequence++)
      await ctx.db.insert("draftLog", {
        workspaceId: "w",
        draftId: `draft-${String(sequence).padStart(4, "0")}`,
        sequence,
        command: {
          path: COMMAND_PATHS.CreateDataSource,
          args: {
            id: crypto.randomUUID(),
            name: "Draft source",
            ...(sequence === 1000 ? { apiKey: lateRef } : {}),
            type: "csv",
          },
        },
      });
    for (const resourceId of [secretRef, lateRef])
      await ctx.db.insert("cleanupJobs", {
        workspaceId: "w",
        cleanupId: resourceId === secretRef ? cleanupId : "late",
        kind: "secret",
        resourceId,
        state: "pending",
        claimToken: null,
        createdAt: Date.now(),
      });
  });
  const claim = (id: string) =>
    t.mutation(internal.host.claimCleanup, { workspaceId: "w", cleanupId: id });
  expect(await claim(cleanupId)).toBeNull();
  // dataSources has already been scanned. A new reference must invalidate
  // that result, even while draftLog still has several pages to go.
  const id = crypto.randomUUID();
  const write = (workspaceId: string) =>
    t.mutation(internal.host.commitBatch, {
      workspaceId,
      principal: { kind: "user", userId: "u" },
      commands: [
        {
          path: COMMAND_PATHS.CreateDataSource,
          args: { id, name: "Live", type: "http", apiKey: secretRef },
        },
      ],
    });
  await write("w");
  await write("other");
  for (let pass = 0; pass < 8; pass++) {
    expect(await claim(cleanupId)).toBeNull();
    expect(await claim("late")).toBeNull();
  }
  await user().mutation(api.app.commitBatch, {
    commands: [{ path: COMMAND_PATHS.DeleteNode, args: { id } }],
  });
  let result = null;
  for (let pass = 0; pass < 8 && !result; pass++)
    result = await claim(cleanupId);
  expect(result?.resourceId).toBe(secretRef);

  // Synchronous frame pruning still fails closed when it cannot read all rows.
  const capPayload = {
    code: RESOURCE_REFERENCE_SCAN_CAP_CODE,
    table: "draftLog",
    message:
      "resource reference scan cap exceeded for draftLog; frame pruning deferred",
  };
  const thrown = async (run: Promise<unknown>) => {
    try {
      await run;
    } catch (error) {
      return error;
    }
    throw new Error("expected the scan cap to be exceeded");
  };
  expect(
    resourceReferenceScanCapPayload(
      await thrown(t.run((ctx) => referencedFrameIds(ctx, "w"))),
    ),
  ).toEqual(capPayload);
}, 15_000);

it("scans every reference table but the frames themselves before pruning", async () => {
  const scannedTables = await t.run(async (ctx) =>
    (await scanWorkspaceReferenceRows(ctx, "w")).map(({ table }) => table),
  );

  expect(scannedTables).toEqual(
    WORKSPACE_REFERENCE_TABLES.filter((table) => table !== "dataFrames"),
  );
  expect(scannedTables).toHaveLength(10);
});

// The command engine loads rows on demand, so frame history the workspace has
// accumulated never enters a commit, draft, preview, or publish transaction.
it("runs commits, drafts, review, and publish with more than 1000 frames present", async () => {
  const sourceId = crypto.randomUUID();
  await t.run(async (ctx) => {
    await ctx.db.insert("dataSources", {
      workspaceId: "w",
      id: sourceId,
      revision: 1,
      name: "Source",
      createdAt: Date.now(),
      kind: "csv",
      config: {},
    });
    for (let index = 0; index < 1001; index++) {
      const id = crypto.randomUUID();
      await ctx.db.insert("dataFrames", {
        workspaceId: "w",
        id,
        revision: 1,
        name: "Historical frame",
        createdAt: index,
        storage: { type: "file", key: id },
        fieldIds: [],
      });
    }
  });
  await user().mutation(api.app.commitBatch, {
    commands: [
      {
        path: COMMAND_PATHS.RenameNode,
        args: { id: sourceId, name: "Renamed" },
      },
    ],
  });
  expect(
    (await user().query(api.app.getDataSource, { id: sourceId }))?.name,
  ).toBe("Renamed");
  const { draftId } = await user().mutation(api.app.draftBatch, {
    commands: [
      {
        path: COMMAND_PATHS.RenameNode,
        args: { id: sourceId, name: "Drafted" },
      },
    ],
  });
  expect(
    (await user().query(api.app.getDataSource, { id: sourceId, draftId }))
      ?.name,
  ).toBe("Drafted");
  expect(
    await listAll(user(), api.app.listDataSources, { draftId }),
  ).toHaveLength(1);
  const review = await user().query(api.app.draftPublishReview, { draftId });
  expect(review.diff.directNodes).toHaveLength(1);
  expect(review.publishBlocked).toBe(false);
  await user().mutation(api.app.publishDraft, { draftId });
  expect(
    (await user().query(api.app.getDataSource, { id: sourceId }))?.name,
  ).toBe("Drafted");
  // The list surface pages through the same frames instead of refusing.
  expect(await listAll(user(), api.app.listDataFrames, {}, 400)).toHaveLength(
    1001,
  );
}, 30_000);

it("deletes a data source's own frames through their index without touching the rest", async () => {
  const sourceId = crypto.randomUUID(),
    tableId = crypto.randomUUID(),
    ownFrameId = crypto.randomUUID();
  await t.run(async (ctx) => {
    await ctx.db.insert("dataSources", {
      workspaceId: "w",
      id: sourceId,
      revision: 1,
      name: "Source",
      createdAt: Date.now(),
      kind: "csv",
      config: {},
    });
    await ctx.db.insert("dataTables", {
      workspaceId: "w",
      id: tableId,
      revision: 1,
      name: "Table",
      createdAt: Date.now(),
      dataSourceId: sourceId,
      table: "t",
      fields: [],
      metrics: [],
      dataFrameId: ownFrameId,
    });
    await ctx.db.insert("dataFrames", {
      workspaceId: "w",
      id: ownFrameId,
      revision: 1,
      name: "Own frame",
      createdAt: Date.now(),
      sourceId,
      definitionId: tableId,
      storage: { type: "file", key: ownFrameId },
      fieldIds: [],
    });
    for (let index = 0; index < 1001; index++) {
      const id = crypto.randomUUID();
      await ctx.db.insert("dataFrames", {
        workspaceId: "w",
        id,
        revision: 1,
        name: "Unrelated frame",
        createdAt: index,
        storage: { type: "file", key: id },
        fieldIds: [],
      });
    }
  });
  await user().mutation(api.app.commitBatch, {
    commands: [{ path: COMMAND_PATHS.DeleteNode, args: { id: sourceId } }],
  });
  const remaining = await t.run((ctx) =>
    ctx.db
      .query("dataFrames")
      .withIndex("by_workspaceId_and_id", (q) => q.eq("workspaceId", "w"))
      .take(5000),
  );
  expect(remaining).toHaveLength(1001);
  expect(remaining.some((row) => row.id === ownFrameId)).toBe(false);
  expect(await user().query(api.app.getDataTable, { id: tableId })).toBeNull();
}, 30_000);

// A workspace-size refusal raised while a preview runs a command is the same
// refusal the whole-graph load used to raise up front: it must surface as the
// query's error, not be recorded against the command as if the draft were wrong.
it("lets a scan cap refusal through preview instead of blaming the command", async () => {
  const sourceId = crypto.randomUUID(),
    tableId = crypto.randomUUID(),
    vizId = crypto.randomUUID();
  await user().mutation(api.app.commitBatch, {
    commands: [
      {
        path: COMMAND_PATHS.CreateDataSource,
        args: { id: sourceId, name: "S", type: "csv" },
      },
      {
        path: COMMAND_PATHS.CreateDataTable,
        args: { id: tableId, dataSourceId: sourceId, name: "T", table: "t" },
      },
    ],
  });
  await t.run(async (ctx) => {
    for (let index = 0; index < 1001; index++)
      await ctx.db.insert("insights", {
        workspaceId: "w",
        id: crypto.randomUUID(),
        revision: 1,
        name: `Insight ${index}`,
        createdAt: index,
        definition: {
          source: { sourceType: "dataTable", sourceId: tableId },
          selectedFields: [],
          metrics: [],
          filters: [],
          sorts: [],
          joins: [],
        },
        createdBy: { kind: "user" },
      });
    await ctx.db.insert("visualizations", {
      workspaceId: "w",
      id: vizId,
      revision: 1,
      name: "Viz",
      createdAt: 0,
      insightId: crypto.randomUUID(),
      chartType: "barY",
      encoding: {},
      options: {},
      createdBy: { kind: "user" },
    });
  });
  await expect(
    user().query(api.app.previewDiff, {
      commands: [{ path: COMMAND_PATHS.DeleteNode, args: { id: vizId } }],
    }),
  ).rejects.toThrow("Workspace exceeds 1000 insights");
}, 30_000);
