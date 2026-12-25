import { queryStatus } from "@/data/query-status";
import { useArtifactList } from "@/data/artifact-lists";
import {
  pendingDraftsByReport,
  type PendingReportDraft,
} from "@/lib/reports/report-attention";
import { api } from "@dashframe/convex-backend/api";
import type { Dashboard, Visualization } from "@dashframe/types";
import { useQueries, useQuery_experimental as useQuery } from "convex/react";
import { useMemo } from "react";

/**
 * The reports each pending draft would change, read from the drafts' command
 * logs and traced through the charts and questions each report depends on.
 * Reports whether any query needed for that mapping failed so the page can
 * flag incomplete attention status without blocking browsing.
 */
export function usePendingReportDrafts(
  dashboards: readonly Dashboard[],
  visualizations: readonly Visualization[],
) {
  const insightsQuery = queryStatus(
    useArtifactList({ query: api.app.listInsights, args: {} }),
  );
  const draftsQuery = queryStatus(
    useQuery({ query: api.app.listDrafts, args: {} }),
  );
  const insights = insightsQuery.data;
  const drafts = draftsQuery.data;
  // One stable request per set of drafts: `useQueries` resubscribes whenever
  // it is handed a new request object.
  const draftIdsKey = (drafts ?? []).map((draft) => draft.draftId).join(",");
  const requests = useMemo(
    () =>
      Object.fromEntries(
        (draftIdsKey ? draftIdsKey.split(",") : []).map((draftId) => [
          draftId,
          { query: api.app.getDraftLog, args: { draftId } },
        ]),
      ),
    [draftIdsKey],
  );
  const logs = useQueries(requests);
  const draftLogFailed = Object.values(logs).some(
    (entry) => entry instanceof Error,
  );
  const pendingDrafts = useMemo(() => {
    const loaded = (drafts ?? []).flatMap((draft) => {
      const commands = logs[draft.draftId];
      return Array.isArray(commands)
        ? [{ draftId: draft.draftId, commands }]
        : [];
    });
    return pendingDraftsByReport(
      { reports: dashboards, visualizations, insights: insights ?? [] },
      loaded,
    );
  }, [dashboards, visualizations, insights, drafts, logs]);

  return {
    pendingDrafts,
    unavailable: insightsQuery.isError || draftsQuery.isError || draftLogFailed,
  };
}

export function pendingDraftLabel(draft: PendingReportDraft) {
  return `Draft · ${draft.changes} change${draft.changes === 1 ? "" : "s"} to review`;
}
