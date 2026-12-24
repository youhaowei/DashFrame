import { COMMAND_PATHS, cmd } from "@dashframe/types";
import { ConvexError, v } from "convex/values";
import { mutation, type MutationCtx } from "./_generated/server";
import { execute } from "./engine";
import { frameBudget } from "./graph";
import {
  openGraph,
  persist,
  principal,
  retireCharts,
  rowValue,
  user,
} from "./store";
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
  const insight = await graph.find("insights", args.insightId);
  const mark = insight?.newChart;
  if (
    !insight ||
    !mark ||
    mark.owner !== who.owner ||
    mark.chartId !== args.chartId
  )
    throw new ConvexError("Unfinished chart unavailable");
  if (insight.revision !== args.revision)
    throw new ConvexError("Chart changed");
  return { graph, insight, mark };
}

// Only the chart and its tile may be created here, with the report's other tiles
// saved at the rows they are drawn. The command engine checks every definition.
// Clearing the mark rolls back with any failed command.
export const land = mutation({
  args: { ...version, commands: v.array(publicCommand) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { graph, insight, mark } = await current(ctx, args);
    const chart = args.commands[0];
    const tile = args.commands[args.commands.length - 1];
    const movesTilesOnly = args.commands
      .slice(1, -1)
      .every(
        (move) =>
          move.path === COMMAND_PATHS.UpdateDashboardItem &&
          record(move.args).dashboardId === mark.reportId &&
          Object.keys(record(record(move.args).updates)).every(
            (key) => key === "y",
          ),
      );
    if (
      args.commands.length < 2 ||
      !movesTilesOnly ||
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

export const discard = mutation({
  args: version,
  returns: v.null(),
  handler: async (ctx, args) => {
    const { graph, insight } = await current(ctx, args);
    await retireCharts(ctx, graph.workspaceId, [insight], frameBudget());
    return null;
  },
});

// No session-supplied insight ids, guesses from an empty list, or fallback
// to the last admitted user. Ordinary insights have no report mark at all.
// Keep report-load cleanup incremental, even for long frame histories.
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
    await openGraph(ctx, who).get("dashboards", reportId);
    await retireCharts(
      ctx,
      who.workspaceId,
      rows.slice(0, RETIRE_BATCH).map(rowValue),
      frameBudget(),
    );
    return rows.length > RETIRE_BATCH;
  },
});
