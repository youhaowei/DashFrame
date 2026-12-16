import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import {
  enqueueCleanup,
  resources,
  scanWorkspaceReferenceRows,
} from "./cleanup";
import { type FrameBudget, LIMIT } from "./graph";
import { getDocumentSize } from "convex/values";
import { isResourceReferenceScanCapError } from "./model";

type FrameDoc = Doc<"dataFrames">;
/** Newest first, by the refresh that produced the frame. */
export function byFreshness(a: FrameDoc, b: FrameDoc): number {
  return (
    (b.lastRefreshedAt ?? b.createdAt) - (a.lastRefreshedAt ?? a.createdAt)
  );
}
/** What a frame belongs to: an insight, a data table, or a data source. */
export type FrameOwner =
  | { insightId: string }
  | { definitionId: string }
  | { sourceId: string };
/** One owner's frames through its index, oldest first. */
export function ownerFrames(
  ctx: QueryCtx,
  workspaceId: string,
  owner: FrameOwner,
) {
  const frames = ctx.db.query("dataFrames");
  if ("insightId" in owner)
    return frames.withIndex("by_workspaceId_and_insightId", (q) =>
      q.eq("workspaceId", workspaceId).eq("insightId", owner.insightId),
    );
  if ("definitionId" in owner)
    return frames.withIndex("by_workspaceId_and_definitionId", (q) =>
      q.eq("workspaceId", workspaceId).eq("definitionId", owner.definitionId),
    );
  return frames.withIndex("by_workspaceId_and_sourceId", (q) =>
    q.eq("workspaceId", workspaceId).eq("sourceId", owner.sourceId),
  );
}
/**
 * Every frame one owner holds. `null` when the history exceeds the remaining
 * scan budget, so a caller that needs all of it can leave it intact.
 */
export async function frameHistory(
  ctx: QueryCtx,
  workspaceId: string,
  owner: FrameOwner,
  limit = LIMIT,
): Promise<FrameDoc[] | null> {
  const rows = await ownerFrames(ctx, workspaceId, owner).take(limit + 1);
  return rows.length > limit ? null : rows;
}
/** The referenced frame ids, or null when the reference scan hits its cap. */
async function referencedOrCapped(ctx: QueryCtx, workspaceId: string) {
  try {
    return await referencedFrameIds(ctx, workspaceId);
  } catch (error) {
    if (!isResourceReferenceScanCapError(error)) throw error;
    return null;
  }
}
/**
 * Prune a frame history down to the frames `keep` names plus anything another
 * artifact, an open draft, or a pending host batch still references. Pruned
 * frames leave the table and their blobs go to the cleanup outbox, which
 * re-checks references before reclaiming. If the reference scan hits its cap
 * nothing is pruned and the result is null: a leak is recoverable, a lost live
 * frame is not. Otherwise returns the ids of the frames that must stay. Frames
 * past the budget stay too but are not in it, so a caller that deletes their
 * owner must schedule the rest.
 */
export async function pruneFrames(
  ctx: MutationCtx,
  workspaceId: string,
  rows: readonly FrameDoc[],
  keep: (frame: FrameDoc) => boolean,
  budget: FrameBudget,
): Promise<Set<string> | null> {
  if (rows.every(keep)) return new Set(rows.map((frame) => frame.id));
  const referenced = await referencedOrCapped(ctx, workspaceId);
  if (!referenced) return null;
  const retained = new Set<string>();
  for (const frame of rows)
    if (keep(frame) || isReferenced(frame, referenced)) retained.add(frame.id);
    else if (budget.frames > 0) {
      budget.frames--;
      await retireFrame(ctx, workspaceId, frame);
    }
  return retained;
}
/**
 * The same rules for a history of any length: retire an owner's oldest frames
 * while the transaction's budget lasts. Frames that stay are read past, and
 * there are no more of them than `keep` and the capped reference scan name, so
 * a call with budget left makes progress.
 * `rest` says whether frames remain to prune: `more` for the next call, or
 * `deferred` when the reference scan hit its cap and nothing was pruned.
 */
export async function pruneOwnerFrames(
  ctx: MutationCtx,
  workspaceId: string,
  owner: FrameOwner,
  keep: (frame: FrameDoc) => boolean,
  budget: FrameBudget,
): Promise<{ retired: Set<string>; rest: "none" | "more" | "deferred" }> {
  if (budget.frames <= 0 || budget.bytes <= 0)
    return { retired: new Set(), rest: "more" };
  const retiring: FrameDoc[] = [];
  let referenced: ReadonlySet<string> | null = null;
  let rest: "none" | "more" = "none";
  for await (const frame of ownerFrames(ctx, workspaceId, owner)) {
    if (keep(frame)) continue;
    referenced ??= await referencedOrCapped(ctx, workspaceId);
    if (!referenced) return { retired: new Set(), rest: "deferred" };
    if (isReferenced(frame, referenced)) continue;
    if (budget.frames <= 0 || budget.bytes <= 0) {
      rest = "more";
      break;
    }
    budget.frames--;
    budget.bytes -= getDocumentSize(frame);
    retiring.push(frame);
  }
  for (const frame of retiring) await retireFrame(ctx, workspaceId, frame);
  return { retired: new Set(retiring.map((frame) => frame.id)), rest };
}
/**
 * Retire frames their tables no longer point at, unless an existing insight
 * owns them or anything else still references them. Returns false when the
 * reference scan hit its cap and every frame stayed. Pass no more ids than the
 * budget holds.
 */
export async function retireDetachedFrames(
  ctx: MutationCtx,
  workspaceId: string,
  frameIds: readonly string[],
  budget: FrameBudget,
): Promise<boolean> {
  const detached: FrameDoc[] = [];
  for (const frameId of frameIds) {
    const frame = await ctx.db
      .query("dataFrames")
      .withIndex("by_workspaceId_and_id", (q) =>
        q.eq("workspaceId", workspaceId).eq("id", frameId),
      )
      .unique();
    if (!frame) continue;
    const { insightId } = frame;
    const owner = insightId
      ? await ctx.db
          .query("insights")
          .withIndex("by_workspaceId_and_id", (q) =>
            q.eq("workspaceId", workspaceId).eq("id", insightId),
          )
          .unique()
      : null;
    if (!owner) detached.push(frame);
  }
  return !!(await pruneFrames(ctx, workspaceId, detached, () => false, budget));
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
/**
 * Retire one batch of ephemeral frames created before `createdBefore`, oldest
 * first, keeping any that a table, insight, visualization, dashboard, draft, or
 * pending host batch references. Returns the creation time to resume after, or
 * null once the range is exhausted.
 *
 * Ephemeral frames from older hosts expire by the same rules. Those that stay,
 * because they are referenced or too recent, get the `serverSession` lifecycle
 * here.
 *
 * A table over the reference scan cap throws: the host reports it and retries
 * on its next sweep.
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
  const referenced = await referencedFrameIds(ctx, workspaceId);
  const retired = expired.filter((frame) => !isReferenced(frame, referenced));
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

/**
 * Every frame id and blob key named outside the frames themselves. Frame rows
 * are not searched, so no number of frames can block pruning or expiry: a
 * frame row can only name another frame's blob, and the cleanup outbox
 * re-checks that before reclaiming it.
 */
export async function referencedFrameIds(
  ctx: QueryCtx,
  workspaceId: string,
): Promise<ReadonlySet<string>> {
  const referenced = new Set<string>();
  for (const { rows } of await scanWorkspaceReferenceRows(ctx, workspaceId))
    for (const resource of resources(rows).values())
      if (resource.kind === "frame") referenced.add(resource.resourceId);
  return referenced;
}
function isReferenced(frame: FrameDoc, referenced: ReadonlySet<string>) {
  if (referenced.has(frame.id)) return true;
  for (const { kind, resourceId } of resources(frame.storage).values())
    if (kind === "frame" && referenced.has(resourceId)) return true;
  return false;
}
