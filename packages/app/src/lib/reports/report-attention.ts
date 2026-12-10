/**
 * Which reports a pending draft would change. A draft is a log of commands;
 * a command touches a report when it names it as its node (`id`, as a rename
 * or delete does) or as the report it edits (`dashboardId`, as adding,
 * moving or removing an item does). The reports collection puts these
 * reports under "Needs attention" with a way into the draft's review.
 */
export interface PendingReportDraft {
  draftId: string;
  /** Commands in the draft that touch this report. */
  changes: number;
}

type DraftLogCommand = { path: string; args: unknown };

export function pendingDraftsByReport(
  reportIds: ReadonlySet<string>,
  logs: ReadonlyArray<{
    draftId: string;
    commands: readonly DraftLogCommand[];
  }>,
): Map<string, PendingReportDraft> {
  const byReport = new Map<string, PendingReportDraft>();
  for (const { draftId, commands } of logs) {
    for (const command of commands) {
      const reportId = touchedReport(command.args, reportIds);
      if (!reportId) continue;
      const current = byReport.get(reportId);
      // One draft per report is enough to act on; the first one listed wins.
      if (current && current.draftId !== draftId) continue;
      byReport.set(reportId, {
        draftId,
        changes: (current?.changes ?? 0) + 1,
      });
    }
  }
  return byReport;
}

function touchedReport(
  args: unknown,
  reportIds: ReadonlySet<string>,
): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const { id, dashboardId } = args as { id?: unknown; dashboardId?: unknown };
  if (typeof dashboardId === "string" && reportIds.has(dashboardId))
    return dashboardId;
  if (typeof id === "string" && reportIds.has(id)) return id;
  return undefined;
}
