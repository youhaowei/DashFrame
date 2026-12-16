import { paginationOptsValidator } from "convex/server";
import type { Doc } from "./_generated/dataModel";
import { ConvexError, getDocumentSize, v } from "convex/values";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { artifactTables, RESOURCE_REFERENCE_SCAN_CAP_CODE } from "./model";
import { cleanupClaim, cleanupItem, cleanupResource } from "./lifecycleValues";
export type Resource = typeof cleanupResource.type;
const secretPattern = /^secret:[0-9a-f-]{36}$/i;
const key = (r: Resource) => `${r.kind}:${r.resourceId}`;
// Finds secret references in stored rows so cleanup cannot reclaim live data.
// credentialRef appears only here because hostBatches wraps staged refs in
// { credentialRef } rows for this scanner; connector commands never carry it.
const STORED_RESOURCE_CREDENTIAL_SLOTS = [
  "apiKey",
  "connectionString",
  "credentialRef",
] as const;
/** Inspect resource slots, never arbitrary strings in names, rows, or chart text. */
export function resources(value: unknown): Map<string, Resource> {
  const found = new Map<string, Resource>();
  const add = (kind: Resource["kind"], resourceId: string) =>
    found.set(key({ kind, resourceId }), { kind, resourceId });
  function visit(value: unknown) {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!value || typeof value !== "object") return;
    const object = value as Record<string, unknown>;
    if (object.type === "file" && typeof object.key === "string")
      add("frame", object.key);
    for (const [name, child] of Object.entries(object)) {
      if (name === "dataFrameId" && typeof child === "string")
        add("frame", child);
      if (
        STORED_RESOURCE_CREDENTIAL_SLOTS.some((slot) => slot === name) &&
        typeof child === "string" &&
        secretPattern.test(child)
      )
        add("secret", child);
      visit(child);
    }
  }
  visit(value);
  return found;
}
export function secretResources(refs: string[]): Resource[] {
  return [...new Set(refs)].map((resourceId) => {
    if (!secretPattern.test(resourceId))
      throw new Error("Invalid staged SecretRef");
    return { kind: "secret", resourceId };
  });
}
async function tombstone(ctx: QueryCtx, workspaceId: string, r: Resource) {
  return ctx.db
    .query("resourceTombstones")
    .withIndex("by_workspaceId_and_kind_and_resourceId", (q) =>
      q
        .eq("workspaceId", workspaceId)
        .eq("kind", r.kind)
        .eq("resourceId", r.resourceId),
    )
    .unique();
}
function cleanupJob(ctx: QueryCtx, workspaceId: string, r: Resource) {
  return ctx.db
    .query("cleanupJobs")
    .withIndex("by_workspaceId_and_kind_and_resourceId", (q) =>
      q
        .eq("workspaceId", workspaceId)
        .eq("kind", r.kind)
        .eq("resourceId", r.resourceId),
    )
    .unique();
}
export async function assertResourcesWritable(
  ctx: MutationCtx,
  workspaceId: string,
  value: unknown,
) {
  for (const r of resources(value).values()) {
    if (await tombstone(ctx, workspaceId, r))
      throw new Error("Resource has been retired for cleanup");
    // Invalidate even when no cursor was visible at the start of this write:
    // reading the job conflicts with a concurrent first page. A final claim
    // also writes the tombstone, so a racing writer must retry or abort.
    const job = await cleanupJob(ctx, workspaceId, r);
    if (job?.scan) await ctx.db.patch(job._id, { scan: undefined });
  }
}
export async function enqueueCleanup(
  ctx: MutationCtx,
  workspaceId: string,
  items: Iterable<Resource>,
) {
  for (const r of new Map([...items].map((r) => [key(r), r])).values()) {
    if (await tombstone(ctx, workspaceId, r)) continue;
    const existing = await cleanupJob(ctx, workspaceId, r);
    if (!existing)
      await ctx.db.insert("cleanupJobs", {
        workspaceId,
        ...r,
        cleanupId: crypto.randomUUID(),
        state: "pending",
        claimToken: null,
        createdAt: Date.now(),
      });
  }
}
export async function enqueueRemovedResources(
  ctx: MutationCtx,
  workspaceId: string,
  before: unknown,
  after: unknown,
) {
  const next = resources(after);
  await enqueueCleanup(
    ctx,
    workspaceId,
    [...resources(before)].filter(([k]) => !next.has(k)).map(([, r]) => r),
  );
}
export const WORKSPACE_REFERENCE_TABLES = [
  ...artifactTables,
  "draftChanges",
  "draftLog",
  "hostSettings",
  "connectorSetupSessions",
  "hostBatches",
] as const;
export type WorkspaceReferenceTable =
  (typeof WORKSPACE_REFERENCE_TABLES)[number];

function referenceQuery(
  ctx: QueryCtx,
  workspaceId: string,
  table: WorkspaceReferenceTable,
) {
  switch (table) {
    case "draftChanges":
      return ctx.db
        .query(table)
        .withIndex("by_workspaceId_and_draftId", (q) =>
          q.eq("workspaceId", workspaceId),
        );
    case "draftLog":
      return ctx.db
        .query(table)
        .withIndex("by_workspaceId_and_draftId_and_sequence", (q) =>
          q.eq("workspaceId", workspaceId),
        );
    case "hostSettings":
      return ctx.db
        .query(table)
        .withIndex("by_workspaceId_and_kind_and_id", (q) =>
          q.eq("workspaceId", workspaceId),
        );
    case "connectorSetupSessions":
      return ctx.db
        .query(table)
        .withIndex("by_workspaceId", (q) => q.eq("workspaceId", workspaceId));
    case "hostBatches":
      return ctx.db
        .query(table)
        .withIndex("by_workspaceId_and_status", (q) =>
          q.eq("workspaceId", workspaceId).eq("status", "pending"),
        );
    default:
      return ctx.db
        .query(table)
        .withIndex("by_workspaceId_and_id", (q) =>
          q.eq("workspaceId", workspaceId),
        );
  }
}

/**
 * Ephemeral frames name no resource but their own blob, so they are left out:
 * counting them let a burst of previews exhaust the cap and stop all pruning.
 * Unmarked ones from older hosts count until the first expiry sweep reaches them.
 * `canClaim` still reads every frame before a blob is reclaimed.
 */
function cappedReferenceQuery(
  ctx: QueryCtx,
  workspaceId: string,
  table: WorkspaceReferenceTable,
) {
  return table === "dataFrames"
    ? ctx.db
        .query(table)
        .withIndex("by_workspaceId_and_lifecycle", (q) =>
          q
            .eq("workspaceId", workspaceId)
            .eq("analysis.lifecycle.kind", undefined),
        )
    : referenceQuery(ctx, workspaceId, table);
}

export async function scanWorkspaceReferenceRows(
  ctx: QueryCtx,
  workspaceId: string,
  transform: (table: WorkspaceReferenceTable, rows: unknown[]) => unknown[] = (
    _table,
    rows,
  ) => rows,
  tables: readonly WorkspaceReferenceTable[] = WORKSPACE_REFERENCE_TABLES,
) {
  const scanned: { table: WorkspaceReferenceTable; rows: unknown[] }[] = [];
  const add = (table: WorkspaceReferenceTable, rows: unknown[]) => {
    if (rows.length > 1000)
      throw new ConvexError({
        code: RESOURCE_REFERENCE_SCAN_CAP_CODE,
        table,
        message: `resource reference scan cap exceeded for ${table}; frame pruning deferred`,
      });
    scanned.push({ table, rows: transform(table, rows) });
  };
  for (const table of tables)
    add(table, await cappedReferenceQuery(ctx, workspaceId, table).take(1001));
  return scanned;
}

function references(row: Doc<WorkspaceReferenceTable>, job: Resource) {
  return (
    resources(row).has(key(job)) ||
    ("stagedRefs" in row &&
      secretResources(row.stagedRefs).some((r) => key(r) === key(job)))
  );
}

const PAGE_ROWS = 256;
const PAGE_BYTES = 4 * 1024 * 1024;

// Convex allows one paginate per transaction. Resume that table first, then
// stream small tables within a shared budget so ordinary claims finish in one
// call. On overflow restart just that table with native pagination next pass.
async function canClaim(ctx: MutationCtx, job: Doc<"cleanupJobs">) {
  const { workspaceId, scan } = job;
  let start = 0;
  if (scan) {
    const index = WORKSPACE_REFERENCE_TABLES.findIndex((t) => t === scan.table);
    const table = WORKSPACE_REFERENCE_TABLES[index];
    if (!table) {
      await ctx.db.patch(job._id, { scan: undefined });
      return false;
    }
    const result = await referenceQuery(ctx, workspaceId, table).paginate({
      cursor: scan.cursor,
      numItems: scan.smallPage ? 3 : PAGE_ROWS,
      maximumBytesRead: PAGE_BYTES,
    });
    if (result.page.some((row) => references(row, job))) {
      await ctx.db.patch(job._id, { scan: undefined });
      return false;
    }
    // Never advance over a possibly incomplete page. Three documents
    // (at most 1 MiB each) fit below the byte budget even at maximum size.
    if (result.pageStatus === "SplitRequired") {
      await ctx.db.patch(job._id, { scan: { ...scan, smallPage: true } });
      return false;
    }
    if (!result.isDone) {
      await ctx.db.patch(job._id, {
        scan: { table, cursor: result.continueCursor },
      });
      return false;
    }
    start = index + 1;
  }
  let remaining = PAGE_ROWS;
  let bytes = PAGE_BYTES;
  for (const table of WORKSPACE_REFERENCE_TABLES.slice(start)) {
    for await (const row of referenceQuery(ctx, workspaceId, table)) {
      if (references(row, job)) {
        if (scan) await ctx.db.patch(job._id, { scan: undefined });
        return false;
      }
      bytes -= getDocumentSize(row);
      if (--remaining === 0 || bytes <= 0) {
        await ctx.db.patch(job._id, { scan: { table, cursor: null } });
        return false;
      }
    }
  }
  return true;
}
export const listCleanup = internalQuery({
  args: { workspaceId: v.string(), paginationOpts: paginationOptsValidator },
  returns: v.object({
    page: v.array(cleanupItem),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const result = await ctx.db
      .query("cleanupJobs")
      .withIndex("by_workspaceId", (q) => q.eq("workspaceId", args.workspaceId))
      .paginate({
        ...args.paginationOpts,
        numItems: Math.min(100, args.paginationOpts.numItems),
      });
    return {
      page: result.page.map(({ cleanupId, kind, resourceId }) => ({
        cleanupId,
        kind,
        resourceId,
      })),
      isDone: result.isDone,
      continueCursor: result.continueCursor,
    };
  },
});
export const claimCleanup = internalMutation({
  args: { workspaceId: v.string(), cleanupId: v.string() },
  returns: v.union(cleanupClaim, v.null()),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("cleanupJobs")
      .withIndex("by_workspaceId_and_cleanupId", (q) =>
        q.eq("workspaceId", args.workspaceId).eq("cleanupId", args.cleanupId),
      )
      .unique();
    if (!row) return null;
    const { cleanupId, kind, resourceId } = row;
    if (row.state === "claimed")
      return { cleanupId, kind, resourceId, claimToken: row.claimToken! };
    if (!(await canClaim(ctx, row))) return null;
    const claimToken = crypto.randomUUID();
    await ctx.db.insert("resourceTombstones", {
      workspaceId: args.workspaceId,
      kind,
      resourceId,
    });
    await ctx.db.patch(row._id, {
      state: "claimed",
      claimToken,
      scan: undefined,
    });
    return { cleanupId, kind, resourceId, claimToken };
  },
});
export const ackCleanup = internalMutation({
  args: {
    workspaceId: v.string(),
    cleanupId: v.string(),
    claimToken: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("cleanupJobs")
      .withIndex("by_workspaceId_and_cleanupId", (q) =>
        q.eq("workspaceId", args.workspaceId).eq("cleanupId", args.cleanupId),
      )
      .unique();
    if (!row) return null;
    if (row.state !== "claimed" || row.claimToken !== args.claimToken)
      throw new Error("Cleanup claim mismatch");
    await ctx.db.delete(row._id);
    return null;
  },
});
