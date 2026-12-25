import { v } from "convex/values";
import { mutation } from "./_generated/server";
import { openGraph, persist, principal, user } from "./store";

/**
 * A person read the note against its changed charts and it still holds. Only
 * the charts they were shown are cleared. Not a command, so an agent cannot
 * vouch for a note.
 */
export const confirm = mutation({
  args: {
    dashboardId: v.string(),
    noteId: v.string(),
    chartItemIds: v.array(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const who = await principal(ctx);
    user(who);
    const graph = openGraph(ctx, who);
    const row = await graph.get("dashboards", args.dashboardId);
    row.outdatedNotes = (row.outdatedNotes ?? []).flatMap((mark) => {
      if (mark.noteId !== args.noteId) return [mark];
      const charts = mark.charts.filter(
        (chart) => !args.chartItemIds.includes(chart.itemId),
      );
      return charts.length ? [{ ...mark, charts }] : [];
    });
    if (!row.outdatedNotes.length) delete row.outdatedNotes;
    await persist(ctx, who.workspaceId, graph);
    return null;
  },
});
