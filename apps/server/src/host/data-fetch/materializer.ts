/** Internal immutable DataFrame materialization lifecycle for Insight execution. */
import {
  extractColumnAliasComponents,
  type DataFrameStorage,
} from "@dashframe/engine";
import type {
  ColumnType,
  DataTable,
  Field,
  InsightFetchDefinition,
  InsightFetchReady,
  InsightPresentation,
  InsightSourceGeneration,
  UUID,
} from "@dashframe/types";

import { loadTableOnce } from "@dashframe/engine-server/load-table-once";

import type { HostContext, HostDataPlaneRuntime } from "../context";
import { tableFromIPC } from "apache-arrow";
import {
  acquireNativeTransfer,
  TransferBudget,
  type TransferLimits,
} from "./transfer";
import { PublishedSourceMaterializationError } from "./published-source-error";
import { computeFrameLineage, type FrameLineage } from "./lineage";
import { CoalescedOperation, supportsStreaming } from "./streaming";

export type EffectiveInsightDefinition = InsightFetchDefinition & {
  limit?: number;
  source?: { sourceType: "dataTable" | "insight"; sourceId: UUID };
  /** Internal provenance: runtime controls changed the saved dimension selection. */
  runtimeDimensionsChanged?: true;
  /** Internal provenance: runtime controls explicitly replaced the saved sort. */
  runtimeSortOverride?: true;
  /**
   * Internal: a caller-supplied preview definition. Unknown `selectedFields`
   * or `sorts` fail compilation by name instead of being silently dropped.
   */
  validateReferences?: true;
  /** Transient chart grouping for this invocation only. Never persisted. */
  presentation?: InsightPresentation;
  /** Keep at most this many result rows and report how many there were. */
  sampleRows?: number;
};

export type MaterializationTarget =
  /**
   * `exclusive`: the frame is the caller's alone. The request neither joins
   * nor leaves behind a coalesced or replayed operation, so no other request
   * receives its frame id and the caller may remove the frame once read.
   */
  | { kind: "ephemeral"; exclusive?: true }
  | { kind: "refresh"; restTableIds?: readonly UUID[] }
  | { kind: "transient" }
  | { kind: "saved"; insightId: UUID };

export class TableRefreshError extends Error {
  constructor(
    readonly tableId: UUID,
    cause: unknown,
  ) {
    super("TABLE_REFRESH_FAILED", { cause });
  }
}

export type SourceGeneration = {
  table: DataTable;
  arrow?: Uint8Array;
  batches?: AsyncIterable<Uint8Array>;
  fields: Field[];
  rowCount: number;
  provenance: { connectorKind: string; bindingVersion: string };
  existingFrameId?: UUID;
  /** Set when the source is another Insight's result. */
  lineage?: FrameLineage;
};

export type PendingFrame = {
  id: UUID;
  fieldIds: UUID[];
  rowCount: number;
  schema: InsightFetchReady["schema"];
  /** Present on query results; a table's own frame needs none. */
  lineage?: FrameLineage;
};

export type PublishMaterialization = {
  target: MaterializationTarget;
  sources: Array<{ source: SourceGeneration; frame: PendingFrame }>;
  result: PendingFrame;
  definitionFingerprint: string;
  provenance: InsightFetchReady["provenance"];
  fetchedAt: number;
};

function assertPersistedSourceRefreshable(target: MaterializationTarget): void {
  if (target.kind === "refresh") throw new Error("SOURCE_NOT_REFRESHABLE");
}

function recordExistingSourceGeneration(
  generations: InsightSourceGeneration[],
  source: SourceGeneration,
): void {
  if (!source.existingFrameId || typeof source.table.lastFetchedAt !== "number")
    return;
  generations.push({
    tableId: source.table.id,
    dataFrameId: source.existingFrameId,
    lastFetchedAt: source.table.lastFetchedAt,
  });
}

function fieldsFromInsightResult(
  schema: InsightFetchReady["schema"],
  tableId: UUID,
): Field[] {
  return schema.map((field) => {
    const parsed = extractColumnAliasComponents(field.id);
    if (!parsed) throw new Error("SOURCE_SCHEMA_CHANGED");
    const id = `${parsed.uuid}${
      parsed.instanceIndex > 0 ? `_j${parsed.instanceIndex}` : ""
    }` as UUID;
    return {
      ...field,
      id,
      type: field.type as ColumnType,
      tableId,
      columnName: field.id,
    };
  });
}

export interface InsightMaterializerDependencies {
  storage(ctx: HostContext): DataFrameStorage;
  runtime(ctx: HostContext): HostDataPlaneRuntime;
  resolveSource(
    ctx: HostContext,
    tableId: UUID,
    signal?: AbortSignal,
    batchBytes?: number,
    preferPublished?: boolean,
    restOnly?: boolean,
  ): Promise<SourceGeneration>;
  resolveInsight(
    ctx: HostContext,
    insightId: UUID,
  ): Promise<EffectiveInsightDefinition>;
  compile(args: {
    insight: EffectiveInsightDefinition;
    tables: Map<UUID, DataTable>;
  }): string;
  inspect(
    arrow: Uint8Array,
    context: {
      insight: EffectiveInsightDefinition;
      tables: Map<UUID, DataTable>;
    },
  ): {
    rowCount: number;
    schema: InsightFetchReady["schema"];
  };
  publish(
    ctx: HostContext,
    materialization: PublishMaterialization,
  ): Promise<void>;
  fingerprint(args: {
    insight: EffectiveInsightDefinition;
    sources: SourceGeneration[];
  }): string;
  coalescingScope(
    ctx: HostContext,
    target: MaterializationTarget,
    insight: EffectiveInsightDefinition,
  ): string | Promise<string>;
  completedReplayScope?(
    initialScope: string,
    result: InsightFetchReady,
  ): string | undefined;
  /** Caller-independent deadline for shared hosted provider work. */
  sharedOperationTimeoutMs: number;
  /** Briefly reuse a completed result for sibling consumers of one render. */
  completedReplayMs?: number;
  transferLimits?: TransferLimits;
  transferCompleted?(summary: {
    bytes: number;
    batches: number;
    rows: number;
    durationMs: number;
    outcome: "ready" | "failed";
  }): void;
  uuid(): UUID;
  now(): number;
  tableName(frameId: UUID): string;
}

export interface InsightMaterializer {
  materialize(args: {
    ctx: HostContext;
    target: MaterializationTarget;
    insight: EffectiveInsightDefinition;
  }): Promise<InsightFetchReady>;
}

function withPublishedSourceGenerations(
  error: unknown,
  generations: readonly InsightSourceGeneration[],
): unknown {
  if (!generations.length) return error;
  return new PublishedSourceMaterializationError(error, generations);
}

/**
 * Creates the lifecycle owner. A short completed-result replay lets sibling
 * widgets share one immutable frame without turning this into a durable cache.
 */
export function createInsightMaterializer(
  dependencies: InsightMaterializerDependencies,
): InsightMaterializer {
  const inFlight = new Map<string, CoalescedOperation<InsightFetchReady>>();
  const replayMs = dependencies.completedReplayMs ?? 5_000;
  const remember = (
    key: string,
    operation: CoalescedOperation<InsightFetchReady>,
  ) => {
    if (inFlight.size >= 128) inFlight.delete(inFlight.keys().next().value!);
    inFlight.set(key, operation);
  };
  const forgetLater = (
    key: string,
    operation: CoalescedOperation<InsightFetchReady>,
  ) =>
    setTimeout(() => {
      if (inFlight.get(key) === operation) inFlight.delete(key);
    }, replayMs);

  const start = (
    key: string,
    args: Parameters<InsightMaterializer["materialize"]>[0],
    share = true,
  ): Promise<InsightFetchReady> => {
    const streaming = supportsStreaming(args.ctx);
    if (streaming && args.ctx.requestSignal?.aborted)
      return Promise.reject(args.ctx.requestSignal.reason);
    const waiterSignal = streaming ? args.ctx.requestSignal : undefined;
    const existing = share ? inFlight.get(key) : undefined;
    if (existing) {
      if (existing.joinable) return existing.wait(waiterSignal);
      const restart = () => {
        if (inFlight.get(key) === existing) inFlight.delete(key);
        return start(key, args);
      };
      return existing.promise.then(
        () => restart(),
        () => restart(),
      );
    }

    const runtime = dependencies.runtime(args.ctx);
    const identity = runtime.coalescingIdentity ?? runtime;

    // No caller's disconnect may cancel work a sibling is waiting on. Every
    // caller retains its workspace lease until this promise settles; the
    // independent deadline bounds provider work. Other capabilities still
    // come from the first caller's admitted context.
    const sharedLifetime =
      !streaming && args.ctx.requestSignal ? new AbortController() : undefined;
    const sharedDeadline = sharedLifetime
      ? setTimeout(
          () =>
            sharedLifetime.abort(
              new Error("Materialization deadline exceeded"),
            ),
          dependencies.sharedOperationTimeoutMs,
        )
      : undefined;
    const sharedArgs = {
      ...args,
      ctx: {
        ...args.ctx,
        requestSignal: sharedLifetime?.signal,
      },
    };
    const replayKeys = new Set([key]);
    const operation: CoalescedOperation<InsightFetchReady> =
      new CoalescedOperation((signal) => {
        const transfer = new TransferBudget(
          dependencies.transferLimits,
          streaming ? signal : sharedArgs.ctx.requestSignal,
        );
        const operationArgs = {
          ...sharedArgs,
          ctx: { ...sharedArgs.ctx, requestSignal: transfer.signal },
        };
        let release: (() => void) | undefined;
        return (async () => {
          if (runtime.nativeTransfer)
            release = await acquireNativeTransfer(identity, transfer.signal);
          transfer.check();
          return materializeOnce(
            dependencies,
            operationArgs,
            [],
            [],
            [],
            transfer,
            // A presentation reads published source generations rather than
            // pulling the source again. The empty chart's suggestion
            // thumbnails rely on this to never cost a live connector fetch.
            operationArgs.insight.presentation !== undefined,
          );
        })()
          .then(
            (result) => {
              if (share && replayMs > 0) {
                // Remote publication advances its own source generation. Install the
                // replay alias before resolving callers so an immediate sibling sees
                // the immutable result under the exact generation it published. Never
                // re-read mutable metadata here: a concurrent refresh may already have
                // advanced beyond the generation that produced this result.
                let settledKey: string | undefined;
                try {
                  settledKey = dependencies.completedReplayScope?.(key, result);
                } catch {
                  // Replay is best-effort and must not fail a completed publication.
                }
                if (
                  settledKey !== undefined &&
                  settledKey !== key &&
                  !inFlight.has(settledKey)
                ) {
                  replayKeys.add(settledKey);
                  remember(settledKey, operation);
                }
              }
              reportTransfer(dependencies, transfer, "ready");
              return result;
            },
            (error) => {
              reportTransfer(dependencies, transfer, "failed");
              throw error;
            },
          )
          .finally(() => {
            if (sharedDeadline !== undefined) clearTimeout(sharedDeadline);
            transfer.close();
            release?.();
          });
      });
    if (!share) return operation.wait(waiterSignal);
    remember(key, operation);
    const clear = () => {
      for (const replayKey of replayKeys) {
        if (inFlight.get(replayKey) === operation) inFlight.delete(replayKey);
      }
    };
    operation.promise.then(() => {
      if (replayMs <= 0) clear();
      else
        for (const replayKey of replayKeys) forgetLater(replayKey, operation);
    }, clear);
    return operation.wait(waiterSignal);
  };

  return {
    materialize(args) {
      if (
        (args.target.kind === "ephemeral" && args.target.exclusive) ||
        (args.target.kind === "refresh" && args.target.restTableIds)
      )
        return start("", args, false);
      const scope = dependencies.coalescingScope(
        args.ctx,
        args.target,
        args.insight,
      );
      return typeof scope === "string"
        ? start(scope, args)
        : scope.then((key) => start(key, args));
    },
  };
}

function refreshReceipt(
  sources: PublishMaterialization["sources"],
  expectedCount: number,
) {
  // A refresh creates no separate result frame. Use the first generation
  // as the receipt for the single publication of all sources.
  const first = sources[0];
  if (!first || sources.length !== expectedCount)
    throw new Error("TARGET_NOT_READY");
  return first;
}

function sourceGenerations(
  sources: PublishMaterialization["sources"],
  fetchedAt: number,
) {
  return sources.map(({ source, frame }) => ({
    tableId: source.table.id,
    dataFrameId: frame.id,
    lastFetchedAt: fetchedAt,
  }));
}

type TransientResult = {
  id: UUID;
  registered: boolean;
  lineage?: FrameLineage;
};

async function materializeOnce(
  dependencies: InsightMaterializerDependencies,
  args: {
    ctx: HostContext;
    target: MaterializationTarget;
    insight: EffectiveInsightDefinition;
  },
  ancestry: readonly UUID[] = [],
  transientResults: TransientResult[] = [],
  publishedSourceGenerations: InsightSourceGeneration[] = [],
  transfer: TransferBudget,
  preferPublishedSources = false,
): Promise<InsightFetchReady> {
  const storage = dependencies.storage(args.ctx);
  const runtime = dependencies.runtime(args.ctx);

  const created: Array<{ id: UUID; registered: boolean }> = [];
  let publicationAttempted = false;
  const batch =
    args.target.kind === "refresh" ? args.target.restTableIds : undefined;
  let activeTable: UUID | undefined;
  try {
    const tableIds = batch ?? referencedTableIds(args.insight);
    const sources: SourceGeneration[] = [];
    // An upstream Insight can itself materialize data. Resolve sequentially
    // so a failed source never leaves a sibling materialization running.
    for (const tableId of tableIds) {
      activeTable = tableId;
      sources.push(
        await resolveMaterializationSource(
          dependencies,
          args,
          tableId,
          ancestry,
          transientResults,
          publishedSourceGenerations,
          transfer,
          preferPublishedSources,
        ),
      );
    }
    for (const source of sources) {
      activeTable = source.table.id;
      assertSourceSchema(source);
      // Connector discovery may regenerate Field ids on every request. The
      // persisted DataTable schema owns stable identity; once structure is
      // proven equal, every published generation must carry those canonical
      // fields rather than the connector's throwaway ids.
      source.fields = source.table.fields.map((field) => ({ ...field }));
    }

    const pendingSources: PublishMaterialization["sources"] = [];
    const tables = new Map<UUID, DataTable>();
    // Frames are immutable per id: a table already loaded under that id holds
    // the same bytes, so only an unloaded generation needs importing.
    const reused: SourceGeneration[] = [];
    for (const source of sources) {
      activeTable = source.table.id;
      if (source.existingFrameId) {
        assertPersistedSourceRefreshable(args.target);
        await registerUnloadedFrame(
          storage,
          runtime,
          dependencies,
          source,
          transfer,
          reused,
        );
        tables.set(source.table.id, source.table);
        recordExistingSourceGeneration(publishedSourceGenerations, source);
        continue;
      }
      const frameId = dependencies.uuid();
      // Track before save: storage implementations are required to save
      // atomically, but cleanup still attempts deletion if an implementation
      // reports failure after making the generation visible.
      created.push({ id: frameId, registered: false });
      await saveSource(storage, runtime, frameId, source, transfer, args.ctx);
      // Registration may succeed before its wrapper discards a cancelled
      // request's result, so cleanup must assume the catalog entry exists.
      created.at(-1)!.registered = true;
      await registerStoredFrame(
        storage,
        runtime,
        dependencies.tableName(frameId),
        frameId,
        transfer.signal,
        source.arrow,
      );
      const frame = pendingFrame(frameId, source.fields, source.rowCount);
      pendingSources.push({ source, frame });
      tables.set(source.table.id, { ...source.table, dataFrameId: frameId });
    }

    activeTable = undefined;
    if (args.target.kind === "refresh") {
      const refreshed = refreshReceipt(pendingSources, batch?.length ?? 1);
      const fetchedAt = dependencies.now();
      const definitionFingerprint = dependencies.fingerprint({
        insight: args.insight,
        sources,
      });
      transfer.check();
      publicationAttempted = true;
      await dependencies.publish(args.ctx, {
        target: args.target,
        sources: pendingSources,
        result: refreshed.frame,
        definitionFingerprint,
        provenance: refreshed.source.provenance,
        fetchedAt,
      });
      publishedSourceGenerations.push(
        ...sourceGenerations(pendingSources, fetchedAt),
      );
      return {
        status: "ready",
        dataFrameId: refreshed.frame.id,
        schema: refreshed.frame.schema,
        rowCount: refreshed.frame.rowCount,
        definitionFingerprint,
        provenance: refreshed.source.provenance,
        fetchedAt,
        sourceGenerations: publishedSourceGenerations,
      };
    }

    const sql = dependencies.compile({ insight: args.insight, tables });
    if (!sql) throw new Error("FETCH_COMPILE_FAILED");
    const resultId = dependencies.uuid();
    created.push({ id: resultId, registered: false });
    const query = { dependencies, storage, runtime, transfer };
    const sampled = await reloadingEvicted(query, reused, (onQueryError) =>
      countSampledRows(query, args.insight, tables, onQueryError),
    );
    const result = await reloadingEvicted(query, reused, (onQueryError) =>
      saveResult({
        ...query,
        insight: args.insight,
        tables,
        sql,
        resultId,
        onQueryError,
      }),
    );
    result.lineage = computeFrameLineage({
      insight: args.insight,
      tables,
      columnIds: result.schema.map(({ id }) => id),
      upstream: sources.find(
        ({ table }) => table.id === args.insight.baseTableId,
      )?.lineage,
    });
    // Keep upstream's conservative cleanup for wrappers that register then
    // discard a result when a request is cancelled.
    created.at(-1)!.registered = true;
    await registerStoredFrame(
      storage,
      runtime,
      dependencies.tableName(resultId),
      resultId,
      transfer.signal,
    );

    const fetchedAt = dependencies.now();
    const definitionFingerprint = dependencies.fingerprint({
      insight: args.insight,
      sources,
    });
    const provenance = sources[0]?.provenance;
    if (!provenance) throw new Error("TARGET_NOT_READY");
    if (args.target.kind !== "transient") {
      // Intermediate results are no longer needed once the outer query has
      // produced its bytes. Retire them before publishing the outer pointer so
      // a cleanup failure cannot leave committed rows pointing at rolled-back
      // files.
      await cleanupTransientFrames(
        storage,
        runtime,
        dependencies,
        transientResults,
      );
    }
    transfer.check();
    publicationAttempted = true;
    await dependencies.publish(args.ctx, {
      target: args.target,
      sources: pendingSources,
      result,
      definitionFingerprint,
      provenance,
      fetchedAt,
    });
    publishedSourceGenerations.push(
      ...sourceGenerations(pendingSources, fetchedAt),
    );
    if (args.target.kind === "transient") {
      transientResults.push({
        id: result.id,
        registered: true,
        lineage: result.lineage,
      });
    }
    return {
      status: "ready",
      dataFrameId: result.id,
      schema: result.schema,
      rowCount: result.rowCount,
      ...sampled,
      definitionFingerprint,
      provenance,
      fetchedAt,
      sourceGenerations: publishedSourceGenerations,
    };
  } catch (error) {
    // A failed response cannot prove the native mutation failed. Its commit
    // may already reference any pending generation, or still be in flight.
    // Retain bytes and registrations after publication starts; unresolved
    // attempts may leave orphans until a future reconciliation pass.
    await cleanupFailedMaterialization(
      storage,
      runtime,
      dependencies,
      args.target,
      created,
      transientResults,
      publicationAttempted,
      error,
    );
    if (batch && activeTable) throw new TableRefreshError(activeTable, error);
    throw withPublishedSourceGenerations(error, publishedSourceGenerations);
  }
}

async function cleanupFailedMaterialization(
  storage: DataFrameStorage,
  runtime: HostDataPlaneRuntime,
  dependencies: InsightMaterializerDependencies,
  target: MaterializationTarget,
  created: Array<{ id: UUID; registered: boolean }>,
  transientResults: TransientResult[],
  publicationAttempted: boolean,
  error: unknown,
): Promise<void> {
  // A table-generation conflict definitively rejected the entire transaction.
  if (!publicationAttempted || error instanceof TableRefreshError)
    await cleanupNewFrames(storage, runtime, dependencies, created);
  if (target.kind === "transient") return;
  await cleanupNewFrames(storage, runtime, dependencies, transientResults);
  transientResults.length = 0;
}

async function resolveMaterializationSource(
  dependencies: InsightMaterializerDependencies,
  args: {
    ctx: HostContext;
    target: MaterializationTarget;
    insight: EffectiveInsightDefinition;
  },
  tableId: UUID,
  ancestry: readonly UUID[],
  transientResults: TransientResult[],
  publishedSourceGenerations: InsightSourceGeneration[],
  transfer: TransferBudget,
  preferPublishedSources: boolean,
): Promise<SourceGeneration> {
  if (
    tableId !== args.insight.baseTableId ||
    args.insight.source?.sourceType !== "insight"
  )
    return dependencies.resolveSource(
      args.ctx,
      tableId,
      transfer.signal,
      transfer.limits.batchBytes,
      preferPublishedSources,
      args.target.kind === "refresh" && !!args.target.restTableIds,
    );
  if (ancestry.includes(tableId) || ancestry.length >= 16)
    throw new Error("TARGET_NOT_READY");
  const upstream = await dependencies.resolveInsight(args.ctx, tableId);
  const ready = await materializeOnce(
    dependencies,
    { ctx: args.ctx, target: { kind: "transient" }, insight: upstream },
    [...ancestry, tableId],
    transientResults,
    publishedSourceGenerations,
    transfer,
    preferPublishedSources,
  );
  const arrow = await loadFallback(
    dependencies.storage(args.ctx),
    dependencies.runtime(args.ctx),
    ready.dataFrameId,
  );
  const fields = fieldsFromInsightResult(ready.schema, tableId);
  return {
    table: {
      id: tableId,
      dataSourceId: tableId,
      name: `Insight ${tableId}`,
      table: dependencies.tableName(ready.dataFrameId),
      fields,
      metrics: [],
      dataFrameId: ready.dataFrameId,
      createdAt: ready.fetchedAt,
    },
    arrow,
    fields,
    rowCount: ready.rowCount,
    provenance: ready.provenance,
    existingFrameId: ready.dataFrameId,
    lineage: transientResults.find(({ id }) => id === ready.dataFrameId)
      ?.lineage,
  };
}

async function cleanupTransientFrames(
  storage: DataFrameStorage,
  runtime: HostDataPlaneRuntime,
  dependencies: InsightMaterializerDependencies,
  frames: Array<{ id: UUID; registered: boolean }>,
): Promise<void> {
  for (const frame of [...frames].reverse()) {
    if (frame.registered && runtime.unregisterTable) {
      await runtime.unregisterTable(dependencies.tableName(frame.id));
    }
    await storage.delete(frame.id);
  }
  frames.length = 0;
}

function referencedTableIds(insight: EffectiveInsightDefinition): UUID[] {
  const ids = [
    insight.baseTableId,
    ...(insight.joins ?? []).map((join) => join.rightTableId),
  ];
  return [...new Set(ids)];
}

function pendingFrame(
  id: UUID,
  fields: Field[],
  rowCount: number,
): PendingFrame {
  return {
    id,
    fieldIds: fields.map((field) => field.id),
    rowCount,
    schema: fields.map((field) => ({
      id: field.id,
      name: field.columnName ?? field.name,
      type: field.type,
    })),
  };
}

function assertSourceSchema(source: SourceGeneration): void {
  const persisted = source.table.fields.map((field) => ({
    name: field.columnName ?? field.name,
    type: field.type,
  }));
  const actual = source.fields.map((field) => ({
    name: field.columnName ?? field.name,
    type: field.type,
  }));
  if (
    persisted.length === 0 ||
    persisted.length !== actual.length ||
    persisted.some(
      (field, index) =>
        field.name !== actual[index]?.name ||
        field.type !== actual[index]?.type,
    )
  ) {
    throw new Error("SOURCE_SCHEMA_CHANGED");
  }
}

async function cleanupNewFrames(
  storage: DataFrameStorage,
  runtime: HostDataPlaneRuntime,
  dependencies: InsightMaterializerDependencies,
  created: Array<{ id: UUID; registered: boolean }>,
): Promise<void> {
  await Promise.allSettled(
    [...created]
      .reverse()
      .flatMap((frame) => [
        ...(frame.registered && runtime.unregisterTable
          ? [runtime.unregisterTable(dependencies.tableName(frame.id))]
          : []),
        storage.delete(frame.id),
      ]),
  );
}

function reportTransfer(
  dependencies: InsightMaterializerDependencies,
  transfer: TransferBudget,
  outcome: "ready" | "failed",
) {
  if (transfer.batches === 0) return;
  try {
    dependencies.transferCompleted?.({
      bytes: transfer.bytes,
      batches: transfer.batches,
      rows: transfer.rows,
      durationMs: Date.now() - transfer.started,
      outcome,
    });
  } catch {
    /* Observability must never change a publication outcome. */
  }
}

async function* inspectSourceBatches(
  source: SourceGeneration,
  transfer: TransferBudget,
  ctx: HostContext,
) {
  for await (const bytes of source.batches!) {
    transfer.check();
    const table = tableFromIPC(bytes);
    transfer.consume(bytes, table.numRows);
    source.rowCount += table.numRows;
    try {
      ctx.onMaterializationProgress?.({
        phase: "source",
        rows: transfer.rows,
        bytes: transfer.bytes,
        elapsedMs: Date.now() - transfer.started,
      });
    } catch {
      // Observability must never change materialization behavior.
    }
    yield bytes;
  }
}

export async function registerStoredFrame(
  storage: DataFrameStorage,
  runtime: HostDataPlaneRuntime,
  name: string,
  id: UUID,
  signal?: AbortSignal,
  fallback?: Uint8Array,
): Promise<void> {
  signal?.throwIfAborted();
  // Stream only where streaming is real. The hosted backing joins the chunks
  // at its worker seam, so feeding it a stream would re-read bytes this caller
  // may already be holding in `fallback` and buy nothing for it.
  if (storage.stream && runtime.nativeTransfer) {
    await runtime.registerArrowStream(name, storage.stream(id), signal);
  } else if (storage.loadBatches && runtime.nativeTransfer) {
    await runtime.registerArrowBatches(name, storage.loadBatches(id), signal);
  } else {
    const bytes = fallback ?? (await storage.load(id));
    if (!bytes) throw new Error("TARGET_NOT_READY");
    // The load above is the slow part; a caller that gave up during it must
    // not still have a table registered on its behalf afterwards.
    await runtime.registerArrowTable(name, bytes, signal);
  }
}

function registerExistingFrame(
  storage: DataFrameStorage,
  runtime: HostDataPlaneRuntime,
  dependencies: InsightMaterializerDependencies,
  source: SourceGeneration,
  transfer: TransferBudget,
): Promise<void> {
  const id = source.existingFrameId!;
  return registerStoredFrame(
    storage,
    runtime,
    dependencies.tableName(id),
    id,
    transfer.signal,
    source.arrow,
  );
}

/** Imports a stored generation unless loaded; records it in `reused` if so. */
async function registerUnloadedFrame(
  storage: DataFrameStorage,
  runtime: HostDataPlaneRuntime,
  dependencies: InsightMaterializerDependencies,
  source: SourceGeneration,
  transfer: TransferBudget,
  reused: SourceGeneration[],
): Promise<void> {
  let imported = false;
  await loadTableOnce(
    runtime,
    runtime.coalescingIdentity ?? runtime,
    dependencies.tableName(source.existingFrameId!),
    () => {
      imported = true;
      return registerExistingFrame(
        storage,
        runtime,
        dependencies,
        source,
        transfer,
      );
    },
  );
  if (!imported) reused.push(source);
}

/**
 * Cleanup may drop a reused table between its `hasTable` check and the query.
 * Only when the query itself failed on a missing table, re-import whatever was
 * evicted and retry exactly once; any other failure surfaces unchanged.
 */
async function reloadingEvicted<T>(
  { dependencies, storage, runtime, transfer }: QueryRun,
  reused: readonly SourceGeneration[],
  run: (onQueryError: (error: unknown) => void) => Promise<T>,
): Promise<T> {
  let queryError: { error: unknown } | undefined;
  try {
    return await run((error) => {
      queryError = { error };
    });
  } catch (error) {
    if (!queryError || !isMissingTableError(queryError.error)) throw error;
    const evicted = reused.filter(
      (source) =>
        !runtime.hasTable(dependencies.tableName(source.existingFrameId!)),
    );
    if (!evicted.length || transfer.signal.aborted) throw error;
    for (const source of evicted)
      await registerExistingFrame(
        storage,
        runtime,
        dependencies,
        source,
        transfer,
      );
    return run(() => {});
  }
}

/** Native DuckDB names the missing catalog entry; the hosted sandbox only reports a failed query. */
function isMissingTableError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    /Catalog Error:.*does not exist/i.test(message) ||
    message === "SANDBOX_QUERY_FAILED"
  );
}

type QueryRun = {
  dependencies: InsightMaterializerDependencies;
  storage: DataFrameStorage;
  runtime: HostDataPlaneRuntime;
  transfer: TransferBudget;
};

type SaveResultArgs = QueryRun & {
  insight: EffectiveInsightDefinition;
  tables: Map<UUID, DataTable>;
  sql: string;
  resultId: UUID;
  /** Sees only failures raised by query execution, not inspection or storage. */
  onQueryError?: (error: unknown) => void;
};

/** Reports errors raised by the query stream itself, not by its consumer. */
async function* reportingQueryErrors(
  batches: AsyncIterable<Uint8Array>,
  onError: ((error: unknown) => void) | undefined,
): AsyncGenerator<Uint8Array> {
  try {
    for await (const bytes of batches) yield bytes;
  } catch (error) {
    onError?.(error);
    throw error;
  }
}

/** How many rows a sampled insight has in all; empty for a full result. */
async function countSampledRows(
  { dependencies, runtime, transfer }: QueryRun,
  { sampleRows, ...insight }: EffectiveInsightDefinition,
  tables: Map<UUID, DataTable>,
  onQueryError: (error: unknown) => void,
): Promise<{ totalRowCount?: number }> {
  if (sampleRows === undefined) return {};
  const sql = `SELECT COUNT(*) AS "count" FROM (${dependencies.compile({ insight, tables })})`;
  const counted = await runtime
    .queryArrow(sql, [], transfer.signal)
    .catch((error: unknown) => {
      onQueryError(error);
      throw error;
    });
  return {
    totalRowCount: Number(tableFromIPC(counted).getChild("count")?.get(0)),
  };
}

async function saveResult(args: SaveResultArgs): Promise<PendingFrame> {
  const {
    dependencies,
    storage,
    runtime,
    insight,
    tables,
    sql,
    resultId,
    transfer,
    onQueryError,
  } = args;
  let schema: InsightFetchReady["schema"] | undefined;
  let rowCount = 0;
  if (
    storage.saveBatches &&
    (storage.stream || storage.loadBatches) &&
    runtime.nativeTransfer
  ) {
    await transfer.admit(storage);
    async function* inspectedBatches() {
      for await (const bytes of reportingQueryErrors(
        runtime.queryArrowBatches(sql, [], transfer.signal),
        onQueryError,
      )) {
        const inspected = dependencies.inspect(bytes, { insight, tables });
        if (
          schema &&
          JSON.stringify(schema) !== JSON.stringify(inspected.schema)
        )
          throw new Error("SOURCE_SCHEMA_CHANGED");
        schema = inspected.schema;
        rowCount += inspected.rowCount;
        transfer.consume(bytes, inspected.rowCount);
        yield bytes;
      }
    }
    await storage.saveBatches(resultId, inspectedBatches());
    if (!schema) throw new Error("SOURCE_SCHEMA_CHANGED");
  } else {
    // Same deadline as the batched branch above. The hosted facade drops the
    // signal on purpose (a request cannot cancel shared work); on the native
    // binding this is what stops a query the materialization has given up on.
    const bytes = await runtime
      .queryArrow(sql, [], transfer.signal)
      .catch((error: unknown) => {
        onQueryError?.(error);
        throw error;
      });
    const inspected = dependencies.inspect(bytes, { insight, tables });
    schema = inspected.schema;
    rowCount = inspected.rowCount;
    await storage.save(resultId, bytes);
  }
  return {
    id: resultId,
    schema,
    rowCount,
    fieldIds: schema.map((field) => field.id),
  };
}

async function loadFallback(
  storage: DataFrameStorage,
  runtime: HostDataPlaneRuntime,
  id: UUID,
): Promise<Uint8Array | undefined> {
  if ((storage.stream || storage.loadBatches) && runtime.nativeTransfer)
    return undefined;
  const bytes = await storage.load(id);
  if (!bytes) throw new Error("TARGET_NOT_READY");
  return bytes;
}

async function saveSource(
  storage: DataFrameStorage,
  runtime: HostDataPlaneRuntime,
  id: UUID,
  source: SourceGeneration,
  transfer: TransferBudget,
  ctx: HostContext,
): Promise<void> {
  if (!source.batches) {
    if (!source.arrow) throw new Error("TARGET_NOT_READY");
    // Native compatibility adapters still allocate one buffered source. Count
    // that transfer before saving, including source-only refreshes; hosted
    // runtimes keep their existing independent ceilings.
    if (runtime.nativeTransfer) {
      await transfer.admit(storage);
      transfer.consumeBuffered(source.arrow, source.rowCount);
    }
    await storage.save(id, source.arrow);
    return;
  }
  // A batched source is a native-transfer path end to end: the hosted backing
  // joins chunks at its worker seam, so accepting batches there would consume
  // and persist the source only to reload the whole frame afterwards.
  if (
    !storage.saveBatches ||
    (!storage.stream && !storage.loadBatches) ||
    !runtime.nativeTransfer
  )
    throw new Error("TARGET_NOT_READY");
  await transfer.admit(storage);
  source.rowCount = 0;
  await storage.saveBatches(id, inspectSourceBatches(source, transfer, ctx));
}
