import { v } from "convex/values";
import { mutation } from "./_generated/server";
import { openGraph, persist, principal, user } from "./store";

/**
 * A person read the note against its changed charts and it still holds. Only
 * the charts they were shown are cleared, and only while each still shows what
 * they saw. Not a command, so an agent cannot
 * vouch for a note.
 */
export const confirm = mutation({
  args: {
    dashboardId: v.string(),
    noteId: v.string(),
    charts: v.array(v.object({ itemId: v.string(), shows: v.string() })),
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
        (chart) =>
          !args.charts.some(
            (seen) =>
              seen.itemId === chart.itemId && seen.shows === chart.shows,
          ),
      );
      return charts.length ? [{ ...mark, charts }] : [];
    });
    if (!row.outdatedNotes.length) delete row.outdatedNotes;
    await persist(ctx, who.workspaceId, graph);
    return null;
  },
});
