/**
 * Which reports a pending draft would change. A draft is a log of commands;
 * each command targets one node: `dashboardId` for a report item edit, `nodeId`
 * for a field or metric edit, otherwise `id` (a rename, delete, chart or
 * question edit). A command changes a report when its target is the report
 * itself, a chart placed on it, or a question behind one of those charts,
 * including a question composed on top of it. The reports collection puts
 * these reports under "Needs attention" with a way into the draft's review.
 */
export interface PendingReportDraft {
  draftId: string;
  /** Commands in the draft that touch this report. */
  changes: number;
}

type DraftLogCommand = { path: string; args: unknown };

export interface ReportDependencyGraph {
  reports: ReadonlyArray<{
    id: string;
    items: ReadonlyArray<{ visualizationId?: string }>;
  }>;
  visualizations: ReadonlyArray<{ id: string; insightId: string }>;
  insights: ReadonlyArray<{
    id: string;
    /** Absent only on a partially loaded row; such a question has no parent. */
    source?: { sourceType: string; sourceId: string };
  }>;
}

export function pendingDraftsByReport(
  graph: ReportDependencyGraph,
  logs: ReadonlyArray<{
    draftId: string;
    commands: readonly DraftLogCommand[];
  }>,
): Map<string, PendingReportDraft> {
  const reportsByNode = indexReportsByNode(graph);
  const byReport = new Map<string, PendingReportDraft>();
  for (const { draftId, commands } of logs) {
    for (const command of commands) {
      for (const reportId of touchedReports(command.args, reportsByNode)) {
        const current = byReport.get(reportId);
        // One draft per report is enough to act on; the first one listed wins.
        if (current && current.draftId !== draftId) continue;
        byReport.set(reportId, {
          draftId,
          changes: (current?.changes ?? 0) + 1,
        });
      }
    }
  }
  return byReport;
}

/** Every node id a report depends on, mapped to the reports that use it. */
function indexReportsByNode({
  reports,
  visualizations,
  insights,
}: ReportDependencyGraph): Map<string, Set<string>> {
  const reportsByNode = new Map<string, Set<string>>();
  const add = (nodeId: string, reportId: string) => {
    const reportIds = reportsByNode.get(nodeId) ?? new Set<string>();
    reportIds.add(reportId);
    reportsByNode.set(nodeId, reportIds);
  };

  const insightByVisualization = new Map(
    visualizations.map((view) => [view.id, view.insightId]),
  );
  const parentByInsight = new Map(
    insights.flatMap((insight) =>
      insight.source?.sourceType === "insight"
        ? [[insight.id, insight.source.sourceId] as const]
        : [],
    ),
  );

  for (const report of reports) {
    add(report.id, report.id);
    for (const item of report.items) {
      if (!item.visualizationId) continue;
      add(item.visualizationId, report.id);
      // Walk the question and every question it is composed on. The visited
      // set bounds the walk if a cycle ever slips into stored data.
      const seen = new Set<string>();
      let insightId = insightByVisualization.get(item.visualizationId);
      while (insightId && !seen.has(insightId)) {
        seen.add(insightId);
        add(insightId, report.id);
        insightId = parentByInsight.get(insightId);
      }
    }
  }
  return reportsByNode;
}

function touchedReports(
  args: unknown,
  reportsByNode: ReadonlyMap<string, ReadonlySet<string>>,
): ReadonlySet<string> {
  if (!args || typeof args !== "object") return new Set();
  const { id, nodeId, dashboardId } = args as Record<string, unknown>;
  // The command's target, in the order the command vocabulary assigns it.
  const target = [dashboardId, nodeId, id].find(
    (value): value is string => typeof value === "string",
  );
  return (target && reportsByNode.get(target)) || new Set();
}
