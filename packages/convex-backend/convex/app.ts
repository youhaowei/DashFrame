import {
  guardDraftMeasures,
  stageMeasures,
  historicalGraph,
} from "./ga4Contracts";
import { draftConflicts, mentions, resolvedCommands } from "./conflicts";
import { assertResourcesWritable, enqueueCleanup, resources } from "./cleanup";
import {
  stable,
  typed,
  json,
  object,
  command,
  publicCommand,
  record,
  clean,
  type Command,
  type Json,
} from "./values";
import { v, ConvexError, type ObjectType } from "convex/values";
import {
  paginationOptsValidator,
  paginationResultValidator,
  type PaginationOptions,
  type PaginationResult,
} from "convex/server";
import type {
  DataSource,
  DataTable,
  DataFrameJSON,
  DataFrameAnalysis,
  Insight,
  Visualization,
  Dashboard,
  PreviewDiff,
} from "@dashframe/types";
import {
  query,
  mutation,
  type QueryCtx,
  type MutationCtx,
} from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import {
  principal,
  user,
  find,
  rowValue,
  LIMIT,
  openGraph,
  readGraph,
  persist,
  draft,
  log,
  draftChanges,
  eraseDraft,
  DRAFT_COMMAND_LIMIT,
} from "./store";
import {
  addFeedback,
  draftFeedback,
  draftIntent,
  feedbackEntry,
  replyToFeedback,
} from "./draftFeedback";
import { execute } from "./engine";
import { agentName, draftAuthor, persistPublication } from "./publications";
import { type Graph, type Where, capMessage, canRead, graphKey } from "./graph";
import {
  describeCommand,
  publicRow,
  preview,
  lateBound,
  signature,
  redact,
} from "./preview";
import type { ArtifactRow, ArtifactTable } from "./model";
import { PAGE_LIMIT } from "./pages";
const draftArg = { draftId: v.optional(v.string()) };
async function readOne(
  ctx: QueryCtx,
  table: ArtifactTable,
  args: { id: string; draftId?: string },
) {
  const who = await principal(ctx);
  if (!args.draftId) {
    const row = await find(ctx, who.workspaceId, table, args.id);
    return row && canRead(row, who.owner)
      ? publicRow(table, rowValue(row))
      : null;
  }
  const graph = await readGraph(ctx, who, args.draftId),
    row = await graph.find(table, args.id);
  return row ? publicRow(table, row) : null;
}
function assertCompleteArtifactRows(
  rows: readonly unknown[],
  table: ArtifactTable,
) {
  if (rows.length <= LIMIT) return;
  throw new ConvexError(capMessage(table));
}
const listArgs = {
  ...draftArg,
  dataSourceId: v.optional(v.string()),
  insightId: v.optional(v.string()),
  excludeIds: v.optional(v.array(v.string())),
  paginationOpts: paginationOptsValidator,
};
type ListArgs = ObjectType<typeof listArgs>;
function clampPage(opts: PaginationOptions): PaginationOptions {
  const asked = Number.isFinite(opts.numItems) ? opts.numItems : PAGE_LIMIT;
  return { ...opts, numItems: Math.min(PAGE_LIMIT, Math.max(1, asked)) };
}
/** The secondary filters every list applies after its index selection. */
function listFilter(args: ListArgs) {
  return (row: { id: string; dataSourceId?: unknown; insightId?: unknown }) =>
    (!args.dataSourceId || row.dataSourceId === args.dataSourceId) &&
    (!args.insightId || row.insightId === args.insightId) &&
    !args.excludeIds?.includes(row.id);
}
/** A whole result served as the one page there is. */
function wholePage<T>(page: T[]): PaginationResult<T> {
  return { page, isDone: true, continueCursor: "" };
}
/**
 * One index range of `table`, paginated. A `dataSourceId` or `insightId`
 * selects through that index; without either the whole workspace is read,
 * one page per call, so a workspace of any size lists.
 */
function paginateTable(
  ctx: QueryCtx,
  workspaceId: string,
  table: ArtifactTable,
  args: ListArgs,
) {
  const q = ctx.db.query(table),
    opts = clampPage(args.paginationOpts),
    dataSourceId = args.dataSourceId,
    insightId = args.insightId;
  return dataSourceId
    ? q
        .withIndex("by_workspaceId_and_dataSourceId", (q) =>
          q.eq("workspaceId", workspaceId).eq("dataSourceId", dataSourceId),
        )
        .paginate(opts)
    : insightId
      ? q
          .withIndex("by_workspaceId_and_insightId", (q) =>
            q.eq("workspaceId", workspaceId).eq("insightId", insightId),
          )
          .paginate(opts)
      : q
          .withIndex("by_workspaceId_and_id", (q) =>
            q.eq("workspaceId", workspaceId),
          )
          .paginate(opts);
}
/**
 * The list read over one artifact table. Without a draft each call returns
 * one page and the client follows `continueCursor`, so no workspace size
 * refuses the list. Under a draft `draftRead` serves the same selection whole
 * from the graph, overlay included, as a single finished page; that read keeps
 * the graph's LIMIT-row bound.
 */
function listQuery<T>(
  table: ArtifactTable,
  draftRead: (graph: Graph, where: Where) => Promise<ArtifactRow[]> = (
    graph,
    where,
  ) => graph.scan(table, where),
) {
  return query({
    args: listArgs,
    returns: typed<PaginationResult<T>>(paginationResultValidator(object)),
    handler: async (ctx, args) => {
      const who = await principal(ctx),
        keep = listFilter(args);
      if (!args.draftId) {
        const result = await paginateTable(ctx, who.workspaceId, table, args);
        return {
          ...result,
          page: result.page
            .filter((row) => canRead(row, who.owner) && keep(row))
            .map((row) => publicRow(table, rowValue(row)) as unknown as T),
        };
      }
      const graph = await readGraph(ctx, who, args.draftId);
      // The draft view is one page, so a cursor past it has nothing left.
      if (args.paginationOpts.cursor !== null) return wholePage([]);
      const where: Where = args.dataSourceId
        ? { dataSourceId: args.dataSourceId }
        : args.insightId
          ? { insightId: args.insightId }
          : {};
      return wholePage(
        (await draftRead(graph, where))
          .filter(keep)
          .map((row) => publicRow(table, row) as unknown as T),
      );
    },
  });
}
export const listDataSources = listQuery<DataSource>("dataSources");
export const getDataSource = query({
  args: { id: v.string(), ...draftArg },
  returns: typed<DataSource | null>(v.union(object, v.null())),
  handler: async (ctx, args) =>
    (await readOne(ctx, "dataSources", args)) as unknown as DataSource | null,
});
export const listDataTables = listQuery<DataTable>("dataTables");
export const getDataTable = query({
  args: { id: v.string(), ...draftArg },
  returns: typed<DataTable | null>(v.union(object, v.null())),
  handler: async (ctx, args) =>
    (await readOne(ctx, "dataTables", args)) as unknown as DataTable | null,
});
export type FrameEntry = DataFrameJSON & {
  name: string;
  insightId?: string;
  sourceId?: string;
  definitionId?: string;
  rowCount?: number;
  columnCount?: number;
  analysis?: DataFrameAnalysis | null;
  lastRefreshedAt?: number;
  currentInsightResult?: boolean;
};
/**
 * The list read over frames. The graph never scans frames whole, so an
 * unfiltered draft read goes through `list`, the one sanctioned whole-table
 * frame read; a filtered one selects through its index like any other table.
 */
export const listDataFrames = listQuery<FrameEntry>(
  "dataFrames",
  (graph, where) =>
    where.dataSourceId !== undefined || where.insightId !== undefined
      ? graph.scan("dataFrames", where)
      : graph.list("dataFrames"),
);
export const getDataFrameEntry = query({
  args: { id: v.string(), ...draftArg },
  returns: typed<FrameEntry | null>(v.union(object, v.null())),
  handler: async (ctx, args) =>
    (await readOne(ctx, "dataFrames", args)) as unknown as FrameEntry | null,
});
export const listInsights = listQuery<
  Insight & {
    unfinishedChart?: { reportId: string; chartId: string; revision: number };
  }
>("insights");
export const getInsight = query({
  args: { id: v.string(), ...draftArg },
  returns: typed<Insight | null>(v.union(object, v.null())),
  handler: async (ctx, args) =>
    (await readOne(ctx, "insights", args)) as unknown as Insight | null,
});
export const listVisualizations = listQuery<Visualization>("visualizations");
export const getVisualization = query({
  args: { id: v.string(), ...draftArg },
  returns: typed<Visualization | null>(v.union(object, v.null())),
  handler: async (ctx, args) =>
    (await readOne(
      ctx,
      "visualizations",
      args,
    )) as unknown as Visualization | null,
});
export const listDashboards = listQuery<Dashboard>("dashboards");
export const getDashboard = query({
  args: { id: v.string(), ...draftArg },
  returns: typed<Dashboard | null>(v.union(object, v.null())),
  handler: async (ctx, args) =>
    (await readOne(ctx, "dashboards", args)) as unknown as Dashboard | null,
});
export const getDataSourceByType = query({
  args: { type: v.string(), ...draftArg },
  returns: typed<DataSource | null>(v.union(object, v.null())),
  handler: async (ctx, args) => {
    const who = await principal(ctx);
    if (!args.draftId) {
      const row = await ctx.db
        .query("dataSources")
        .withIndex("by_workspaceId_and_kind", (q) =>
          q.eq("workspaceId", who.workspaceId).eq("kind", args.type),
        )
        .first();
      return row
        ? (publicRow("dataSources", rowValue(row)) as unknown as DataSource)
        : null;
    }
    const graph = await readGraph(ctx, who, args.draftId);
    const row = (await graph.scan("dataSources")).find(
      (candidate) => candidate.kind === args.type,
    );
    return row
      ? (publicRow("dataSources", row) as unknown as DataSource)
      : null;
  },
});
export const getDataFrameByInsight = query({
  args: { insightId: v.string(), ...draftArg },
  returns: typed<FrameEntry | null>(v.union(object, v.null())),
  handler: async (ctx, args) => {
    const who = await principal(ctx);
    const rows = args.draftId
      ? await (
          await readGraph(ctx, who, args.draftId)
        ).scan("dataFrames", {
          insightId: args.insightId,
        })
      : (
          await ctx.db
            .query("dataFrames")
            .withIndex("by_workspaceId_and_insightId", (q) =>
              q
                .eq("workspaceId", who.workspaceId)
                .eq("insightId", args.insightId),
            )
            .take(LIMIT + 1)
        ).map((row) => rowValue(row));
    assertCompleteArtifactRows(rows, "dataFrames");
    rows.sort((a, b) => {
      const aCurrent =
        a.analysis &&
        typeof a.analysis === "object" &&
        !Array.isArray(a.analysis) &&
        a.analysis.currentInsightResult === true;
      const bCurrent =
        b.analysis &&
        typeof b.analysis === "object" &&
        !Array.isArray(b.analysis) &&
        b.analysis.currentInsightResult === true;
      return (
        Number(bCurrent) - Number(aCurrent) ||
        (b.lastRefreshedAt ?? b.createdAt) - (a.lastRefreshedAt ?? a.createdAt)
      );
    });
    return rows[0]
      ? (publicRow("dataFrames", rows[0]) as unknown as FrameEntry)
      : null;
  },
});
const resultValidator = v.array(
  v.object({ id: v.optional(v.string()), value: json }),
);
export const commitBatch = mutation({
  args: {
    commands: v.array(publicCommand),
    operationId: v.optional(v.string()),
  },
  returns: v.object({
    mode: v.literal("commit"),
    results: resultValidator,
    commands: v.array(publicCommand),
    tablesWritten: v.array(v.string()),
  }),
  handler: async (ctx, args) => {
    const who = await principal(ctx);
    user(who);
    if (lateBound(args.commands).length)
      throw new ConvexError("Unbound operands cannot be committed");
    if (args.operationId) {
      const prior = await ctx.db
        .query("operations")
        .withIndex("by_workspaceId_and_operationId", (q) =>
          q
            .eq("workspaceId", who.workspaceId)
            .eq("operationId", args.operationId!),
        )
        .unique();
      if (prior) {
        if (stable(prior.request) !== stable(args.commands))
          throw new ConvexError("Operation ID reused with different commands");
        return prior.result as {
          mode: "commit";
          results: { id?: string; value: Json }[];
          commands: Command[];
          tablesWritten: string[];
        };
      }
    }
    const graph = openGraph(ctx, who);
    const results = await execute(
      graph,
      args.commands,
      who.workspaceId,
      Date.now(),
    );
    const tablesWritten = await persist(ctx, who.workspaceId, graph),
      result = {
        mode: "commit" as const,
        results,
        commands: args.commands,
        tablesWritten,
      };
    if (args.operationId)
      await ctx.db.insert("operations", {
        workspaceId: who.workspaceId,
        operationId: args.operationId,
        request: args.commands as unknown as Json,
        result: result as unknown as Json,
      });
    return result;
  },
});
export const previewDiff = query({
  args: { commands: v.array(publicCommand), ...draftArg },
  returns: typed<PreviewDiff>(object),
  handler: async (ctx, args) => {
    const who = await principal(ctx);
    return await preview(
      await readGraph(ctx, who, args.draftId),
      args.commands,
      who.workspaceId,
      Date.now(),
    );
  },
});
export async function replaceDraft(
  ctx: MutationCtx,
  row: Doc<"drafts">,
  commands: Command[],
  graph: Graph,
  options: {
    replayPrior?: Doc<"draftChanges">[];
    /** Replaces the stated intent; absent keeps it. */
    intent?: string;
    /** Take the live version as the one the draft was made from. */
    rebase?: boolean;
  } = {},
) {
  const { replayPrior, rebase = false } = options;
  const intent =
    options.intent === undefined ? undefined : draftIntent(options.intent);
  if (commands.length > DRAFT_COMMAND_LIMIT)
    throw new ConvexError(
      `Draft is limited to ${DRAFT_COMMAND_LIMIT} commands`,
    );
  const prior =
    replayPrior ?? (await draftChanges(ctx, row.workspaceId, row.draftId));
  const diff = await stageMeasures(
    graph,
    rebase ? [] : prior,
    replayPrior !== undefined,
  );
  // A step can set what the live version already holds. Keep the version it was
  // compared with, or a later live edit would be overwritten without a conflict.
  const staged = new Set(diff.map((c) => graphKey(c.table, c.id)));
  for (const { table: name, id, base, value } of prior) {
    const table = name as ArtifactTable;
    if (!base || !value || table === "dataFrames") continue;
    if (staged.has(graphKey(table, id))) continue;
    if (!commands.some((command) => mentions(command, id))) continue;
    const live = await find(ctx, row.workspaceId, table, id);
    if (live)
      diff.push({ table, id, base: rowValue(live), value: rowValue(live) });
  }
  await enqueueCleanup(
    ctx,
    row.workspaceId,
    resources([prior, await log(ctx, row.workspaceId, row.draftId)]).values(),
  );
  const changes = diff.map((c) => ({
    workspaceId: row.workspaceId,
    draftId: row.draftId,
    ...c,
  }));
  await assertResourcesWritable(ctx, row.workspaceId, [commands, changes]);
  for (const c of prior) await ctx.db.delete(c._id);
  for (const change of changes) await ctx.db.insert("draftChanges", change);
  for (const e of await log(ctx, row.workspaceId, row.draftId))
    await ctx.db.delete(e._id);
  for (let sequence = 0; sequence < commands.length; sequence++)
    await ctx.db.insert("draftLog", {
      workspaceId: row.workspaceId,
      draftId: row.draftId,
      sequence,
      command: {
        ...commands[sequence]!,
        args: record(commands[sequence]!.args),
      },
    });
  await ctx.db.patch(row._id, {
    revision: row.revision + 1,
    commandCount: commands.length,
    updatedAt: Date.now(),
    ...(intent === undefined ? {} : { intent }),
  });
}
export const draftBatch = mutation({
  args: {
    commands: v.array(publicCommand),
    intent: v.optional(v.string()),
    ...draftArg,
    /** Set when an agent in the browser makes the draft, to name it. */
    agent: v.optional(v.string()),
  },
  returns: v.object({ draftId: v.string(), results: resultValidator }),
  handler: async (ctx, args) => {
    const who = await principal(ctx);
    let row: Doc<"drafts">;
    const agent = agentName(args.agent);
    if (args.draftId) row = await draft(ctx, who, args.draftId, true);
    else {
      const draftId = crypto.randomUUID(),
        now = Date.now(),
        _id = await ctx.db.insert("drafts", {
          workspaceId: who.workspaceId,
          draftId,
          owner: who.owner,
          revision: 0,
          createdAt: now,
          updatedAt: now,
          commandCount: 0,
          ...(agent ? { agent } : {}),
        });
      row = (await ctx.db.get(_id))!;
    }
    const commands = [
        ...(await log(ctx, who.workspaceId, row.draftId)).map((e) => e.command),
        ...args.commands,
      ],
      graph = await readGraph(ctx, who, row.draftId);
    const results = await execute(
      graph,
      args.commands,
      who.workspaceId,
      Date.now(),
      { service: who.kind === "service", author: draftAuthor(row) },
    );
    await replaceDraft(ctx, row, commands, graph, { intent: args.intent });
    return { draftId: row.draftId, results };
  },
});
export const getDraftLog = query({
  args: { draftId: v.string() },
  returns: v.array(command),
  handler: async (ctx, args) => {
    const who = await principal(ctx);
    await draft(ctx, who, args.draftId);
    return (await log(ctx, who.workspaceId, args.draftId)).map((e) => ({
      ...e.command,
      args: record(redact(e.command.args)),
    }));
  },
});

type VisibleDraftPrincipal = Awaited<ReturnType<typeof principal>>;

async function listVisibleDraftRows(
  ctx: QueryCtx,
  who: VisibleDraftPrincipal,
): Promise<Doc<"drafts">[]> {
  const ownRows = await ctx.db
    .query("drafts")
    .withIndex("by_workspaceId_and_owner", (q) =>
      q.eq("workspaceId", who.workspaceId).eq("owner", who.owner),
    )
    .take(LIMIT + 1);
  const serviceRows =
    who.kind === "user"
      ? await ctx.db
          .query("drafts")
          .withIndex("by_workspaceId_and_owner", (q) =>
            q
              .eq("workspaceId", who.workspaceId)
              .gte("owner", "service:")
              .lt("owner", "service;"),
          )
          .take(LIMIT + 1)
      : [];
  const rows = [...ownRows, ...serviceRows];
  if (rows.length > LIMIT) throw new ConvexError("Draft list limit exceeded");
  return rows;
}

export const listDraftCount = query({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const who = await principal(ctx);
    return (await listVisibleDraftRows(ctx, who)).length;
  },
});

export const listDrafts = query({
  args: {},
  returns: v.array(
    v.object({
      draftId: v.string(),
      createdAt: v.string(),
      updatedAt: v.union(v.string(), v.null()),
      commandCount: v.number(),
      kinds: v.record(v.string(), v.number()),
      paths: v.array(v.string()),
      /** What the draft is for, as its author stated it. */
      intent: v.union(v.string(), v.null()),
      /** The intent, else what the first change does; null while empty. */
      title: v.union(v.string(), v.null()),
      /** Comments the draft's author has not answered yet. */
      openFeedbackCount: v.number(),
      /**
       * "service" when made over the API with an access key; "host" when made
       * through the host's API (MCP or a host-API client) without one, as an
       * unauthenticated loopback client is; "user" when made in the app.
       */
      createdBy: v.union(
        v.literal("user"),
        v.literal("service"),
        v.literal("host"),
      ),
      /** What the agent that made it calls itself. */
      agent: v.optional(v.string()),
    }),
  ),
  handler: async (ctx) => {
    const who = await principal(ctx);
    const rows = await listVisibleDraftRows(ctx, who);
    const commandsByDraft = new Map<string, Command[]>();
    const openFeedback = new Map<string, number>();
    await Promise.all(
      rows.map(async (row) => {
        const commands = (await log(ctx, who.workspaceId, row.draftId)).map(
          (entry) => entry.command,
        );
        commandsByDraft.set(row.draftId, commands);
        openFeedback.set(
          row.draftId,
          (await draftFeedback(ctx, row)).filter((entry) => !entry.reply)
            .length,
        );
      }),
    );
    return rows.map((row) => {
      const commands = commandsByDraft.get(row.draftId) ?? [];
      const paths = commands.map((command) => command.path);
      const kinds: Record<string, number> = {};
      for (const path of paths) kinds[path] = (kinds[path] ?? 0) + 1;
      return {
        draftId: row.draftId,
        createdAt: new Date(row.createdAt).toISOString(),
        updatedAt: new Date(row.updatedAt).toISOString(),
        commandCount: row.commandCount,
        kinds,
        paths: [...new Set(paths)],
        intent: row.intent ?? null,
        title:
          row.intent ??
          (commands[0] ? describeCommand(commands[0]).summary : null),
        openFeedbackCount: openFeedback.get(row.draftId) ?? 0,
        createdBy: row.owner.startsWith("service:")
          ? ("service" as const)
          : row.channel === "host"
            ? ("host" as const)
            : ("user" as const),
        ...(row.agent ? { agent: row.agent } : {}),
      };
    });
  },
});
async function review(
  ctx: QueryCtx,
  who: Awaited<ReturnType<typeof principal>>,
  draftId: string,
) {
  const row = await draft(ctx, who, draftId),
    commands = (await log(ctx, who.workspaceId, draftId)).map((e) => e.command),
    conflicts = await draftConflicts(
      ctx,
      who,
      await draftChanges(ctx, who.workspaceId, draftId),
      commands,
      row.createdAt,
    ),
    unbound = lateBound(commands),
    diff = await preview(
      openGraph(ctx, who),
      commands,
      who.workspaceId,
      row.createdAt,
      true,
    );
  return {
    draftId,
    commands: commands.map((c, i) =>
      clean({
        id: c.id,
        path: c.path,
        hasArgs: true,
        lateBoundCount: unbound.filter((x) => x.commandIndex === i).length,
      }),
    ),
    commandCount: commands.length,
    logSignature: signature(row.revision, commands),
    revision: row.revision,
    diff,
    lateBound: unbound,
    conflicts,
    publishBlocked:
      commands.length === 0 ||
      unbound.length > 0 ||
      conflicts.length > 0 ||
      !!diff.error,
    draftExists: true,
  };
}
export const draftPublishReview = query({
  args: { draftId: v.string() },
  returns: typed<Awaited<ReturnType<typeof review>>>(object),
  handler: async (ctx, args) => review(ctx, await principal(ctx), args.draftId),
});
export const discardDraft = mutation({
  args: {
    draftId: v.string(),
    // Optional guards for a reviewer who confirmed a discard of what they
    // saw: steps appended since then (e.g. by an agent) reject the discard
    // instead of being erased unseen. Agents discarding their own draft
    // omit them.
    expectedCommandCount: v.optional(v.number()),
    expectedLogSignature: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const who = await principal(ctx),
      row = await draft(ctx, who, args.draftId);
    if (
      args.expectedCommandCount !== undefined ||
      args.expectedLogSignature !== undefined
    ) {
      const commands = (await log(ctx, who.workspaceId, args.draftId)).map(
        (e) => e.command,
      );
      if (
        (args.expectedCommandCount !== undefined &&
          args.expectedCommandCount !== commands.length) ||
        (args.expectedLogSignature !== undefined &&
          args.expectedLogSignature !== signature(row.revision, commands))
      )
        throw new ConvexError("Draft changed since review");
    }
    await eraseDraft(ctx, row);
    return null;
  },
});
export const publishDraft = mutation({
  args: {
    draftId: v.string(),
    expectedCommandCount: v.optional(v.union(v.string(), v.number())),
    expectedLogSignature: v.optional(v.string()),
    expectedRevision: v.optional(v.number()),
  },
  returns: v.object({
    mode: v.literal("commit"),
    results: resultValidator,
    commands: v.array(publicCommand),
    tablesWritten: v.array(v.string()),
    publicationId: v.string(),
  }),
  handler: async (ctx, args) => {
    const who = await principal(ctx);
    user(who);
    const row = await draft(ctx, who, args.draftId),
      commands = (await log(ctx, who.workspaceId, args.draftId)).map(
        (e) => e.command,
      );
    if (
      (args.expectedCommandCount !== undefined &&
        Number(args.expectedCommandCount) !== commands.length) ||
      (args.expectedLogSignature !== undefined &&
        args.expectedLogSignature !== signature(row.revision, commands)) ||
      (args.expectedRevision !== undefined &&
        args.expectedRevision !== row.revision)
    )
      throw new ConvexError("Draft changed since review");
    if (!commands.length || lateBound(commands).length)
      throw new ConvexError("Draft publication blocked");
    const conflicts = await draftConflicts(
      ctx,
      who,
      await draftChanges(ctx, who.workspaceId, args.draftId),
      commands,
      row.createdAt,
    );
    if (conflicts.length)
      throw new ConvexError(
        conflicts.some((conflict) => conflict.reason === "liveDeleted")
          ? "Draft conflicts with canonical deletion"
          : "Draft conflicts with canonical changes",
      );
    const graph = openGraph(ctx, who),
      results = await execute(graph, commands, who.workspaceId, Date.now(), {
        host: true,
        author: draftAuthor(row),
      });
    await guardDraftMeasures(graph);
    const { publicationId, tablesWritten } = await persistPublication(
      ctx,
      who,
      graph,
      row,
      commands,
      results,
    );
    await eraseDraft(ctx, row);
    return {
      mode: "commit" as const,
      results,
      commands: commands.map((c) => ({ ...c, args: redact(record(c.args)) })),
      tablesWritten,
      publicationId,
    };
  },
});
const revisionOp = v.union(
  v.object({ type: v.literal("removeCommand"), commandIndex: v.number() }),
  v.object({
    type: v.literal("bindOperand"),
    commandIndex: v.number(),
    jsonPath: v.string(),
    value: json,
  }),
);
export const reviseDraft = mutation({
  args: {
    draftId: v.string(),
    expectedLogSignature: v.string(),
    ops: v.array(revisionOp),
  },
  returns: v.object({
    draftId: v.string(),
    commandCount: v.number(),
    logSignature: v.string(),
  }),
  handler: async (ctx, args) => {
    const who = await principal(ctx);
    user(who);
    const row = await draft(ctx, who, args.draftId),
      commands = clean(
        (await log(ctx, who.workspaceId, args.draftId)).map((e) => e.command),
      );
    if (signature(row.revision, commands) !== args.expectedLogSignature)
      throw new ConvexError("Draft changed since review");
    const removals = new Set<number>(),
      bindings = new Set<string>();
    for (const op of args.ops) {
      if (
        !Number.isInteger(op.commandIndex) ||
        op.commandIndex < 0 ||
        op.commandIndex >= commands.length
      )
        throw new Error("Invalid command index");
      if (op.type === "removeCommand") {
        if (removals.has(op.commandIndex)) throw new Error("Duplicate removal");
        removals.add(op.commandIndex);
        continue;
      }
      if (
        !/^args(?:\.[A-Za-z_$][\w$]*|\[\d+\])*$/.test(op.jsonPath) ||
        /__(?:proto)__|constructor|prototype/.test(op.jsonPath)
      )
        throw new Error("Invalid operand path");
      const binding = `${op.commandIndex}:${op.jsonPath}`;
      if (bindings.has(binding)) throw new Error("Duplicate binding");
      bindings.add(binding);
      const found = lateBound([commands[op.commandIndex]!]).find(
        (x) => x.jsonPath === op.jsonPath,
      );
      if (!found || found.refType !== "placeholder")
        throw new Error("Only placeholder operands can be bound");
      const tokens = [
        ...op.jsonPath.matchAll(/([A-Za-z_$][\w$]*)|\[(\d+)\]/g),
      ].map((m) => (m[2] === undefined ? m[1]! : Number(m[2])));
      let parent: unknown = commands[op.commandIndex];
      for (const token of tokens.slice(0, -1)) {
        if (!parent || typeof parent !== "object")
          throw new Error("Operand path missing");
        parent = (parent as Record<string | number, unknown>)[token];
      }
      if (!parent || typeof parent !== "object")
        throw new Error("Operand path missing");
      (parent as Record<string | number, unknown>)[tokens.at(-1)!] = {
        kind: "value",
        v: op.value,
      };
    }
    return replayDraft(
      ctx,
      who,
      row,
      commands.filter((_, i) => !removals.has(i)),
    );
  },
});
/** Rebuild a draft from an edited log, as if it had been written that way. */
async function replayDraft(
  ctx: MutationCtx,
  who: Awaited<ReturnType<typeof principal>>,
  row: Doc<"drafts">,
  next: Command[],
  intent?: string,
) {
  const prior = await draftChanges(ctx, who.workspaceId, row.draftId);
  const graph = historicalGraph(
    ctx,
    who,
    prior.filter((c) => c.editedKeys),
  );
  await execute(graph, next, who.workspaceId, row.createdAt, {
    host: true,
    service: who.kind === "service",
    author: draftAuthor(row),
  });
  await replaceDraft(ctx, row, next, graph, { replayPrior: prior, intent });
  return {
    draftId: row.draftId,
    commandCount: next.length,
    logSignature: signature(row.revision + 1, next),
  };
}

/** A person asks for changes; the draft stays open for its author to fix. */
export const sendDraftBack = mutation({
  args: { draftId: v.string(), message: v.string() },
  returns: v.object({ feedbackId: v.string() }),
  handler: async (ctx, args) => {
    const who = await principal(ctx);
    user(who);
    const row = await draft(ctx, who, args.draftId);
    return {
      feedbackId: await addFeedback(ctx, row, who.owner, args.message),
    };
  },
});
export const listDraftFeedback = query({
  args: { draftId: v.string() },
  returns: v.array(feedbackEntry),
  handler: async (ctx, args) => {
    const who = await principal(ctx);
    return draftFeedback(ctx, await draft(ctx, who, args.draftId));
  },
});

/** A draft as its author needs it to fix a step: every step and comment. */
export const getDraft = query({
  args: { draftId: v.string() },
  returns: v.object({
    draftId: v.string(),
    intent: v.union(v.string(), v.null()),
    logSignature: v.string(),
    steps: v.array(
      v.object({ path: v.string(), summary: v.string(), args: object }),
    ),
    feedback: v.array(feedbackEntry),
  }),
  handler: async (ctx, args) => {
    const who = await principal(ctx),
      row = await draft(ctx, who, args.draftId),
      commands = (await log(ctx, who.workspaceId, args.draftId)).map(
        (e) => e.command,
      );
    return {
      draftId: row.draftId,
      intent: row.intent ?? null,
      logSignature: signature(row.revision, commands),
      steps: commands.map((c) => ({
        path: c.path,
        summary: describeCommand(c).summary,
        args: record(redact(c.args)),
      })),
      feedback: await draftFeedback(ctx, row),
    };
  },
});
/**
 * Settle every conflict the reviewer was shown. Keeping the live version drops
 * the draft steps behind the conflict; keeping the draft's leaves them in. The
 * draft then starts from the live version, so its review shows exactly what
 * publishing it will do.
 */
export const resolveDraftConflicts = mutation({
  args: {
    draftId: v.string(),
    expectedLogSignature: v.string(),
    choices: v.array(
      v.object({
        key: v.string(),
        keep: v.union(v.literal("live"), v.literal("draft")),
      }),
    ),
  },
  returns: v.object({
    draftId: v.string(),
    commandCount: v.number(),
    logSignature: v.string(),
  }),
  handler: async (ctx, args) => {
    const who = await principal(ctx);
    user(who);
    const row = await draft(ctx, who, args.draftId),
      commands = (await log(ctx, who.workspaceId, args.draftId)).map(
        (e) => e.command,
      );
    if (signature(row.revision, commands) !== args.expectedLogSignature)
      throw new ConvexError("Draft changed since review");
    const prior = await draftChanges(ctx, who.workspaceId, args.draftId);
    const next = resolvedCommands(
      commands,
      await draftConflicts(ctx, who, prior, commands, row.createdAt),
      args.choices,
    );
    if (!next) throw new ConvexError("Live version changed since review");
    const graph = openGraph(ctx, who);
    try {
      await execute(graph, next, who.workspaceId, row.createdAt, {
        host: true,
        author: draftAuthor(row),
      });
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      throw new ConvexError("A remaining draft step no longer applies");
    }
    await replaceDraft(ctx, row, next, graph, {
      replayPrior: prior,
      rebase: true,
    });
    return {
      draftId: row.draftId,
      commandCount: next.length,
      logSignature: signature(row.revision + 1, next),
    };
  },
});

/**
 * The draft's own author fixes it in place: removes, replaces, and appends
 * steps, restates the intent, and answers comments, all or nothing. Unlike
 * `reviseDraft`, which is a reviewer's edit, it reaches only the caller's own
 * drafts, so a service may call it.
 */
export const amendDraft = mutation({
  args: {
    draftId: v.string(),
    expectedLogSignature: v.string(),
    removals: v.array(v.number()),
    replacements: v.array(
      v.object({ commandIndex: v.number(), command: publicCommand }),
    ),
    commands: v.array(publicCommand),
    intent: v.optional(v.string()),
    replies: v.array(v.object({ feedbackId: v.string(), reply: v.string() })),
  },
  returns: v.object({
    draftId: v.string(),
    commandCount: v.number(),
    logSignature: v.string(),
  }),
  handler: async (ctx, args) => {
    const who = await principal(ctx),
      row = await draft(ctx, who, args.draftId, true),
      commands = clean(
        (await log(ctx, who.workspaceId, args.draftId)).map((e) => e.command),
      );
    if (signature(row.revision, commands) !== args.expectedLogSignature)
      throw new ConvexError("Draft changed since it was read");
    const added = [
      ...args.replacements.map((r) => r.command),
      ...args.commands,
    ];
    // The replay below trusts refs the host staged for the existing steps, so
    // a new step must not bring one of its own.
    for (const { args: input } of added)
      if (
        record(input).apiKey !== undefined ||
        record(input).connectionString !== undefined
      )
        throw new ConvexError("Credentials must be staged through the host");
    const removed = new Set(args.removals),
      replaced = new Map(
        args.replacements.map((r) => [r.commandIndex, r.command]),
      ),
      touched = [
        ...args.removals,
        ...args.replacements.map((r) => r.commandIndex),
      ];
    if (new Set(touched).size !== touched.length)
      throw new ConvexError("A step can be changed only once per revision");
    for (const index of touched)
      if (!(index in commands))
        throw new ConvexError(`The draft has no step ${index}`);
    await replyToFeedback(ctx, row, args.replies);
    if (!touched.length && !added.length && args.intent === undefined)
      return {
        draftId: row.draftId,
        commandCount: commands.length,
        logSignature: args.expectedLogSignature,
      };
    try {
      return await replayDraft(
        ctx,
        who,
        row,
        [
          ...commands
            .map((c, i) => replaced.get(i) ?? c)
            .filter((_, i) => !removed.has(i)),
          ...args.commands,
        ],
        args.intent,
      );
    } catch (error) {
      // A plain error's message is withheld from clients in production, and
      // the author needs it to correct the revision.
      if (error instanceof ConvexError) throw error;
      throw new ConvexError(
        error instanceof Error ? error.message : String(error),
      );
    }
  },
});

export const projectInfo = query({
  args: {},
  returns: v.object({
    projectId: v.string(),
    name: v.string(),
    version: v.string(),
    schemaVersion: v.number(),
    createdAt: v.string(),
    createdBy: v.string(),
  }),
  handler: async (ctx) => {
    const who = await principal(ctx);
    const row = await ctx.db
      .query("workspaces")
      .withIndex("by_workspaceId", (q) => q.eq("workspaceId", who.workspaceId))
      .unique();
    if (!row) throw new Error("Project not initialized");
    return {
      projectId: row.projectId,
      name: row.name,
      version: row.version,
      schemaVersion: row.schemaVersion,
      createdAt: new Date(row.createdAt).toISOString(),
      createdBy: row.createdBy,
    };
  },
});
