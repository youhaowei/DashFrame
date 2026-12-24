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
  /** A list failed to load, so an artifact missing here may still exist. */
  isError: boolean;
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
    isError: [insights, charts, tables].some(
      ({ status }) => status === "error",
    ),
  };
}

export function useDraftArtifacts(draftId: string | null): DraftArtifacts {
  const saved = useArtifactSet({});
  const drafted = useArtifactSet(draftId ? { draftId } : "skip");
  return {
    isLoading: saved.isLoading || drafted.isLoading,
    isError: saved.isError || drafted.isError,
    before: saved.set,
    after: drafted.set,
  };
}

/** Each column's field name; null where two tables name it differently. */
function columnNames({ tables }: ArtifactSet): Map<string, string | null> {
  const names = new Map<string, string | null>();
  for (const { fields } of tables.values())
    for (const field of fields ?? []) {
      const column = field.columnName ?? field.name;
      const known = names.get(column) ?? field.name;
      const agreed = names.get(column) !== null && known === field.name;
      names.set(column, agreed ? field.name : null);
    }
  return names;
}

/**
 * Names for the ids a change refers to. The draft's own version wins, so a
 * chart or field it creates or renames reads as it will once published; the
 * saved one names what the draft removes.
 */
export function artifactNames({ before, after }: DraftArtifacts): ChangeNames {
  const sides = [before, after];
  const tables = sides.flatMap((side) => [...side.tables.values()]);
  const insights = sides.flatMap((side) => [...side.insights.values()]);
  const fields = new Map(
    tables.flatMap((table) =>
      (table.fields ?? []).map((field) => [field.id as string, field.name]),
    ),
  );
  const metrics = new Map(
    [...tables, ...insights].flatMap((owner) =>
      (owner.metrics ?? []).map((metric) => [metric.id as string, metric.name]),
    ),
  );
  const columns = new Map([...columnNames(before), ...columnNames(after)]);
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
