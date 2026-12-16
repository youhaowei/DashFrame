import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import type { FunctionArgs } from "convex/server";
import schema from "../convex/schema";
import { api, internal } from "../convex/_generated/api";
import { EXPIRY_BATCH } from "../convex/frameRetention";
import { FRAME_BATCH } from "../convex/graph";
import { listAll } from "./listAll";
import { cmd } from "@dashframe/types";

const modules = import.meta.glob("../convex/**/*.ts");
const makeTest = () => convexTest(schema, modules);
let t: ReturnType<typeof makeTest>;
beforeEach(() => {
  t = makeTest();
});
afterEach(() => {
  vi.useRealTimers();
});
const identity = {
  subject: "u",
  workspaceId: "w",
  principalKind: "user",
  userId: "u",
};
const user = () => t.withIdentity(identity);

async function seed() {
  const sourceId = crypto.randomUUID(),
    tableId = crypto.randomUUID();
  await user().mutation(api.app.commitBatch, {
    commands: [
      cmd("CreateDataSource", { id: sourceId, name: "S", type: "notion" }),
      cmd("CreateDataTable", {
        id: tableId,
        dataSourceId: sourceId,
        name: "T",
        table: "db",
      }),
    ],
  });
  return { sourceId, tableId };
}
/** One live-connector refresh as the host commits it: a fresh frame, table repointed. */
async function refresh(
  sourceId: string,
  tableId: string,
  expectedDataFrameId: string | null,
  fetchedAt: number,
) {
  const frameId = crypto.randomUUID();
  await t.mutation(internal.host.commitImportedFrame, {
    workspaceId: "w",
    dataSourceId: sourceId,
    dataTableId: tableId,
    expectedDataFrameId,
    frameRow: {
      id: frameId,
      name: "T",
      storage: { type: "file", key: frameId },
      fieldIds: [],
      rowCount: 1,
      columnCount: 0,
      lastRefreshedAt: fetchedAt,
    },
    tableUpdate: { dataFrameId: frameId, lastFetchedAt: fetchedAt },
  });
  return frameId;
}
async function tableFrames(tableId: string) {
  return t.run((ctx) =>
    ctx.db
      .query("dataFrames")
      .withIndex("by_workspaceId_and_definitionId", (q) =>
        q.eq("workspaceId", "w").eq("definitionId", tableId),
      )
      .take(5000),
  );
}
async function claim(resourceId: string) {
  const job = await t.run((ctx) =>
    ctx.db
      .query("cleanupJobs")
      .withIndex("by_workspaceId_and_kind_and_resourceId", (q) =>
        q
          .eq("workspaceId", "w")
          .eq("kind", "frame")
          .eq("resourceId", resourceId),
      )
      .unique(),
  );
  if (!job) return "not queued" as const;
  return (await t.mutation(internal.host.claimCleanup, {
    workspaceId: "w",
    cleanupId: job.cleanupId,
  }))
    ? ("claimable" as const)
    : ("protected" as const);
}

// #367 acceptance case 1: retargeting a table must not lose the frame it
// pointed at before. The previous frame's row still resolves, and the cleanup
// outbox refuses to claim its blob while that row exists.
it("retains the previous frame as the superseded blob's protector after a retarget", async () => {
  const { sourceId, tableId } = await seed();
  const first = await refresh(sourceId, tableId, null, 1),
    second = await refresh(sourceId, tableId, first, 2),
    third = await refresh(sourceId, tableId, second, 3);
  const beforeRollback = await user().query(api.app.getDataTable, {
    id: tableId,
  });
  expect(typeof beforeRollback?.refreshRevision).toBe("string");
  expect((await tableFrames(tableId)).map((f) => f.id).sort()).toEqual(
    [second, third].sort(),
  );
  expect(
    await t.query(internal.host.getDataFrame, { workspaceId: "w", id: second }),
  ).not.toBeNull();
  // Roll back through the command path, which queues the old pointer for
  // cleanup. The row for `third` still names the blob, so the claim is refused.
  await user().mutation(api.app.commitBatch, {
    commands: [cmd("RefreshDataTable", { id: tableId, dataFrameId: second })],
  });
  const afterRollback = await user().query(api.app.getDataTable, {
    id: tableId,
  });
  expect(afterRollback?.refreshRevision).not.toBe(
    beforeRollback?.refreshRevision,
  );
  expect(await claim(third)).toBe("protected");
  expect(
    await t.query(internal.host.getDataFrame, { workspaceId: "w", id: third }),
  ).not.toBeNull();
  expect(await claim(first)).toBe("claimable");
});

it("keeps a superseded frame that another table or an open draft still references", async () => {
  const { sourceId, tableId } = await seed();
  const first = await refresh(sourceId, tableId, null, 1);
  const otherTableId = crypto.randomUUID();
  await user().mutation(api.app.commitBatch, {
    commands: [
      cmd("CreateDataTable", {
        id: otherTableId,
        dataSourceId: sourceId,
        name: "Other",
        table: "other",
        dataFrameId: first,
      }),
    ],
  });
  const second = await refresh(sourceId, tableId, first, 2);
  // The draft's staged rows carry the table as it points at `second`, which
  // is what keeps `second` alive once two more refreshes have passed it.
  const { draftId } = await user().mutation(api.app.draftBatch, {
    commands: [cmd("RenameNode", { id: tableId, name: "Drafted" })],
  });
  const third = await refresh(sourceId, tableId, second, 3),
    fourth = await refresh(sourceId, tableId, third, 4);
  let kept = (await tableFrames(tableId)).map((f) => f.id).sort();
  expect(kept).toEqual([first, second, third, fourth].sort());
  expect(await claim(second)).toBe("not queued");
  // Once the draft is gone the next refresh prunes it, along with `third`,
  // while the other table's reference still protects `first`.
  await user().mutation(api.app.discardDraft, { draftId });
  const fifth = await refresh(sourceId, tableId, fourth, 5);
  kept = (await tableFrames(tableId)).map((f) => f.id).sort();
  expect(kept).toEqual([first, fourth, fifth].sort());
  expect(await claim(second)).toBe("claimable");
  expect(await claim(third)).toBe("claimable");
});

// A table that accumulated history before retention existed must keep
// refreshing, on both host write paths, and each refresh reclaims a batch of it.
it("reclaims a table history of more than 1000 frames across refreshes", async () => {
  const { sourceId, tableId } = await seed();
  const first = await refresh(sourceId, tableId, null, 1);
  // The oldest of the history, so every batch has to read past it.
  const held = crypto.randomUUID();
  await t.run(async (ctx) => {
    await ctx.db.insert("visualizations", {
      workspaceId: "w",
      id: crypto.randomUUID(),
      revision: 1,
      name: "Holder",
      createdAt: 1,
      dataFrameId: held,
    });
    for (let index = 0; index < 1000; index++) {
      const id = index === 0 ? held : crypto.randomUUID();
      await ctx.db.insert("dataFrames", {
        workspaceId: "w",
        id,
        revision: 1,
        name: "Legacy frame",
        createdAt: index,
        sourceId,
        definitionId: tableId,
        storage: { type: "file", key: id },
        fieldIds: [],
      });
    }
  });
  const second = await refresh(sourceId, tableId, first, 2);
  expect(
    (await user().query(api.app.getDataTable, { id: tableId }))?.dataFrameId,
  ).toBe(second);
  expect(await tableFrames(tableId)).toHaveLength(1002 - FRAME_BATCH);
  const insightId = crypto.randomUUID();
  await user().mutation(api.app.commitBatch, {
    commands: [
      cmd("CreateInsight", {
        id: insightId,
        name: "Insight",
        source: { sourceType: "dataTable", sourceId: tableId },
      }),
    ],
  });
  await t.mutation(internal.host.publishMaterialization, {
    workspaceId: "w",
    value: publication(sourceId, tableId, insightId, 3),
  });
  expect(await tableFrames(tableId)).toHaveLength(1003 - 2 * FRAME_BATCH);
  let current = (await user().query(api.app.getDataTable, { id: tableId }))!
    .dataFrameId!;
  let previous = current;
  for (let fetchedAt = 4; fetchedAt < 8; fetchedAt++) {
    previous = current;
    current = await refresh(sourceId, tableId, previous, fetchedAt);
  }
  expect((await tableFrames(tableId)).map((f) => f.id).sort()).toEqual(
    [held, previous, current].sort(),
  );
}, 60_000);

type Publication = FunctionArgs<
  typeof internal.host.publishMaterialization
>["value"];
/** One saved-result publication whose single source is the given table. */
function publication(
  sourceId: string,
  tableId: string,
  insightId: string,
  fetchedAt: number,
): Publication {
  const provenance = { connectorKind: "notion", bindingVersion: "v1" };
  return {
    sources: [
      {
        source: {
          table: {
            id: tableId,
            dataSourceId: sourceId,
            table: "db",
            name: "T",
          },
          provenance,
        },
        frame: {
          id: crypto.randomUUID(),
          fieldIds: [],
          rowCount: 1,
          schema: [],
        },
      },
    ],
    result: { id: crypto.randomUUID(), fieldIds: [], rowCount: 1, schema: [] },
    target: { kind: "saved", insightId },
    definitionFingerprint: "fp",
    provenance,
    fetchedAt,
  };
}
it("bounds source frames written by saved-result publication the same way", async () => {
  const { sourceId, tableId } = await seed();
  const insightId = crypto.randomUUID();
  await user().mutation(api.app.commitBatch, {
    commands: [
      cmd("CreateInsight", {
        id: insightId,
        name: "Insight",
        source: { sourceType: "dataTable", sourceId: tableId },
      }),
    ],
  });
  for (let index = 1; index <= 5; index++)
    await t.mutation(internal.host.publishMaterialization, {
      workspaceId: "w",
      value: publication(sourceId, tableId, insightId, index),
    });
  expect(await tableFrames(tableId)).toHaveLength(2);
  expect(
    await listAll(user(), api.app.listDataFrames, { insightId }),
  ).toHaveLength(2);
});

it("reclaims an insight history of more than 1000 results while publishing", async () => {
  const { sourceId, tableId } = await seed();
  const insightId = crypto.randomUUID();
  await user().mutation(api.app.commitBatch, {
    commands: [
      cmd("CreateInsight", {
        id: insightId,
        name: "Insight",
        source: { sourceType: "dataTable", sourceId: tableId },
      }),
    ],
  });
  const current = crypto.randomUUID();
  await t.run(async (ctx) => {
    for (let index = 0; index < 1001; index++) {
      const id = index === 1000 ? current : crypto.randomUUID();
      await ctx.db.insert("dataFrames", {
        workspaceId: "w",
        id,
        revision: 1,
        name: "Legacy result",
        createdAt: index,
        insightId,
        storage: { type: "file", key: id },
        fieldIds: [],
        analysis: { currentInsightResult: index === 1000 },
      });
    }
  });
  const value = publication(sourceId, tableId, insightId, 1);
  await t.mutation(internal.host.publishMaterialization, {
    workspaceId: "w",
    value,
  });
  const results = await t.run((ctx) =>
    ctx.db
      .query("dataFrames")
      .withIndex("by_workspaceId_and_insightId", (q) =>
        q.eq("workspaceId", "w").eq("insightId", insightId),
      )
      .take(5000),
  );
  expect(results).toHaveLength(1002 - FRAME_BATCH);
  expect(results.some((f) => f.id === current)).toBe(true);
  // The new result is the only current one; the legacy flag was cleared.
  expect(
    results
      .filter(
        (f) =>
          (f.analysis as { currentInsightResult?: boolean })
            ?.currentInsightResult === true,
      )
      .map((f) => f.id),
  ).toEqual([value.result.id]);
}, 60_000);

const ephemeral = { lifecycle: { kind: "serverSession" } };
async function seedFrames(
  count: number,
  analysis?: typeof ephemeral,
  row: {
    name?: string;
    definitionId?: string;
    insightId?: string;
    sourceId?: string | null;
  } = {},
) {
  const ids = Array.from({ length: count }, () => crypto.randomUUID());
  await t.run(async (ctx) => {
    for (const id of ids)
      await ctx.db.insert("dataFrames", {
        workspaceId: "w",
        id,
        revision: 1,
        name: "Frame",
        createdAt: 1,
        storage: { type: "file", key: id },
        fieldIds: [],
        ...(analysis ? { analysis } : {}),
        ...row,
      });
  });
  return ids;
}
const frames = () =>
  t.run((ctx) =>
    ctx.db
      .query("dataFrames")
      .withIndex("by_workspaceId_and_id", (q) => q.eq("workspaceId", "w"))
      .take(5000),
  );

it("keeps pruning table refreshes while more than 1000 ephemeral frames exist", async () => {
  const { sourceId, tableId } = await seed();
  await seedFrames(1001, ephemeral);
  const first = await refresh(sourceId, tableId, null, 1),
    second = await refresh(sourceId, tableId, first, 2),
    third = await refresh(sourceId, tableId, second, 3);
  expect((await tableFrames(tableId)).map((f) => f.id).sort()).toEqual(
    [second, third].sort(),
  );
}, 60_000);

it("expires old unreferenced ephemeral frames however many frames the workspace holds", async () => {
  const { sourceId } = await seed();
  const durable = await seedFrames(1001);
  // The referenced frames are the oldest and fill the first batch, so expiry
  // must move past them rather than read the same batch again.
  const referenced = await seedFrames(EXPIRY_BATCH, ephemeral);
  await seedFrames(1001, ephemeral);
  const [fresh] = await seedFrames(1, ephemeral);
  const [drafted, ...held] = referenced;
  await t.run(async (ctx) => {
    const tables = ["dataTables", "insights", "visualizations"] as const;
    for (const [index, dataFrameId] of held.entries())
      await ctx.db.insert(tables[index % tables.length]!, {
        workspaceId: "w",
        id: crypto.randomUUID(),
        revision: 1,
        name: "Holder",
        createdAt: 1,
        dataFrameId,
      });
  });
  await user().mutation(api.app.draftBatch, {
    commands: [
      cmd("CreateDataTable", {
        id: crypto.randomUUID(),
        dataSourceId: sourceId,
        name: "Drafted",
        table: "drafted",
        dataFrameId: drafted!,
      }),
    ],
  });
  const createdBefore = (await frames()).find(
    (frame) => frame.id === fresh,
  )!._creationTime;
  let resumeAfter: number | null = 0;
  while (resumeAfter !== null)
    resumeAfter = await t.mutation(internal.host.expireServerSessionFrames, {
      workspaceId: "w",
      createdBefore,
      resumeAfter,
    });
  expect((await frames()).map((frame) => frame.id).sort()).toEqual(
    [...durable, ...referenced, fresh!].sort(),
  );
}, 60_000);

it("expires unmarked Live fetch frames from older hosts and frees the scan cap they filled", async () => {
  const { sourceId, tableId } = await seed();
  const legacy = { name: "Live fetch", sourceId: null };
  const [held] = await seedFrames(1, undefined, legacy);
  // A table may be called "Live fetch" too; its frames are durable.
  const bound = await seedFrames(EXPIRY_BATCH, undefined, {
    name: "Live fetch",
    definitionId: crypto.randomUUID(),
  });
  await seedFrames(1001, undefined, legacy);
  const recent = await seedFrames(1001, undefined, legacy);
  await t.run((ctx) =>
    ctx.db.insert("visualizations", {
      workspaceId: "w",
      id: crypto.randomUUID(),
      revision: 1,
      name: "Holder",
      createdAt: 1,
      dataFrameId: held!,
    }),
  );
  const createdBefore = (await frames()).find(
    (frame) => frame.id === recent[0],
  )!._creationTime;
  let resumeAfter: number | null = 0;
  while (resumeAfter !== null)
    resumeAfter = await t.mutation(internal.host.expireServerSessionFrames, {
      workspaceId: "w",
      createdBefore,
      resumeAfter,
    });
  expect((await frames()).map((frame) => frame.id).sort()).toEqual(
    [held!, ...bound, ...recent].sort(),
  );
  // The recent ones are still there, yet a refresh prunes again.
  const first = await refresh(sourceId, tableId, null, 1),
    second = await refresh(sourceId, tableId, first, 2),
    third = await refresh(sourceId, tableId, second, 3);
  expect((await tableFrames(tableId)).map((f) => f.id).sort()).toEqual(
    [second, third].sort(),
  );
}, 60_000);

it.each(["dataSource", "dataTable", "insight"] as const)(
  "deletes a %s that owns 1001 frames and reclaims all but the referenced one",
  async (kind) => {
    vi.useFakeTimers();
    const { sourceId, tableId } = await seed();
    const insightId = crypto.randomUUID();
    await user().mutation(api.app.commitBatch, {
      commands: [
        cmd("CreateInsight", {
          id: insightId,
          name: "Insight",
          source: { sourceType: "dataTable", sourceId: tableId },
        }),
      ],
    });
    const owners = {
      dataSource: { id: sourceId, owner: { sourceId } },
      dataTable: { id: tableId, owner: { definitionId: tableId } },
      insight: { id: insightId, owner: { insightId } },
    };
    const { id, owner } = owners[kind];
    const owned = await seedFrames(1001, undefined, owner);
    const [unrelated] = await seedFrames(1);
    // Outside the first batch, so only the scheduled reclaim can meet it.
    const held = owned[FRAME_BATCH + 10]!;
    await t.run((ctx) =>
      ctx.db.insert("dataTables", {
        workspaceId: "w",
        id: crypto.randomUUID(),
        revision: 1,
        name: "Holder",
        createdAt: 1,
        dataSourceId: crypto.randomUUID(),
        dataFrameId: held,
      }),
    );
    const commands = [cmd("DeleteNode", { id })];
    expect(
      (await user().query(api.app.previewDiff, { commands })).error,
    ).toBeUndefined();
    await user().mutation(api.app.commitBatch, { commands });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await frames()).map((frame) => frame.id).sort()).toEqual(
      [held, unrelated!].sort(),
    );
    expect(await claim(owned[1000]!)).toBe("claimable");
    expect(await claim(held)).toBe("not queued");
  },
  60_000,
);

const remove = (id: string) => cmd("DeleteNode", { id });
const addTable = async (dataSourceId: string, dataFrameId?: string) => {
  const id = crypto.randomUUID();
  await user().mutation(api.app.commitBatch, {
    commands: [
      cmd("CreateDataTable", {
        id,
        dataSourceId,
        name: "T",
        table: "db",
        ...(dataFrameId ? { dataFrameId } : {}),
      }),
    ],
  });
  return id;
};

// Every table has more to prune than the budget has left for it, so a budget
// per table would multiply the transaction's reads by the number of tables.
it("shares one prune budget across every table and the insight of a publication", async () => {
  const { sourceId, tableId } = await seed();
  const insightId = crypto.randomUUID();
  await user().mutation(api.app.commitBatch, {
    commands: [
      cmd("CreateInsight", {
        id: insightId,
        name: "Insight",
        source: { sourceType: "dataTable", sourceId: tableId },
      }),
    ],
  });
  const tables = [tableId, await addTable(sourceId), await addTable(sourceId)];
  for (const definitionId of tables)
    await seedFrames(200, undefined, { definitionId, sourceId });
  await seedFrames(200, undefined, { insightId });
  const publish = async (fetchedAt: number) => {
    const value = publication(sourceId, tableId, insightId, fetchedAt);
    value.sources = tables.flatMap(
      (id) => publication(sourceId, id, insightId, fetchedAt).sources,
    );
    const before = (await frames()).length;
    await t.mutation(internal.host.publishMaterialization, {
      workspaceId: "w",
      value,
    });
    // One new frame per table and one for the insight.
    return before + tables.length + 1 - (await frames()).length;
  };
  expect(await publish(1)).toBe(FRAME_BATCH);
  // Tables late in the loop, and the insight after them, get their turn.
  for (let fetchedAt = 2; fetchedAt <= 5; fetchedAt++)
    expect(await publish(fetchedAt)).toBeLessThanOrEqual(FRAME_BATCH);
  expect(await frames()).toHaveLength(2 * (tables.length + 1));
}, 60_000);

it("shares one frame budget across every delete in a batch and reclaims the rest", async () => {
  vi.useFakeTimers();
  const { sourceId, tableId } = await seed();
  // No deleted artifact owns this frame: only the last table's pointer names it.
  const [linked] = await seedFrames(1);
  const tables = [
    tableId,
    await addTable(sourceId),
    await addTable(sourceId, linked!),
  ];
  for (const definitionId of tables)
    await seedFrames(200, undefined, { definitionId });
  const total = (await frames()).length;

  // A draft grows one batch at a time but rewrites all it staged each time.
  let draftId: string | undefined;
  for (const id of tables)
    ({ draftId } = await user().mutation(api.app.draftBatch, {
      commands: [remove(id)],
      ...(draftId ? { draftId } : {}),
    }));
  const staged = await t.run((ctx) => ctx.db.query("draftChanges").collect());
  expect(staged.filter((c) => c.table === "dataFrames")).toHaveLength(
    FRAME_BATCH,
  );
  await user().mutation(api.app.discardDraft, { draftId: draftId! });

  await user().mutation(api.app.commitBatch, { commands: tables.map(remove) });
  expect(await frames()).toHaveLength(total - FRAME_BATCH);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await frames()).toEqual([]);
  expect(await claim(linked!)).toBe("claimable");
}, 60_000);

it("deletes an unfinished chart with more results than one budget and reclaims the rest", async () => {
  vi.useFakeTimers();
  const { tableId } = await seed();
  const reportId = crypto.randomUUID();
  await user().mutation(api.app.commitBatch, {
    commands: [cmd("CreateDashboard", { id: reportId, name: "Report" })],
  });
  const chart = await user().mutation(api.charts.start, {
    reportId,
    tableId,
    name: "Chart",
  });
  await seedFrames(FRAME_BATCH + 10, undefined, { insightId: chart.insightId });
  await user().mutation(api.charts.discard, { ...chart, revision: 1 });
  expect(await t.run((ctx) => ctx.db.query("insights").collect())).toEqual([]);
  expect(await frames()).toHaveLength(10);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await frames()).toEqual([]);
}, 60_000);

it("clears only the remote table when a local import shares its frame", async () => {
  const { sourceId, tableId } = await seed();
  const shared = await refresh(sourceId, tableId, null, 1);
  const localSourceId = crypto.randomUUID(),
    localTableId = crypto.randomUUID();
  await user().mutation(api.app.commitBatch, {
    commands: [
      cmd("CreateDataSource", {
        id: localSourceId,
        name: "Files",
        type: "local",
      }),
      cmd("CreateDataTable", {
        id: localTableId,
        dataSourceId: localSourceId,
        name: "Import",
        table: "import.csv",
        dataFrameId: shared,
      }),
    ],
  });
  const clear = (table: string, expectedDataFrameId: string, ws = "w") =>
    t.mutation(internal.host.clearTableCachedData, {
      workspaceId: ws,
      tableId: table,
      expectedDataFrameId,
    });
  const pointer = async (id: string) =>
    (await user().query(api.app.getDataTable, { id }))?.dataFrameId ?? null;

  await expect(clear(localTableId, shared)).rejects.toThrow("fetched again");
  await expect(clear(tableId, shared, "other")).rejects.toThrow("not found");
  // A refresh landed after the caller read the table.
  expect(await clear(tableId, crypto.randomUUID())).toBe(false);
  expect(await pointer(tableId)).toBe(shared);

  expect(await clear(tableId, shared)).toBe(true);
  expect(await pointer(tableId)).toBeNull();
  expect(await pointer(localTableId)).toBe(shared);
  expect((await frames()).map((frame) => frame.id)).toEqual([shared]);
  expect(await claim(shared)).toBe("not queued");

  // A frame nothing else uses goes, and its blob is queued.
  const own = await refresh(sourceId, tableId, null, 2);
  expect(await clear(tableId, own)).toBe(true);
  expect((await frames()).some((frame) => frame.id === own)).toBe(false);
  expect(await claim(own)).toBe("claimable");
});
