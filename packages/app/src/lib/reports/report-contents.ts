import type { Dashboard, Visualization } from "@dashframe/types";

export function indexReportContents(visualizations: readonly Visualization[]) {
  return {
    visualizationById: new Map(
      visualizations.map((visualization) => [visualization.id, visualization]),
    ),
  };
}

/**
 * Resolve saved views, and the ids of their questions, in first-widget order,
 * and count the chart tiles whose saved view no longer exists: those tiles
 * cannot load, which is what puts a report under "Needs attention".
 */
export function resolveReportContents(
  report: Dashboard,
  indexes: ReturnType<typeof indexReportContents>,
) {
  const savedViews: Visualization[] = [];
  const savedViewIds = new Set<string>();
  let missingCharts = 0;

  for (const item of report.items) {
    if (item.type !== "visualization" || !item.visualizationId) continue;
    const visualization = indexes.visualizationById.get(item.visualizationId);
    if (!visualization) {
      missingCharts += 1;
      continue;
    }
    if (savedViewIds.has(visualization.id)) continue;
    savedViewIds.add(visualization.id);
    savedViews.push(visualization);
  }

  const questionIds = [...new Set(savedViews.map((view) => view.insightId))];

  return { savedViews, questionIds, missingCharts };
}
