import type { ChangeNames } from "@/components/preview-diff/readable-values";
import { useArtifactList } from "@/data/artifact-lists";
import { api } from "@dashframe/convex-backend/api";
import type {
  DataTable,
  Insight,
  PreviewDiff,
  Visualization,
} from "@dashframe/types";
import { useMemo } from "react";

/** The insights, charts and tables on one side of a draft. */
export interface ArtifactSet {
  insights: ReadonlyMap<string, Insight>;
  visualizations: ReadonlyMap<string, Visualization>;
  tables: ReadonlyMap<string, DataTable>;
}

/** What a draft changes, as saved now and as it will be once published. */
export interface DraftArtifacts {
  isLoading: boolean;
  before: ArtifactSet;
  after: ArtifactSet;
}

function byId<Item extends { id: string }>(
  items: readonly Item[] | undefined,
): ReadonlyMap<string, Item> {
  return new Map((items ?? []).map((item) => [item.id, item]));
}

function useArtifactSet(args: { draftId?: string } | "skip") {
  const insights = useArtifactList({ query: api.app.listInsights, args });
  const charts = useArtifactList({ query: api.app.listVisualizations, args });
  const tables = useArtifactList({ query: api.app.listDataTables, args });
  const insightRows = insights.status === "success" ? insights.data : undefined;
  const chartRows = charts.status === "success" ? charts.data : undefined;
  const tableRows = tables.status === "success" ? tables.data : undefined;
  const set = useMemo<ArtifactSet>(
    () => ({
      insights: byId(insightRows),
      visualizations: byId(chartRows),
      tables: byId(tableRows),
    }),
    [insightRows, chartRows, tableRows],
  );
  return {
    set,
    isLoading: [insights, charts, tables].some(
      ({ status }) => status === "pending",
    ),
  };
}

export function useDraftArtifacts(draftId: string | null): DraftArtifacts {
  const saved = useArtifactSet({});
  const drafted = useArtifactSet(draftId ? { draftId } : "skip");
  return {
    isLoading: saved.isLoading || drafted.isLoading,
    before: saved.set,
    after: drafted.set,
  };
}

/**
 * Names for the ids a change refers to. The draft's own version wins, so a
 * chart or field it creates or renames reads as it will once published; the
 * saved one names what the draft removes.
 */
export function artifactNames({ before, after }: DraftArtifacts): ChangeNames {
  const fields = new Map<string, string>();
  const metrics = new Map<string, string>();
  const columns = new Map<string, string | null>();
  for (const { insights, tables } of [before, after]) {
    const sideColumns = new Map<string, string | null>();
    for (const table of tables.values()) {
      for (const field of table.fields ?? []) {
        fields.set(field.id, field.name);
        const column = field.columnName ?? field.name;
        const named = sideColumns.get(column);
        // Two tables may give one column different names; then it names neither.
        sideColumns.set(
          column,
          named === undefined || named === field.name ? field.name : null,
        );
      }
      for (const metric of table.metrics ?? [])
        metrics.set(metric.id, metric.name);
    }
    for (const insight of insights.values())
      for (const metric of insight.metrics ?? [])
        metrics.set(metric.id, metric.name);
    for (const [column, name] of sideColumns) columns.set(column, name);
  }
  return {
    visualization: (id) =>
      (after.visualizations.get(id) ?? before.visualizations.get(id))?.name,
    field: (id) => fields.get(id),
    metric: (id) => metrics.get(id),
    column: (column) => columns.get(column) ?? undefined,
    source: (id) =>
      (
        after.tables.get(id) ??
        after.insights.get(id) ??
        before.tables.get(id) ??
        before.insights.get(id)
      )?.name,
  };
}

/**
 * Whether the draft also changes what an insight reads: its table, a joined
 * table, or an insight it is built on. A result is computed from the saved
 * sources, so that insight's new result can't be shown before publishing.
 */
export function draftChangesSource(
  insight: Insight,
  after: ArtifactSet,
  diff: Pick<PreviewDiff, "directNodes">,
): boolean {
  const changed = new Set(
    diff.directNodes
      .filter(
        ({ kind, change, proposedDefinition }) =>
          (kind === "dataTable" || kind === "insight") &&
          change !== "noop" &&
          // A new name changes no result.
          Object.keys(proposedDefinition).some((key) => key !== "name"),
      )
      .map(({ nodeId }) => nodeId as string),
  );
  const seen = new Set<string>([insight.id]);
  let current: Insight | undefined = insight;
  while (current) {
    const sourceId: string = current.source.sourceId;
    if (
      changed.has(sourceId) ||
      (current.joins ?? []).some((join) => changed.has(join.rightTableId))
    )
      return true;
    if (current.source.sourceType !== "insight" || seen.has(sourceId))
      return false;
    seen.add(sourceId);
    current = after.insights.get(sourceId);
  }
  return false;
}
