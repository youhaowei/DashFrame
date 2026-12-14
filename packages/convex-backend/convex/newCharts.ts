import { v, ConvexError } from "convex/values";
import { COMMAND_PATHS } from "@dashframe/types";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { deploymentMode } from "./admissionConfig";
import { execute } from "./engine";
import type { Graph } from "./graph";
import {
  find,
  openGraph,
  persist,
  principal,
  user,
  type Principal,
} from "./store";
import { publicCommand, type Command } from "./values";

/**
 * A new chart is built in a report tab on an insight of its own, and reaches
 * the report only once it has something to plot. Until then the insight is
 * marked with who started it, on which report, as which chart (`newChart`),
 * so the chart survives the browser closing and only its starter can find,
 * finish or discard it. The mark is set in the same transaction that creates
 * the insight and cleared in the one that lands or discards it: a create that
 * never reached the server leaves nothing behind, and one that arrives late is
 * found like any other.
 */

/**
 * The most unfinished charts one person can have on a report. Starting or
 * claiming one more is refused, so every marked chart stays in `list`.
 */
const LIST_LIMIT = 50;

type NewChart = { owner: string; reportId: string; chartId: string };

const markOf = (row: { newChart?: NewChart }) => row.newChart;

async function requireUser(ctx: QueryCtx): Promise<Principal> {
  const who = await principal(ctx);
  user(who);
  return who;
}

async function requireReport(ctx: QueryCtx, who: Principal, reportId: string) {
  if (!(await find(ctx, who.workspaceId, "dashboards", reportId)))
    throw new ConvexError("Report not found");
}

async function chartExists(ctx: QueryCtx, who: Principal, chartId: string) {
  return !!(await find(ctx, who.workspaceId, "visualizations", chartId));
}

async function commit(
  ctx: Parameters<typeof persist>[0],
  who: Principal,
  commands: Command[],
  settle: (graph: Graph) => Promise<void>,
) {
  const graph = openGraph(ctx, who.workspaceId);
  const results = await execute(graph, commands, who.workspaceId, Date.now());
  await settle(graph);
  await persist(ctx, who.workspaceId, graph);
  return results;
}

function unfinishedOn(ctx: QueryCtx, who: Principal, reportId: string) {
  return ctx.db
    .query("insights")
    .withIndex("by_workspaceId_and_newChart", (q) =>
      q
        .eq("workspaceId", who.workspaceId)
        .eq("newChart.owner", who.owner)
        .eq("newChart.reportId", reportId),
    )
    .take(LIST_LIMIT);
}

async function atLimit(ctx: QueryCtx, who: Principal, reportId: string) {
  return (await unfinishedOn(ctx, who, reportId)).length >= LIST_LIMIT;
}

/** The unfinished charts the caller started on a report. */
export const list = query({
  args: { reportId: v.string() },
  returns: v.array(v.object({ insightId: v.string(), chartId: v.string() })),
  handler: async (ctx, args) => {
    const who = await requireUser(ctx);
    const rows = await unfinishedOn(ctx, who, args.reportId);
    return rows.flatMap((row) => {
      const mark = markOf(row);
      return mark ? [{ insightId: row.id, chartId: mark.chartId }] : [];
    });
  },
});

/** Creates a new chart's insight, marked as the caller's, on the report. */
export const start = mutation({
  args: { reportId: v.string(), chartId: v.string(), command: publicCommand },
  returns: v.object({ insightId: v.string() }),
  handler: async (ctx, args) => {
    const who = await requireUser(ctx);
    if (args.command.path !== COMMAND_PATHS.CreateInsight)
      throw new ConvexError("A new chart starts with its insight");
    await requireReport(ctx, who, args.reportId);
    if (await chartExists(ctx, who, args.chartId))
      throw new ConvexError("Chart already exists");
    if (await atLimit(ctx, who, args.reportId))
      throw new ConvexError(
        "Finish or close some of this report's unsaved charts first",
      );
    const insightId = String((args.command.args as { id?: unknown }).id);
    await commit(ctx, who, [args.command], async (graph) => {
      const insight = await graph.get("insights", insightId);
      insight.newChart = {
        owner: who.owner,
        reportId: args.reportId,
        chartId: args.chartId,
      };
    });
    return { insightId };
  },
});

/**
 * Puts the caller's new chart on its report: its visualization and its tile,
 * nothing else, with the mark cleared in the same transaction so a later
 * delete of the saved chart cannot bring it back as unfinished. Landing a
 * chart that already landed is a no-op.
 */
export const land = mutation({
  args: {
    insightId: v.string(),
    chartId: v.string(),
    commands: v.array(publicCommand),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const who = await requireUser(ctx);
    if (await chartExists(ctx, who, args.chartId)) return null;
    const row = await find(ctx, who.workspaceId, "insights", args.insightId);
    const mark = row && markOf(row);
    if (!mark || mark.owner !== who.owner || mark.chartId !== args.chartId)
      throw new ConvexError("Not your unfinished chart");
    const [chart, tile, ...rest] = args.commands;
    if (!chart || !tile || rest.length)
      throw new ConvexError("A new chart lands as its chart and its tile");
    const chartArgs = chart.args as { id?: unknown; insightId?: unknown };
    const tileArgs = tile.args as {
      dashboardId?: unknown;
      item?: { type?: unknown; visualizationId?: unknown };
    };
    if (
      chart.path !== COMMAND_PATHS.CreateVisualization ||
      chartArgs.id !== args.chartId ||
      chartArgs.insightId !== args.insightId ||
      tile.path !== COMMAND_PATHS.AddDashboardItem ||
      tileArgs.dashboardId !== mark.reportId ||
      tileArgs.item?.type !== "visualization" ||
      tileArgs.item.visualizationId !== args.chartId
    )
      throw new ConvexError("A new chart lands as its chart and its tile");
    await commit(ctx, who, args.commands, async (graph) => {
      delete (await graph.get("insights", args.insightId)).newChart;
    });
    return null;
  },
});

/**
 * Discards the caller's new chart: its insight goes unless something is built
 * on it by now, and either way it is no longer unfinished. Discarding one
 * that is already gone, or that landed, is a no-op.
 */
export const discard = mutation({
  args: { insightId: v.string(), chartId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const who = await requireUser(ctx);
    const row = await find(ctx, who.workspaceId, "insights", args.insightId);
    if (!row) return null;
    const mark = markOf(row);
    if (!mark) return null;
    if (mark.owner !== who.owner || mark.chartId !== args.chartId)
      throw new ConvexError("Not your unfinished chart");
    const deleteIfUnused = {
      path: COMMAND_PATHS.DeleteNode,
      args: { id: args.insightId, ifUnused: true },
    };
    await commit(ctx, who, [deleteIfUnused], async (graph) => {
      const kept = await graph.find("insights", args.insightId);
      if (kept) delete kept.newChart;
    });
    return null;
  },
});

/**
 * Whether the caller is provably the only person who can have started an
 * unmarked chart in this workspace: a local deployment serves one person; a
 * hosted workspace qualifies only when the caller is its one admitted user.
 */
async function soleUser(ctx: QueryCtx, who: Principal) {
  if (deploymentMode() === "local") return true;
  const admissions = await ctx.db
    .query("admissions")
    .withIndex("by_workspaceId", (q) => q.eq("workspaceId", who.workspaceId))
    .take(LIST_LIMIT + 1);
  // More than were read: an admitted account past them cannot be ruled out.
  if (admissions.length > LIST_LIMIT) return false;
  const admitted = admissions.filter(
    (admission) => admission.status === "admitted",
  );
  return admitted.length === 1 && `user:${admitted[0]!.subject}` === who.owner;
}

/**
 * Marks a new chart started before charts were marked — a tab an older
 * version left in this browser session — as the caller's, so it can be
 * finished or discarded. Only an insight that is provably the caller's and
 * still nothing but that chart's qualifies; anything else is left as it is.
 */
export const claim = mutation({
  args: { insightId: v.string(), chartId: v.string(), reportId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const who = await requireUser(ctx);
    const row = await find(ctx, who.workspaceId, "insights", args.insightId);
    if (!row || markOf(row)) return false;
    if ((row.createdBy as { kind?: unknown } | undefined)?.kind !== "user")
      return false;
    if (!(await find(ctx, who.workspaceId, "dashboards", args.reportId)))
      return false;
    if (await chartExists(ctx, who, args.chartId)) return false;
    const charted = await ctx.db
      .query("visualizations")
      .withIndex("by_workspaceId_and_insightId", (q) =>
        q.eq("workspaceId", who.workspaceId).eq("insightId", args.insightId),
      )
      .first();
    if (charted || !(await soleUser(ctx, who))) return false;
    if (await atLimit(ctx, who, args.reportId)) return false;
    await ctx.db.patch(row._id, {
      newChart: {
        owner: who.owner,
        reportId: args.reportId,
        chartId: args.chartId,
      },
    });
    return true;
  },
});
