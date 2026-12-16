import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import {
  enqueueCleanup,
  resources,
  scanWorkspaceReferenceRows,
  WORKSPACE_REFERENCE_TABLES,
  type WorkspaceReferenceTable,
} from "./cleanup";
import { LIMIT } from "./graph";
import { isResourceReferenceScanCapError } from "./model";

type FrameDoc = Doc<"dataFrames">;
/** Newest first, by the refresh that produced the frame. */
export function byFreshness(a: FrameDoc, b: FrameDoc): number {
  return (
    (b.lastRefreshedAt ?? b.createdAt) - (a.lastRefreshedAt ?? a.createdAt)
  );
}
/**
 * Every frame one owner holds, through the owner's index. `null` when the
 * history exceeds the remaining scan budget. Keep an incomplete history
 * intact so the write can still commit. A remote table's frame can still be
 * cleared from its data source page.
 */
export async function frameHistory(
  ctx: QueryCtx,
  workspaceId: string,
  owner: { insightId: string } | { definitionId: string },
  limit = LIMIT,
): Promise<FrameDoc[] | null> {
  const rows = await (
    "insightId" in owner
      ? ctx.db
          .query("dataFrames")
          .withIndex("by_workspaceId_and_insightId", (q) =>
            q.eq("workspaceId", workspaceId).eq("insightId", owner.insightId),
          )
      : ctx.db
          .query("dataFrames")
          .withIndex("by_workspaceId_and_definitionId", (q) =>
            q
              .eq("workspaceId", workspaceId)
              .eq("definitionId", owner.definitionId),
          )
  ).take(limit + 1);
  return rows.length > limit ? null : rows;
}
/**
 * Prune a frame history down to the frames `keep` names plus anything another
 * artifact, an open draft, or a pending host batch still references. Pruned
 * frames leave the table and their blobs go to the cleanup outbox, which
 * re-checks references before reclaiming. If the reference scan hits its cap
 * nothing is pruned: a leak is recoverable, a lost live frame is not. Returns
 * the ids of the frames that remain.
 */
export async function pruneFrames(
  ctx: MutationCtx,
  workspaceId: string,
  rows: readonly FrameDoc[],
  keep: (frame: FrameDoc) => boolean,
): Promise<Set<string>> {
  const retained = new Set<string>(),
    candidates: FrameDoc[] = [];
  for (const frame of rows)
    if (keep(frame)) retained.add(frame.id);
    else candidates.push(frame);
  if (!candidates.length) return retained;
  let referenced: ReadonlySet<string>;
  try {
    referenced = await externallyReferencedFrameIds(
      ctx,
      workspaceId,
      candidates,
    );
  } catch (error) {
    if (!isResourceReferenceScanCapError(error)) throw error;
    for (const frame of candidates) retained.add(frame.id);
    return retained;
  }
  for (const frame of candidates) {
    if (referenced.has(frame.id)) {
      retained.add(frame.id);
      continue;
    }
    await retireFrame(ctx, workspaceId, frame);
  }
  return retained;
}
async function retireFrame(
  ctx: MutationCtx,
  workspaceId: string,
  frame: FrameDoc,
) {
  await enqueueCleanup(ctx, workspaceId, resources(frame).values());
  await ctx.db.delete(frame._id);
}

/** The name every ephemeral result gets. */
export const SESSION_FRAME_NAME = "Live fetch";
/**
 * Older hosts wrote ephemeral results without a lifecycle. The generated name
 * on a frame bound to nothing identifies them; a table can also be called
 * "Live fetch", but its frames carry a definition and a source.
 */
function isUnmarkedSessionFrame(frame: FrameDoc): boolean {
  return (
    frame.name === SESSION_FRAME_NAME &&
    !frame.insightId &&
    !frame.definitionId &&
    !frame.sourceId
  );
}

/** Frames one expiry transaction handles; the host drains their blobs before the next. */
export const EXPIRY_BATCH = 25;
const EXPIRY_REFERENCE_TABLES = WORKSPACE_REFERENCE_TABLES.filter(
  (table) => table !== "dataFrames",
);
/**
 * Retire one batch of ephemeral frames created before `createdBefore`, oldest
 * first, keeping any that a table, insight, visualization, dashboard, draft, or
 * pending host batch references. Returns the creation time to resume after, or
 * null once the range is exhausted.
 *
 * Ephemeral frames from older hosts expire by the same rules. Those that stay,
 * because they are referenced or too recent, get the `serverSession` lifecycle
 * here, so that one sweep takes them all out of the durable frames' scan cap.
 *
 * Frame rows are not searched for references, so no number of frames can block
 * expiry. A frame row can only name another frame's blob, and the cleanup
 * outbox re-checks that before reclaiming it. Any other table over the scan cap
 * throws: the host reports it and retries on its next sweep.
 */
export async function expireSessionFrames(
  ctx: MutationCtx,
  workspaceId: string,
  createdBefore: number,
  resumeAfter: number,
): Promise<number | null> {
  const marked = await ctx.db
    .query("dataFrames")
    .withIndex("by_workspaceId_and_lifecycle", (q) =>
      q
        .eq("workspaceId", workspaceId)
        .eq("analysis.lifecycle.kind", "serverSession")
        .gt("_creationTime", resumeAfter)
        .lt("_creationTime", createdBefore),
    )
    .take(EXPIRY_BATCH);
  const unmarked = await ctx.db
    .query("dataFrames")
    .withIndex("by_workspaceId_and_name_and_lifecycle", (q) =>
      q
        .eq("workspaceId", workspaceId)
        .eq("name", SESSION_FRAME_NAME)
        .eq("analysis.lifecycle.kind", undefined)
        .gt("_creationTime", resumeAfter),
    )
    .take(EXPIRY_BATCH);
  // Both ranges are in creation order, so one resume point serves them both.
  const batch = [...marked, ...unmarked]
    .sort((a, b) => a._creationTime - b._creationTime)
    .slice(0, EXPIRY_BATCH);
  if (!batch.length) return null;
  const unmarkedIds = new Set(
    unmarked.filter(isUnmarkedSessionFrame).map((frame) => frame._id),
  );
  const markedIds = new Set(marked.map((frame) => frame._id));
  const expired = batch.filter(
    (frame) =>
      frame._creationTime < createdBefore &&
      (markedIds.has(frame._id) || unmarkedIds.has(frame._id)),
  );
  const referenced = await externallyReferencedFrameIds(
    ctx,
    workspaceId,
    expired,
    EXPIRY_REFERENCE_TABLES,
  );
  const retired = expired.filter((frame) => !referenced.has(frame.id));
  for (const frame of retired) await retireFrame(ctx, workspaceId, frame);
  for (const frame of batch)
    if (unmarkedIds.has(frame._id) && !retired.includes(frame))
      await ctx.db.patch(frame._id, {
        analysis: {
          ...(frame.analysis as Record<string, unknown> | null | undefined),
          lifecycle: { kind: "serverSession" },
        },
      });
  return batch.length < EXPIRY_BATCH
    ? null
    : batch[batch.length - 1]!._creationTime;
}

export async function externallyReferencedFrameIds(
  ctx: QueryCtx,
  workspaceId: string,
  candidates: readonly { id: string; storage?: unknown }[],
  tables?: readonly WorkspaceReferenceTable[],
) {
  const referenced = new Set<string>();
  const candidateIds = new Set(candidates.map((candidate) => candidate.id));
  const candidatesByResourceId = new Map<string, Set<string>>();
  for (const candidate of candidates) {
    const storage =
      candidate.storage &&
      typeof candidate.storage === "object" &&
      !Array.isArray(candidate.storage)
        ? (candidate.storage as Record<string, unknown>)
        : null;
    const resourceIds = [
      candidate.id,
      ...(storage?.type === "file" && typeof storage.key === "string"
        ? [storage.key]
        : []),
    ];
    for (const resourceId of resourceIds) {
      const frameIds = candidatesByResourceId.get(resourceId) ?? new Set();
      frameIds.add(candidate.id);
      candidatesByResourceId.set(resourceId, frameIds);
    }
  }
  const add = (rows: unknown[]) => {
    for (const resource of resources(rows).values()) {
      if (resource.kind !== "frame") continue;
      for (const frameId of candidatesByResourceId.get(resource.resourceId) ??
        [])
        referenced.add(frameId);
    }
  };

  const scanned = await scanWorkspaceReferenceRows(
    ctx,
    workspaceId,
    (table, rows) =>
      table === "dataFrames"
        ? rows.map((row) => {
            if (!row || typeof row !== "object" || Array.isArray(row))
              return row;
            const object = row as Record<string, unknown>;
            return typeof object.id === "string" && candidateIds.has(object.id)
              ? { ...object, storage: undefined }
              : row;
          })
        : rows,
    tables,
  );
  for (const { rows } of scanned) add(rows);
  return referenced;
}
