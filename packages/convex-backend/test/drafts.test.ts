import { beforeEach, it, expect } from "vitest";
import { convexTest } from "convex-test";
import schema from "../convex/schema";
import { api, internal } from "../convex/_generated/api";
import { listAll } from "./listAll";
import { cmd } from "@dashframe/types";
const modules = import.meta.glob("../convex/**/*.ts");
const makeTest = () => convexTest(schema, modules);
let t: ReturnType<typeof makeTest>;
const user = (workspaceId = "w", userId = "u") =>
  t.withIdentity({
    subject: userId,
    workspaceId,
    principalKind: "user",
    userId,
  });
const service = (credentialId = "bot") =>
  t.withIdentity({
    subject: credentialId,
    workspaceId: "w",
    principalKind: "service",
    credentialId,
  });
const uuid = () => crypto.randomUUID();
beforeEach(() => {
  t = makeTest();
});
async function seed() {
  const sourceId = uuid(),
    tableId = uuid();
  await user().mutation(api.app.commitBatch, {
    commands: [
      cmd("CreateDataSource", { id: sourceId, type: "csv", name: "Source" }),
      cmd("CreateDataTable", {
        id: tableId,
        dataSourceId: sourceId,
        name: "Table",
        table: "test.csv",
      }),
    ],
  });
  return { sourceId, tableId };
}
const rename = (id: string, name: string) => cmd("RenameNode", { id, name });
async function publication(draftId: string) {
  const review = await user().query(api.app.draftPublishReview, { draftId });
  return {
    draftId,
    expectedCommandCount: review.commandCount,
    expectedLogSignature: review.logSignature,
    expectedRevision: review.revision,
  };
}
it("requires verified workspace principals and observes credential revocation", async () => {
  await expect(listAll(t, api.app.listDataSources, {})).rejects.toThrow();
  await seed();
  expect(await listAll(user("other"), api.app.listDataSources, {})).toEqual([]);
  expect(await listAll(service(), api.app.listDataSources, {})).toHaveLength(1);
  await t.mutation(internal.host.revokeCredential, {
    workspaceId: "w",
    credentialId: "bot",
  });
  await expect(listAll(service(), api.app.listDataSources, {})).rejects.toThrow(
    "revoked",
  );
});
it("isolates draft owners, permits operator review of service drafts, and rejects foreign-user drafts", async () => {
  const { tableId } = await seed();
  const { draftId } = await service().mutation(api.app.draftBatch, {
    commands: [rename(tableId, "Bot")],
  });
  await expect(
    service("other").query(api.app.getDataTable, { id: tableId, draftId }),
  ).rejects.toThrow("Draft unavailable");
  await expect(
    user().mutation(api.app.draftBatch, { draftId, commands: [] }),
  ).rejects.toThrow("Draft unavailable");
  expect(
    (await user().query(api.app.getDataTable, { id: tableId, draftId }))?.name,
  ).toBe("Bot");
  expect(await user().query(api.app.listDrafts, {})).toContainEqual(
    expect.objectContaining({
      draftId,
      commandCount: 1,
      kinds: { renameNode: 1 },
      paths: ["renameNode"],
      title: 'Rename to "Bot"',
      createdBy: "service",
    }),
  );
  const foreign = await user("w", "other").mutation(api.app.draftBatch, {
    commands: [],
  });
  await expect(
    user().query(api.app.draftPublishReview, { draftId: foreign.draftId }),
  ).rejects.toThrow("Draft unavailable");
});

it("keeps review intent lines for sequential edits of one artifact", async () => {
  const { tableId } = await seed();
  const { draftId } = await user().mutation(api.app.draftBatch, {
    commands: [
      rename(tableId, "First name"),
      rename(tableId, "Second name"),
      rename(tableId, "Final name"),
    ],
  });
  const review = await user().query(api.app.draftPublishReview, { draftId });
  expect(review.diff.directNodes[0]?.intent).toEqual([
    {
      command: "RenameNode",
      summary: 'Rename to "First name"',
      commandIndex: 0,
    },
    {
      command: "RenameNode",
      summary: 'Rename to "Second name"',
      commandIndex: 1,
    },
    {
      command: "RenameNode",
      summary: 'Rename to "Final name"',
      commandIndex: 2,
    },
  ]);
});

it("counts visible drafts without hydrating their summaries", async () => {
  await user().mutation(api.app.draftBatch, { commands: [] });
  await service().mutation(api.app.draftBatch, { commands: [] });
  await user("w", "other").mutation(api.app.draftBatch, { commands: [] });

  expect(await user().query(api.app.listDraftCount, {})).toBe(2);
  expect(await service().query(api.app.listDraftCount, {})).toBe(1);
  expect(await user("w", "other").query(api.app.listDraftCount, {})).toBe(2);
});

it("lists only visible drafts when foreign owners exceed the workspace cap", async () => {
  const ownDraftId = uuid();
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("drafts", {
      workspaceId: "w",
      draftId: ownDraftId,
      owner: "user:u",
      revision: 0,
      createdAt: now,
      updatedAt: now,
      commandCount: 0,
    });
    for (let index = 0; index < 1001; index++)
      await ctx.db.insert("drafts", {
        workspaceId: "w",
        draftId: uuid(),
        owner: `user:foreign-${index}`,
        revision: 0,
        createdAt: now,
        updatedAt: now,
        commandCount: 0,
      });
  });

  expect(await user().query(api.app.listDrafts, {})).toEqual([
    expect.objectContaining({ draftId: ownDraftId }),
  ]);
}, 15_000);
it("creates empty drafts for assistant sessions and rejects closed draft reads", async () => {
  const { draftId } = await service().mutation(api.app.draftBatch, {
    commands: [],
  });
  expect(
    (await user().query(api.app.draftPublishReview, { draftId }))
      .publishBlocked,
  ).toBe(true);
  await service().mutation(api.app.discardDraft, { draftId });
  await expect(
    service().query(api.app.getDraftLog, { draftId }),
  ).rejects.toThrow("Draft unavailable");
});
it("rejects a discard confirmed before new steps arrived and keeps them", async () => {
  const { tableId } = await seed();
  const { draftId } = await service().mutation(api.app.draftBatch, {
    commands: [rename(tableId, "First")],
  });
  const seen = await user().query(api.app.draftPublishReview, { draftId });
  await service().mutation(api.app.draftBatch, {
    draftId,
    commands: [rename(tableId, "Second")],
  });
  await expect(
    user().mutation(api.app.discardDraft, {
      draftId,
      expectedCommandCount: seen.commandCount,
    }),
  ).rejects.toThrow("changed since review");
  await expect(
    user().mutation(api.app.discardDraft, {
      draftId,
      expectedLogSignature: seen.logSignature,
    }),
  ).rejects.toThrow("changed since review");
  expect(
    (await user().query(api.app.draftPublishReview, { draftId })).commandCount,
  ).toBe(2);
  const current = await user().query(api.app.draftPublishReview, { draftId });
  await user().mutation(api.app.discardDraft, {
    draftId,
    expectedCommandCount: current.commandCount,
    expectedLogSignature: current.logSignature,
  });
  await expect(
    user().query(api.app.draftPublishReview, { draftId }),
  ).rejects.toThrow("Draft unavailable");
});
it("rejects a discard of a draft whose step was replaced by another", async () => {
  const { tableId } = await seed();
  const { draftId } = await service().mutation(api.app.draftBatch, {
    commands: [rename(tableId, "First")],
  });
  const seen = await user().query(api.app.draftPublishReview, { draftId });
  // One step removed and a different one appended: the count is unchanged.
  await service().mutation(api.app.draftBatch, {
    draftId,
    commands: [rename(tableId, "Second")],
  });
  const appended = await user().query(api.app.draftPublishReview, { draftId });
  await user().mutation(api.app.reviseDraft, {
    draftId,
    expectedLogSignature: appended.logSignature,
    ops: [{ type: "removeCommand", commandIndex: 0 }],
  });
  const current = await user().query(api.app.draftPublishReview, { draftId });
  expect(current.commandCount).toBe(seen.commandCount);
  expect(current.logSignature).not.toBe(seen.logSignature);

  await expect(
    user().mutation(api.app.discardDraft, {
      draftId,
      expectedCommandCount: seen.commandCount,
      expectedLogSignature: seen.logSignature,
    }),
  ).rejects.toThrow("changed since review");
  expect(
    (await user().query(api.app.draftPublishReview, { draftId })).draftExists,
  ).toBe(true);
});
it("deletes draftLog and draftChanges rows on publish", async () => {
  const { tableId } = await seed();
  const { draftId } = await user().mutation(api.app.draftBatch, {
    commands: [rename(tableId, "Draft name")],
  });
  const counts = () =>
    t.run(async (ctx) => ({
      log: (
        await ctx.db
          .query("draftLog")
          .withIndex("by_workspaceId_and_draftId_and_sequence", (q) =>
            q.eq("workspaceId", "w").eq("draftId", draftId),
          )
          .collect()
      ).length,
      changes: (
        await ctx.db
          .query("draftChanges")
          .withIndex("by_workspaceId_and_draftId", (q) =>
            q.eq("workspaceId", "w").eq("draftId", draftId),
          )
          .collect()
      ).length,
    }));
  expect(await counts()).toEqual({ log: 1, changes: 1 });

  await user().mutation(api.app.publishDraft, { draftId });

  expect(await counts()).toEqual({ log: 0, changes: 0 });
});
function ga4Commands() {
  const sourceId = uuid(),
    tableId = uuid(),
    id = uuid();
  const metric = {
    id: uuid(),
    name: "Sum of Active users",
    sourceTable: tableId,
    columnName: "activeUsers",
    aggregation: "sum" as const,
  };
  const source = cmd("CreateDataSource", {
    id: sourceId,
    type: "googleAnalytics",
    name: "GA4",
  });
  const table = cmd("CreateDataTable", {
    id: tableId,
    dataSourceId: sourceId,
    name: "Traffic",
    table: "traffic",
    fields: [
      { id: uuid(), tableId, name: "Date", columnName: "date", type: "date" },
      {
        id: uuid(),
        tableId,
        name: "Users",
        columnName: "activeUsers",
        type: "number",
      },
    ],
    metrics: [
      {
        id: metric.id,
        name: metric.name,
        tableId,
        columnName: metric.columnName,
        aggregation: "sum",
      },
    ],
  });
  const question = cmd("CreateInsight", {
    id,
    name: "Audience",
    source: { sourceType: "dataTable", sourceId: tableId },
    metrics: [metric],
  });
  const edit = (name: string) =>
    cmd("SetInsightMetrics", { id, metrics: [{ ...metric, name }] });
  return { source, table, question, edit, id, tableId, sourceId };
}

const guard = { metrics: [{ contract: { kind: "non-additive" } }] };
const migrate = () =>
  t.mutation(internal.host.repairGa4MeasureContracts, { workspaceId: "w" });

it("publishes a legacy rename after GA4 repair but preserves concurrent metric conflicts", async () => {
  const { source, table, question, edit, id } = ga4Commands();
  await user().mutation(api.app.commitBatch, {
    commands: [source, table, question],
  });
  const { draftId } = await user().mutation(api.app.draftBatch, {
    commands: [rename(id, "Renamed")],
  });
  const conflict = await user().mutation(api.app.draftBatch, {
    commands: [edit("Active users")],
  });
  await user().mutation(api.app.commitBatch, {
    commands: [edit("Concurrent")],
  });
  await migrate();
  await user().mutation(api.app.publishDraft, await publication(draftId));
  const saved = await user().query(api.app.getInsight, { id });
  expect(saved).toMatchObject({ name: "Renamed", ...guard });
  expect(saved?.metrics[0]?.name).toBe("Concurrent");
  await expect(
    user().mutation(api.app.publishDraft, await publication(conflict.draftId)),
  ).rejects.toThrow("conflicts");
});

it("publishes legacy deletes across a GA4 migration but rejects an identical manual edit", async () => {
  const a = ga4Commands(),
    b = ga4Commands();
  await user().mutation(api.app.commitBatch, {
    commands: [a.source, a.table, a.question, b.source, b.table, b.question],
  });
  const remove = (id: string) => cmd("DeleteNode", { id });
  const deletion = await user().mutation(api.app.draftBatch, {
    commands: [remove(a.id), remove(a.sourceId)],
  });
  const conflict = await user().mutation(api.app.draftBatch, {
    commands: [remove(b.id)],
  });
  const original = await user().query(api.app.getInsight, { id: b.id });
  await user().mutation(api.app.commitBatch, {
    commands: [
      cmd("SetInsightMetrics", {
        id: b.id,
        metrics: [
          {
            ...original!.metrics[0]!,
            name: "Active users",
            contract: { kind: "non-additive" },
          },
        ],
      }),
    ],
  });
  await migrate();
  await migrate();
  await user().mutation(
    api.app.publishDraft,
    await publication(deletion.draftId),
  );
  expect(
    await user().query(api.app.getDataTable, { id: a.tableId }),
  ).toBeNull();
  await expect(
    user().mutation(api.app.publishDraft, await publication(conflict.draftId)),
  ).rejects.toThrow("conflicts");
});

it("keeps GA4 guards when replaying create and metric edits after draft append", async () => {
  const { source, table, question, edit, id } = ga4Commands();
  await user().mutation(api.app.commitBatch, { commands: [source, table] });
  for (const command of [question, edit("Edited")]) {
    const { draftId } = await user().mutation(api.app.draftBatch, {
      commands: [command],
    });
    await migrate();
    expect(
      await user().query(api.app.getInsight, { id, draftId }),
    ).toMatchObject(guard);
    await user().mutation(api.app.draftBatch, {
      draftId,
      commands: [rename(id, "Appended")],
    });
    await user().mutation(api.app.publishDraft, await publication(draftId));
    expect(await user().query(api.app.getInsight, { id })).toMatchObject(guard);
  }
});

it("resolves a staged GA4 table and source only within their own draft", async () => {
  const { source, table, question, id, tableId, sourceId } = ga4Commands();
  const { draftId } = await user().mutation(api.app.draftBatch, {
    commands: [source, table, question],
  });
  const csv = await user().mutation(api.app.draftBatch, {
    commands: [
      cmd("CreateDataSource", { id: sourceId, type: "csv", name: "CSV" }),
      table,
      question,
    ],
  });
  await migrate();
  for (const view of [{ draftId }, {}]) {
    expect(
      await user().query(api.app.getDataTable, { id: tableId, ...view }),
    ).toMatchObject(guard);
    expect(
      await user().query(api.app.getInsight, { id, ...view }),
    ).toMatchObject(guard);
    if (view.draftId)
      await user().mutation(api.app.publishDraft, await publication(draftId));
  }
  expect(
    (await user().query(api.app.getInsight, { id, draftId: csv.draftId }))
      ?.metrics[0],
  ).not.toHaveProperty("contract");
});

it("blocks same-cell conflicts but merges disjoint canonical edits", async () => {
  const { tableId } = await seed();
  const { draftId } = await user().mutation(api.app.draftBatch, {
    commands: [rename(tableId, "Draft")],
  });
  await user().mutation(api.app.commitBatch, {
    commands: [
      cmd("SetDataTableSchema", {
        id: tableId,
        sourceSchema: { columns: [], version: 1, lastSyncedAt: 0 },
      }),
    ],
  });
  await user().mutation(api.app.publishDraft, await publication(draftId));
  const table = await user().query(api.app.getDataTable, { id: tableId });
  expect(table?.name).toBe("Draft");
  expect(table?.sourceSchema?.version).toBe(1);
  const next = await user().mutation(api.app.draftBatch, {
    commands: [rename(tableId, "Conflict")],
  });
  await user().mutation(api.app.commitBatch, {
    commands: [rename(tableId, "Canonical")],
  });
  await expect(
    user().mutation(api.app.publishDraft, await publication(next.draftId)),
  ).rejects.toThrow("conflicts");
  expect(
    (await user().query(api.app.getDataTable, { id: tableId }))?.name,
  ).toBe("Canonical");
});
it("rejects deletion conflicts and does not mutate durable state during preview", async () => {
  const { tableId } = await seed();
  const diff = await user().query(api.app.previewDiff, {
    commands: [rename(tableId, "Preview"), rename(uuid(), "Missing")],
  });
  expect(diff.error?.commandIndex).toBe(1);
  expect(
    (await user().query(api.app.getDataTable, { id: tableId }))?.name,
  ).toBe("Table");
  const { draftId } = await user().mutation(api.app.draftBatch, {
    commands: [rename(tableId, "Draft")],
  });
  await user().mutation(api.app.commitBatch, {
    commands: [cmd("DeleteNode", { id: tableId })],
  });
  await expect(
    user().mutation(api.app.publishDraft, { draftId }),
  ).rejects.toThrow("deletion");
});
it("binds placeholder operands under review CAS and blocks arbitrary path edits", async () => {
  const { tableId } = await seed(),
    insightId = uuid();
  await user().mutation(api.app.commitBatch, {
    commands: [
      cmd("CreateInsight", {
        id: insightId,
        name: "I",
        source: { sourceType: "dataTable", sourceId: tableId },
      }),
    ],
  });
  const { draftId } = await service().mutation(api.app.draftBatch, {
    commands: [
      {
        path: "setInsightFilter",
        args: {
          id: insightId,
          filters: [
            {
              field: "region",
              operator: "eq",
              value: {
                kind: "lateBound",
                ref: { type: "placeholder", prompt: "Region" },
              },
            },
          ],
        },
      },
    ],
  });
  const before = await user().query(api.app.draftPublishReview, { draftId });
  expect(before.publishBlocked).toBe(true);
  await expect(
    user().mutation(api.app.reviseDraft, {
      draftId,
      expectedLogSignature: before.logSignature,
      ops: [
        {
          type: "bindOperand",
          commandIndex: 0,
          jsonPath: "args.__proto__.polluted",
          value: true,
        },
      ],
    }),
  ).rejects.toThrow();
  const revised = await user().mutation(api.app.reviseDraft, {
    draftId,
    expectedLogSignature: before.logSignature,
    ops: [
      {
        type: "bindOperand",
        commandIndex: 0,
        jsonPath: "args.filters[0].value",
        value: "EMEA",
      },
    ],
  });
  expect(revised.logSignature).not.toBe(before.logSignature);
  await expect(
    user().mutation(api.app.publishDraft, {
      draftId,
      expectedLogSignature: before.logSignature,
    }),
  ).rejects.toThrow("changed since review");
  await user().mutation(api.app.publishDraft, await publication(draftId));
  expect(
    (await user().query(api.app.getInsight, { id: insightId }))?.filters?.[0]
      ?.value,
  ).toEqual({ kind: "value", v: "EMEA" });
});
it("rejects plaintext and borrowed refs at public writes and redacts staged refs on every public read", async () => {
  const { sourceId } = await seed();
  for (const apiKey of ["plaintext", `secret:${uuid()}`])
    await expect(
      user().mutation(api.app.commitBatch, {
        commands: [cmd("SetDataSourceConfig", { id: sourceId, apiKey })],
      }),
    ).rejects.toThrow("host");
  const ref = `secret:${uuid()}`;
  const { draftId } = await t.mutation(internal.host.draftBatch, {
    workspaceId: "w",
    principal: { kind: "user", userId: "u" },
    commands: [
      { path: "setDataSourceConfig", args: { id: sourceId, apiKey: ref } },
    ],
  });
  const dto = await user().query(api.app.getDataSource, {
    id: sourceId,
    draftId,
  });
  expect(dto?.config.hasApiKey).toBe(true);
  expect(JSON.stringify(dto)).not.toContain(ref);
  // Started through the host without an access key, so not "made in the app".
  expect(await user().query(api.app.listDrafts, {})).toContainEqual(
    expect.objectContaining({ draftId, createdBy: "host" }),
  );
  expect(
    JSON.stringify(await user().query(api.app.getDraftLog, { draftId })),
  ).not.toContain(ref);
  expect(
    JSON.stringify(await user().query(api.app.draftPublishReview, { draftId })),
  ).not.toContain(ref);
});
it("retries operation IDs exactly and refuses reuse for a different payload", async () => {
  const { tableId } = await seed(),
    commands = [rename(tableId, "Once")];
  const first = await user().mutation(api.app.commitBatch, {
    commands,
    operationId: "same",
  });
  expect(
    await user().mutation(api.app.commitBatch, {
      commands,
      operationId: "same",
    }),
  ).toEqual(first);
  await expect(
    user().mutation(api.app.commitBatch, {
      commands: [rename(tableId, "Different")],
      operationId: "same",
    }),
  ).rejects.toThrow("reused");
});
it("publishes imported frames and pointer CAS atomically, strips samples, and retries without another write", async () => {
  const { sourceId, tableId } = await seed(),
    frameId = uuid();
  const args = {
    workspaceId: "w",
    dataSourceId: sourceId,
    dataTableId: tableId,
    expectedDataFrameId: null,
    frameRow: {
      id: frameId,
      name: "F",
      storage: { type: "file", key: frameId },
      fieldIds: [],
      analysis: { columns: [{ sampleValues: ["private"] }] },
    },
    tableUpdate: { dataFrameId: frameId, lastFetchedAt: 1 },
  };
  await t.mutation(internal.host.commitImportedFrame, args);
  await t.mutation(internal.host.commitImportedFrame, args);
  const frame = await t.query(internal.host.getDataFrame, {
    workspaceId: "w",
    id: frameId,
  });
  expect(JSON.stringify(frame)).not.toContain("private");
  expect(
    JSON.stringify(
      await t.run((ctx) =>
        ctx.db
          .query("operations")
          .withIndex("by_workspaceId_and_operationId", (q) =>
            q.eq("workspaceId", "w"),
          )
          .take(100),
      ),
    ),
  ).not.toContain("private");
  expect(
    (await user().query(api.app.getDataTable, { id: tableId }))?.dataFrameId,
  ).toBe(frameId);
  const second = uuid();
  await expect(
    t.mutation(internal.host.commitImportedFrame, {
      ...args,
      frameRow: {
        ...args.frameRow,
        id: second,
        storage: { type: "file", key: second },
      },
      tableUpdate: { ...args.tableUpdate, dataFrameId: second },
    }),
  ).rejects.toThrow("SOURCE_BINDING_CHANGED");
  expect(
    await t.query(internal.host.getDataFrame, { workspaceId: "w", id: second }),
  ).toBeNull();
});
it("previews shared UUID artifact kinds separately and reports reused insights as no-ops", async () => {
  const same = uuid();
  const diff = await user().query(api.app.previewDiff, {
    commands: [
      cmd("CreateDataSource", { id: same, name: "Source", type: "csv" }),
      cmd("CreateDataTable", {
        id: same,
        name: "Table",
        table: "t.csv",
        dataSourceId: same,
      }),
    ],
  });
  expect(diff.directNodes.map((n) => n.kind)).toEqual([
    "dataSource",
    "dataTable",
  ]);
  expect(diff.tablesWritten).toEqual(["dataSources", "dataTables"]);
  const { tableId } = await seed(),
    first = uuid();
  await user().mutation(api.app.commitBatch, {
    commands: [
      cmd("GetOrCreateInsightDraft", {
        id: first,
        name: "Existing",
        source: { sourceType: "dataTable", sourceId: tableId },
      }),
    ],
  });
  const reused = await user().query(api.app.previewDiff, {
    commands: [
      cmd("GetOrCreateInsightDraft", {
        id: uuid(),
        name: "Would create",
        source: { sourceType: "dataTable", sourceId: tableId },
      }),
    ],
  });
  expect(reused.directNodes).toHaveLength(1);
  expect(reused.directNodes[0]).toMatchObject({
    nodeId: first,
    kind: "insight",
    change: "noop",
    proposedDefinition: {},
  });
  expect(reused.tablesWritten).toEqual([]);
});
it("rejects runtime sort declarations outside saved result fields", async () => {
  const { tableId } = await seed(),
    insightId = uuid();
  await user().mutation(api.app.commitBatch, {
    commands: [
      cmd("CreateInsight", {
        id: insightId,
        name: "I",
        source: { sourceType: "dataTable", sourceId: tableId },
      }),
    ],
  });
  await expect(
    user().mutation(api.app.commitBatch, {
      commands: [
        cmd("SetInsightRuntimeControls", {
          id: insightId,
          runtimeControls: { sort: { allowedFieldIds: [uuid()], maxKeys: 1 } },
        }),
      ],
    }),
  ).rejects.toThrow("sort field");
});
it("reports initialized project identity only inside the authenticated workspace", async () => {
  await expect(user().query(api.app.projectInfo, {})).rejects.toThrow(
    "not initialized",
  );
  const projectId = uuid();
  await t.mutation(internal.host.initializeProject, {
    workspaceId: "w",
    projectId,
    name: "Workspace",
    version: "0.3.0",
    schemaVersion: 1,
    createdBy: "u",
  });
  const info = await user().query(api.app.projectInfo, {});
  expect(info).toMatchObject({
    projectId,
    name: "Workspace",
    version: "0.3.0",
    schemaVersion: 1,
    createdBy: "u",
  });
  expect(new Date(info.createdAt).toISOString()).toBe(info.createdAt);
  await expect(user("other").query(api.app.projectInfo, {})).rejects.toThrow(
    "not initialized",
  );
});

// A second batch on the same draft must not lose rows the first batch staged
// and the second never touched: the overlay is carried forward whole.
it("carries untouched staged rows forward when a draft is appended", async () => {
  const sourceId = crypto.randomUUID(),
    tableId = crypto.randomUUID(),
    first = crypto.randomUUID(),
    second = crypto.randomUUID();
  await user().mutation(api.app.commitBatch, {
    commands: [
      cmd("CreateDataSource", { id: sourceId, name: "S", type: "csv" }),
      cmd("CreateDataTable", {
        id: tableId,
        dataSourceId: sourceId,
        name: "T",
        table: "t.csv",
      }),
    ],
  });
  const source = { sourceType: "dataTable" as const, sourceId: tableId };
  const { draftId } = await user().mutation(api.app.draftBatch, {
    commands: [cmd("CreateInsight", { id: first, name: "First", source })],
  });
  await user().mutation(api.app.draftBatch, {
    draftId,
    commands: [cmd("CreateInsight", { id: second, name: "Second", source })],
  });
  expect(
    (await listAll(user(), api.app.listInsights, { draftId }))
      .map((row) => row.name)
      .sort(),
  ).toEqual(["First", "Second"]);
  const review = await user().query(api.app.draftPublishReview, { draftId });
  expect(review.commandCount).toBe(2);
  expect(review.diff.directNodes.map((n) => n.name).sort()).toEqual([
    "First",
    "Second",
  ]);
  await user().mutation(api.app.publishDraft, { draftId });
  expect(
    (await listAll(user(), api.app.listInsights, {})).map((r) => r.name).sort(),
  ).toEqual(["First", "Second"]);
});

const conflictsOf = async (draftId: string) => {
  const review = await user().query(api.app.draftPublishReview, { draftId });
  return review.conflicts;
};
async function resolve(draftId: string, keep: "live" | "draft") {
  const review = await user().query(api.app.draftPublishReview, { draftId });
  await user().mutation(api.app.resolveDraftConflicts, {
    draftId,
    expectedLogSignature: review.logSignature,
    choices: review.conflicts.map(({ key }) => ({ key, keep })),
  });
}
const commit = (...commands: ReturnType<typeof cmd>[]) =>
  user().mutation(api.app.commitBatch, { commands });
const propose = async (...commands: ReturnType<typeof cmd>[]) =>
  (await user().mutation(api.app.draftBatch, { commands })).draftId;

it.each([
  { keep: "draft" as const, name: "Draft", steps: 2 },
  { keep: "live" as const, name: "Live", steps: 1 },
])(
  "names a conflict before publish and keeps the $keep version",
  async ({ keep, name, steps }) => {
    const { sourceId, tableId } = await seed();
    const draftId = await propose(
      rename(tableId, "Draft"),
      rename(sourceId, "Unrelated"),
    );
    await commit(rename(tableId, "Live"));
    const review = await user().query(api.app.draftPublishReview, { draftId });
    expect(review.publishBlocked).toBe(true);
    expect(review.conflicts).toEqual([
      expect.objectContaining({
        reason: "edited",
        commandIndexes: [0],
        canKeepDraft: true,
        places: [
          {
            kind: "dataTable",
            nodeId: tableId,
            name: "Live",
            property: "name",
            live: "Live",
            draft: "Draft",
          },
        ],
      }),
    ]);

    await resolve(draftId, keep);
    const resolved = await user().query(api.app.draftPublishReview, {
      draftId,
    });
    expect(resolved).toMatchObject({
      conflicts: [],
      publishBlocked: false,
      commandCount: steps,
    });
    await user().mutation(api.app.publishDraft, await publication(draftId));
    expect(
      (await user().query(api.app.getDataTable, { id: tableId }))?.name,
    ).toBe(name);
    expect(
      (await user().query(api.app.getDataSource, { id: sourceId }))?.name,
    ).toBe("Unrelated");
  },
);

it("rejects choices made before the live version moved again", async () => {
  const { tableId } = await seed();
  const draftId = await propose(rename(tableId, "Draft"));
  await commit(rename(tableId, "Live"));
  const review = await user().query(api.app.draftPublishReview, { draftId });
  await commit(rename(tableId, "Live again"));
  await expect(
    user().mutation(api.app.resolveDraftConflicts, {
      draftId,
      expectedLogSignature: review.logSignature,
      choices: review.conflicts.map(({ key }) => ({
        key,
        keep: "draft" as const,
      })),
    }),
  ).rejects.toThrow("changed since review");
});

it("rejects a delete chosen before the live version changed again", async () => {
  const { tableId } = await seed();
  const draftId = await propose(cmd("DeleteNode", { id: tableId }));
  const addField = (name: string) =>
    commit(
      cmd("AddField", {
        nodeId: tableId,
        field: { id: uuid(), name, tableId, type: "string" },
      }),
    );
  await addField("first");
  const review = await user().query(api.app.draftPublishReview, { draftId });
  expect(review.conflicts).toMatchObject([
    { reason: "draftDeletes", canKeepDraft: true },
  ]);
  await addField("second");
  await expect(
    user().mutation(api.app.resolveDraftConflicts, {
      draftId,
      expectedLogSignature: review.logSignature,
      choices: [{ key: review.conflicts[0]!.key, keep: "draft" }],
    }),
  ).rejects.toThrow("changed since review");
});

it("still sees a live edit to a value the draft matched when a conflict was resolved", async () => {
  const { sourceId, tableId } = await seed();
  const draftId = await propose(
    rename(tableId, "Same"),
    rename(sourceId, "Draft"),
  );
  await commit(rename(tableId, "Same"), rename(sourceId, "Live"));
  await resolve(draftId, "draft");
  await commit(rename(tableId, "Later"));
  expect(await conflictsOf(draftId)).toMatchObject([
    { reason: "edited", places: [{ live: "Later", draft: "Same" }] },
  ]);
  await commit(cmd("DeleteNode", { id: tableId }));
  expect(await conflictsOf(draftId)).toMatchObject([
    { reason: "liveDeleted", commandIndexes: [0], canKeepDraft: false },
  ]);
});

it("offers to drop a step whose field the live version removed after a rebase", async () => {
  const { sourceId, tableId } = await seed();
  const field = {
    id: uuid(),
    name: "region",
    tableId,
    type: "string" as const,
  };
  const kept = { id: uuid(), name: "kept", tableId, type: "string" as const };
  const update = cmd("UpdateField", {
    nodeId: tableId,
    fieldId: field.id,
    updates: { name: "Region" },
  });
  await commit(
    cmd("AddField", { nodeId: tableId, field }),
    cmd("AddField", { nodeId: tableId, field: kept }),
  );
  const draftId = await propose(update, rename(sourceId, "Draft"));
  await commit(update, rename(sourceId, "Live"));
  await resolve(draftId, "draft");
  await commit(cmd("RemoveField", { nodeId: tableId, fieldId: field.id }));
  expect(await conflictsOf(draftId)).toMatchObject([
    {
      reason: "edited",
      commandIndexes: [0],
      canKeepDraft: false,
      places: [{ property: "field", item: { id: field.id } }],
    },
  ]);
  await resolve(draftId, "live");
  await user().mutation(api.app.publishDraft, await publication(draftId));
});

it("offers only the live version of an artifact deleted since the draft", async () => {
  const { tableId, sourceId } = await seed();
  const draftId = await propose(
    rename(tableId, "Draft"),
    rename(sourceId, "Unrelated"),
  );
  await commit(cmd("DeleteNode", { id: tableId }));
  expect(await conflictsOf(draftId)).toEqual([
    expect.objectContaining({
      reason: "liveDeleted",
      canKeepDraft: false,
      commandIndexes: [0],
    }),
  ]);
  await expect(resolve(draftId, "draft")).rejects.toThrow();
  await resolve(draftId, "live");
  await user().mutation(api.app.publishDraft, await publication(draftId));
  expect(await user().query(api.app.getDataTable, { id: tableId })).toBeNull();
});

it("merges edits to different tiles but not a layout that overwrites a live move", async () => {
  const dashboardId = uuid(),
    note = uuid(),
    other = uuid();
  const tile = (id: string, content: string, y: number) => ({
    id,
    type: "markdown" as const,
    content,
    x: 0,
    y,
    width: 4,
    height: 2,
  });
  await commit(
    cmd("CreateDashboard", { id: dashboardId, name: "Board" }),
    cmd("SetDashboardLayout", {
      dashboardId,
      items: [tile(note, "Note", 0), tile(other, "Other", 2)],
    }),
  );
  const edit = (content: string) =>
    cmd("UpdateDashboardItem", {
      dashboardId,
      itemId: note,
      updates: { content },
    });
  const merges = await propose(edit("Drafted"));
  // Restates the first note where it was; the draft changes only the second.
  const overwrites = await propose(
    cmd("SetDashboardLayout", {
      dashboardId,
      items: [tile(note, "Note", 0), tile(other, "Drafted", 2)],
    }),
  );
  await commit(
    cmd("SetDashboardLayout", {
      dashboardId,
      items: [tile(note, "Note", 9), tile(other, "Other", 2)],
    }),
  );
  expect(await conflictsOf(overwrites)).toEqual([
    expect.objectContaining({
      commandIndexes: [0],
      places: [expect.objectContaining({ property: "tilePlace" })],
    }),
  ]);
  expect(await conflictsOf(merges)).toEqual([]);
  await user().mutation(api.app.publishDraft, await publication(merges));
  const board = await user().query(api.app.getDashboard, { id: dashboardId });
  expect(board?.items.find((item) => item.id === note)).toMatchObject({
    content: "Drafted",
    y: 9,
  });
});

it("reports an overwritten live move even when another draft step fails", async () => {
  const { tableId } = await seed(),
    dashboardId = uuid();
  const layout = (y: number, content: string) => {
    const place = { type: "markdown" as const, x: 0, width: 4, height: 2 };
    return cmd("SetDashboardLayout", {
      dashboardId,
      items: [
        { ...place, id: "note", content: "Note", y },
        { ...place, id: "other", content, y: 2 },
      ],
    });
  };
  await commit(
    cmd("CreateDashboard", { id: dashboardId, name: "Board" }),
    layout(0, "Other"),
  );
  const draftId = await propose(rename(tableId, "Draft"), layout(0, "Drafted"));
  await commit(cmd("DeleteNode", { id: tableId }), layout(9, "Other"));
  expect(await conflictsOf(draftId)).toEqual([
    expect.objectContaining({ reason: "liveDeleted", commandIndexes: [0] }),
    expect.objectContaining({
      reason: "edited",
      commandIndexes: [1],
      canKeepDraft: true,
      places: [expect.objectContaining({ property: "tilePlace" })],
    }),
  ]);
});

it("keeps the live version when a GA4 draft edited another part of the question", async () => {
  const { source, table, question, edit, id } = ga4Commands();
  await commit(source, table, question);
  const draftId = await propose(rename(id, "Renamed"), edit("Drafted"));
  await commit(
    cmd("SetInsightFilter", {
      id,
      filters: [
        { field: "date", operator: "eq", value: { kind: "value", v: "x" } },
      ],
    }),
  );
  expect((await conflictsOf(draftId))[0]?.commandIndexes).toEqual([1]);
  await resolve(draftId, "live");
  await user().mutation(api.app.publishDraft, await publication(draftId));
  const saved = await user().query(api.app.getInsight, { id });
  expect(saved?.name).toBe("Renamed");
  expect(saved?.metrics[0]?.name).toBe("Active users");
});

it("offers draft steps that only run as one batch", async () => {
  const { tableId } = await seed(),
    id = uuid(),
    base = uuid(),
    ratio = uuid();
  const metrics = (name: string) => {
    const rows = { sourceTable: tableId, aggregation: "count" as const };
    return [
      { ...rows, id: base, name },
      {
        ...rows,
        id: ratio,
        name: "Ratio",
        expression: { kind: "measure" as const, measureId: base },
      },
    ];
  };
  await commit(
    cmd("CreateInsight", {
      id,
      name: "Insight",
      source: { sourceType: "dataTable", sourceId: tableId },
      metrics: metrics("Rows"),
    }),
  );
  // The first removal is only valid because the second follows it.
  const draftId = await propose(
    cmd("RemoveMetric", { nodeId: id, metricId: base }),
    cmd("RemoveMetric", { nodeId: id, metricId: ratio }),
  );
  await commit(cmd("SetInsightMetrics", { id, metrics: metrics("Live") }));
  expect(await conflictsOf(draftId)).toEqual([
    expect.objectContaining({ commandIndexes: [0, 1], canKeepDraft: true }),
  ]);
});

it("separates an insight's filters from its other settings", async () => {
  const { tableId } = await seed(),
    id = uuid();
  const filter = (value: string) =>
    cmd("SetInsightFilter", {
      id,
      filters: [
        { field: "region", operator: "eq", value: { kind: "value", v: value } },
      ],
    });
  await commit(
    cmd("CreateInsight", {
      id,
      name: "Insight",
      source: { sourceType: "dataTable", sourceId: tableId },
    }),
  );
  const filters = await propose(filter("EMEA"));
  const metrics = await propose(
    cmd("AddMetric", {
      nodeId: id,
      metric: {
        id: uuid(),
        name: "Rows",
        sourceTable: tableId,
        aggregation: "count",
      },
    }),
  );
  await commit(filter("APAC"));
  expect(await conflictsOf(metrics)).toEqual([]);
  expect((await conflictsOf(filters))[0]?.places).toEqual([
    expect.objectContaining({ kind: "insight", property: "filters" }),
  ]);
});

it("lets a draft's author fix it in place after a person sends it back", async () => {
  const { sourceId, tableId } = await seed();
  const { draftId } = await service().mutation(api.app.draftBatch, {
    intent: "Name things\n  after the region",
    commands: [rename(tableId, "Wrong"), rename(sourceId, "Kept")],
  });
  const { feedbackId } = await user().mutation(api.app.sendDraftBack, {
    draftId,
    message: "The table is EMEA",
  });
  expect(await user().query(api.app.listDrafts, {})).toMatchObject([
    { title: "Name things after the region", openFeedbackCount: 1 },
  ]);
  const seen = await service().query(api.app.getDraft, { draftId });
  expect(seen.feedback).toMatchObject([
    { feedbackId, message: "The table is EMEA", reply: null },
  ]);
  const fix = {
    draftId,
    expectedLogSignature: seen.logSignature,
    removals: [],
    replacements: [{ commandIndex: 0, command: rename(tableId, "EMEA") }],
    commands: [],
    replies: [{ feedbackId, reply: "Renamed it" }],
  };
  await expect(
    service("other").mutation(api.app.amendDraft, fix),
  ).rejects.toThrow("Draft unavailable");
  // A step that cannot run leaves the comment open and every step in place.
  await expect(
    service().mutation(api.app.amendDraft, {
      ...fix,
      commands: [rename(uuid(), "Nothing")],
    }),
  ).rejects.toThrow("not found");
  expect(await service().query(api.app.getDraft, { draftId })).toEqual(seen);

  await service().mutation(api.app.amendDraft, fix);
  await expect(service().mutation(api.app.amendDraft, fix)).rejects.toThrow(
    "Draft changed since it was read",
  );
  expect(await user().query(api.app.listDrafts, {})).toMatchObject([
    { draftId, commandCount: 2, openFeedbackCount: 0 },
  ]);
  await user().mutation(api.app.publishDraft, await publication(draftId));
  expect(
    (await user().query(api.app.getDataTable, { id: tableId }))?.name,
  ).toBe("EMEA");
  expect(
    (await user().query(api.app.getDataSource, { id: sourceId }))?.name,
  ).toBe("Kept");
  expect(await t.run((ctx) => ctx.db.query("draftFeedback").collect())).toEqual(
    [],
  );
});

it("refuses a credential reference in an amended step", async () => {
  const { draftId } = await user().mutation(api.app.draftBatch, {
    commands: [],
  });
  const { logSignature } = await user().query(api.app.getDraft, { draftId });
  await expect(
    user().mutation(api.app.amendDraft, {
      draftId,
      expectedLogSignature: logSignature,
      removals: [],
      replacements: [],
      commands: [
        cmd("CreateDataSource", {
          id: uuid(),
          type: "notion",
          name: "Borrowed",
          apiKey: `secret:${uuid()}`,
        }),
      ],
      replies: [],
    }),
  ).rejects.toThrow("Credentials must be staged through the host");
});
