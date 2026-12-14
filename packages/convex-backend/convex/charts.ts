import { COMMAND_PATHS, cmd } from "@dashframe/types";
import { ConvexError, v } from "convex/values";
import { mutation, type MutationCtx } from "./_generated/server";
import { execute } from "./engine";
import { frameHistory, pruneFrames } from "./frameRetention";
import { Graph } from "./graph";
import { openGraph, persist, principal, user } from "./store";
import { publicCommand, record } from "./values";

export const start = mutation({
  args: { reportId: v.string(), tableId: v.string(), name: v.string() },
  returns: v.object({ insightId: v.string(), chartId: v.string() }),
  handler: async (ctx, { reportId, tableId, name }) => {
    const who = await principal(ctx);
    user(who);
    const graph = openGraph(ctx, who);
    await graph.get("dashboards", reportId);
    const insightId = crypto.randomUUID();
    const chartId = crypto.randomUUID();
    await execute(
      graph,
      [
        cmd("CreateInsight", {
          id: insightId,
          name,
          source: { sourceType: "dataTable", sourceId: tableId },
          selectedFields: [],
        }),
      ],
      who.workspaceId,
      Date.now(),
    );
    (await graph.get("insights", insightId)).newChart = {
      owner: who.owner,
      reportId,
      chartId,
    };
    await persist(ctx, who.workspaceId, graph);
    return { insightId, chartId };
  },
});

const version = {
  insightId: v.string(),
  chartId: v.string(),
  revision: v.number(),
};
async function current(
  ctx: MutationCtx,
  args: { insightId: string; chartId: string; revision: number },
) {
  const who = await principal(ctx);
  user(who);
  const graph = openGraph(ctx, who);
  const insight = await graph.get("insights", args.insightId);
  const mark = insight.newChart;
  if (!mark || mark.owner !== who.owner || mark.chartId !== args.chartId)
    throw new ConvexError("Unfinished chart unavailable");
  if (insight.revision !== args.revision)
    throw new ConvexError("Chart changed");
  return { graph, insight, mark };
}

// Only the chart and its tile may be created here. The command engine checks
// both definitions. Clearing the mark rolls back with either failed command.
export const land = mutation({
  args: { ...version, commands: v.array(publicCommand) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { graph, insight, mark } = await current(ctx, args);
    const [chart, tile] = args.commands;
    if (
      args.commands.length !== 2 ||
      chart?.path !== COMMAND_PATHS.CreateVisualization ||
      record(chart.args).id !== mark.chartId ||
      record(chart.args).insightId !== insight.id ||
      tile?.path !== COMMAND_PATHS.AddDashboardItem ||
      record(tile.args).dashboardId !== mark.reportId ||
      record(record(tile.args).item).type !== "visualization" ||
      record(record(tile.args).item).visualizationId !== mark.chartId ||
      !Array.isArray(insight.definition?.selectedFields) ||
      !insight.definition.selectedFields.length ||
      !Array.isArray(insight.definition.metrics) ||
      !insight.definition.metrics.length
    )
      throw new ConvexError("Invalid chart placement");
    delete insight.newChart;
    await execute(graph, args.commands, graph.workspaceId, Date.now());
    await persist(ctx, graph.workspaceId, graph);
    return null;
  },
});

// Address the insight by table, never a polymorphic DeleteNode id. A saved
// visualization or downstream insight keeps the row but not its recovery mark.
async function retire(ctx: MutationCtx, graph: Graph, insightId: string) {
  const insight = await graph.get("insights", insightId);
  delete insight.newChart;
  // The graph hides other owners' unfinished work. Check for any reference
  // before deletion without returning the dependent's identity to the caller.
  const downstream = await ctx.db
    .query("insights")
    .withIndex("by_workspaceId_and_id", (q) =>
      q.eq("workspaceId", graph.workspaceId),
    )
    .filter((q) => q.eq(q.field("definition.source.sourceId"), insightId))
    .first();
  if (downstream || (await graph.scan("visualizations", { insightId })).length)
    return;
  // Reuse the host's bounded frame retention and cleanup outbox. Source
  // history, shared frames and inconclusive scans keep their parent insight.
  const frames = await frameHistory(ctx, graph.workspaceId, { insightId });
  if (!frames) return;
  const retained = await pruneFrames(
    ctx,
    graph.workspaceId,
    frames,
    (frame) => !!frame.sourceId || !!frame.definitionId,
  );
  if (!retained.size) graph.delete("insights", insightId);
}

export const discard = mutation({
  args: version,
  returns: v.null(),
  handler: async (ctx, args) => {
    const { graph, insight } = await current(ctx, args);
    await retire(ctx, graph, insight.id);
    await persist(ctx, graph.workspaceId, graph);
    return null;
  },
});

// No session-supplied insight ids, guesses from an empty list, or fallback
// to the last admitted user. Ordinary insights have no report mark at all.
// One cleanup transaction per record: frame pruning can spend the full
// workspace reference-scan budget on one chart.
const RETIRE_BATCH = 1;
export const retireUnowned = mutation({
  args: { reportId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { reportId }) => {
    const who = await principal(ctx);
    user(who);
    const rows = await ctx.db
      .query("insights")
      .withIndex("by_report_owner", (q) =>
        q
          .eq("workspaceId", who.workspaceId)
          .eq("newChart.reportId", reportId)
          .eq("newChart.owner", undefined),
      )
      .take(RETIRE_BATCH + 1);
    if (!rows.length) return false;
    const graph = new Graph(ctx, who.workspaceId, new Map(), null);
    await graph.get("dashboards", reportId);
    for (const row of rows.slice(0, RETIRE_BATCH)) {
      if (row.newChart && row.newChart.owner === undefined)
        await retire(ctx, graph, row.id);
    }
    await persist(ctx, who.workspaceId, graph);
    return rows.length > RETIRE_BATCH;
  },
});
