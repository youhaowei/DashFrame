import {
  assertResourcesWritable,
  enqueueRemovedResources,
  enqueueCleanup,
  resources,
} from "./cleanup";
import { ConvexError } from "convex/values";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { artifactTables, type ArtifactTable } from "./model";
import { Graph, LIMIT, rowValue, graphKey, type Overlay } from "./graph";
export { LIMIT, rowValue };
import { clean } from "./values";
import { deploymentMode } from "./admissionConfig";
import {
  hostedUserSubject,
  requireHostedAuthority,
  requireHostedPrincipalAdmission,
} from "./admissionGuard";
export type Principal = {
  workspaceId: string;
  owner: string;
  kind: "user" | "service";
};
export async function principal(ctx: QueryCtx): Promise<Principal> {
  const mode = deploymentMode();
  const who = await ctx.auth.getUserIdentity();
  if (!who || typeof who.workspaceId !== "string")
    throw new ConvexError("Authentication required");
  const kind = who.principalKind;
  if (kind !== "user" && kind !== "service")
    throw new ConvexError("Invalid principal");
  const key = kind === "user" ? who.userId : who.credentialId;
  if (typeof key !== "string" || !key)
    throw new ConvexError("Invalid principal");
  if (mode === "hosted") {
    requireHostedAuthority(who, kind === "user" ? "browser" : "service");
    if (kind === "user") hostedUserSubject(who);
    else if (who.subject !== `service:${key}`)
      throw new ConvexError("Invalid hosted service identity");
    await requireHostedPrincipalAdmission(
      ctx,
      kind === "user" ? { kind, userId: key } : { kind, credentialId: key },
      who.workspaceId,
    );
  } else if (who.authority !== undefined) {
    throw new ConvexError("Hosted authority is unavailable in local mode");
  } else if (kind === "service") {
    const revoked = await ctx.db
      .query("revokedCredentials")
      .withIndex("by_workspaceId_and_credentialId", (q) =>
        q.eq("workspaceId", who.workspaceId as string).eq("credentialId", key),
      )
      .unique();
    if (revoked) throw new ConvexError("Credential revoked");
  }
  return { workspaceId: who.workspaceId, owner: `${kind}:${key}`, kind };
}
export function user(who: Principal) {
  if (who.kind !== "user") throw new ConvexError("User permission required");
}
export async function find(
  ctx: QueryCtx,
  workspaceId: string,
  table: ArtifactTable,
  id: string,
) {
  return ctx.db
    .query(table)
    .withIndex("by_workspaceId_and_id", (q) =>
      q.eq("workspaceId", workspaceId).eq("id", id),
    )
    .unique();
}
/** Open the canonical artifact graph for a workspace. Rows load on demand. */
export function openGraph(ctx: QueryCtx, who: Principal): Graph {
  return new Graph(ctx, who.workspaceId, new Map(), who.owner);
}
export async function persist(
  ctx: MutationCtx,
  workspaceId: string,
  graph: Graph,
) {
  const diff = await graph.changes();
  await assertResourcesWritable(
    ctx,
    workspaceId,
    diff.map((change) => change.value),
  );
  await enqueueRemovedResources(
    ctx,
    workspaceId,
    diff.map((change) => change.base),
    diff.map((change) => change.value),
  );
  for (const change of diff) {
    if (change.table === "dashboards" && !change.value) {
      const unfinished = await ctx.db
        .query("insights")
        .withIndex("by_report_owner", (q) =>
          q.eq("workspaceId", workspaceId).eq("newChart.reportId", change.id),
        )
        .first();
      if (unfinished) throw new ConvexError("unfinished_charts");
    }
    if (change.table === "visualizations" && !change.base && change.value) {
      const reserved = await ctx.db
        .query("insights")
        .withIndex("by_chart", (q) =>
          q.eq("workspaceId", workspaceId).eq("newChart.chartId", change.id),
        )
        .first();
      if (reserved && reserved.id !== change.value.insightId)
        throw new ConvexError("Chart id unavailable");
    }
    const current = await find(ctx, workspaceId, change.table, change.id);
    if (change.value === null) {
      if (current) await ctx.db.delete(current._id);
    } else {
      const value = clean({
        ...change.value,
        workspaceId,
        revision: (current?.revision ?? 0) + 1,
        updatedAt: Date.now(),
      });
      if (current)
        await ctx.db.replace(current._id, {
          ...value,
          ga4Migration: current.ga4Migration,
        });
      else await ctx.db.insert(change.table, value);
    }
  }
  return [...new Set(diff.map((c) => c.table))];
}
export async function draft(
  ctx: QueryCtx,
  who: Principal,
  draftId: string,
  append = false,
) {
  const row = await ctx.db
    .query("drafts")
    .withIndex("by_workspaceId_and_draftId", (q) =>
      q.eq("workspaceId", who.workspaceId).eq("draftId", draftId),
    )
    .unique();
  if (
    !row ||
    (row.owner !== who.owner &&
      (append || who.kind !== "user" || !row.owner.startsWith("service:")))
  )
    throw new ConvexError("Draft unavailable");
  return row;
}
/**
 * Commands one draft may hold. `replaceDraft` in `app.ts` refuses a longer
 * draft, so a log past this length is corrupt state, never a large workspace.
 */
export const DRAFT_COMMAND_LIMIT = 200;
export async function log(ctx: QueryCtx, workspaceId: string, draftId: string) {
  const entries = await ctx.db
    .query("draftLog")
    .withIndex("by_workspaceId_and_draftId_and_sequence", (q) =>
      q.eq("workspaceId", workspaceId).eq("draftId", draftId),
    )
    .take(DRAFT_COMMAND_LIMIT + 1);
  if (entries.length > DRAFT_COMMAND_LIMIT)
    throw new ConvexError("Draft log exceeds the draft command limit");
  return entries;
}
/**
 * Every staged change of a draft. One `replaceDraft` transaction writes them
 * whole, so one transaction can read them whole; an overlay missing rows would
 * show a draft that never existed.
 */
export async function draftChanges(
  ctx: QueryCtx,
  workspaceId: string,
  draftId: string,
) {
  return ctx.db
    .query("draftChanges")
    .withIndex("by_workspaceId_and_draftId", (q) =>
      q.eq("workspaceId", workspaceId).eq("draftId", draftId),
    )
    .collect();
}
/**
 * Open the artifact graph as seen through an optional draft: canonical rows
 * with the draft's staged changes laid over them. Nothing is read until a
 * caller asks for a row or an index range.
 */
export async function readGraph(
  ctx: QueryCtx,
  who: Principal,
  draftId?: string,
): Promise<Graph> {
  const overlay: Overlay = new Map();
  if (draftId) {
    await draft(ctx, who, draftId);
    for (const c of await draftChanges(ctx, who.workspaceId, draftId)) {
      const table = c.table as ArtifactTable;
      if (!artifactTables.includes(table))
        throw new Error("Invalid draft table");
      overlay.set(graphKey(table, c.id), c.value ?? null);
    }
  }
  return new Graph(ctx, who.workspaceId, overlay, who.owner);
}
export async function eraseDraft(ctx: MutationCtx, row: Doc<"drafts">) {
  const entries = await log(ctx, row.workspaceId, row.draftId),
    pending = await draftChanges(ctx, row.workspaceId, row.draftId);
  await enqueueCleanup(
    ctx,
    row.workspaceId,
    resources([entries, pending]).values(),
  );
  for (const entry of entries) await ctx.db.delete(entry._id);
  for (const c of pending) await ctx.db.delete(c._id);
  await ctx.db.delete(row._id);
}
