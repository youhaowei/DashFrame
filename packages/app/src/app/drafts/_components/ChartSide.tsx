import { UnsavedVisualizationPreview } from "@/components/visualizations/VisualizationPreview";
import type { Insight, Visualization } from "@dashframe/types";
import type { ArtifactSet } from "./draft-artifacts";

const CHART_HEIGHT = 220; // px

/** A chart drawn from one side of a draft, saved or not. */
export function ChartSide({
  chart,
  insight,
  set,
  height = CHART_HEIGHT,
}: {
  chart: Visualization;
  insight: Insight;
  set: ArtifactSet;
  height?: number;
}) {
  const tables = [
    insight.source.sourceId,
    ...(insight.joins ?? []).map((join) => join.rightTableId),
  ].flatMap((id) => set.tables.get(id) ?? []);
  return (
    <UnsavedVisualizationPreview
      visualization={chart}
      insight={insight}
      dataTable={set.tables.get(insight.source.sourceId)}
      metricLabelFields={tables.flatMap((table) => table.fields ?? [])}
      height={height}
      fallback={
        <p
          className="flex items-center justify-center text-xs text-neutral-fg-subtle"
          style={{ height }}
        >
          Couldn&apos;t draw this chart.
        </p>
      }
    />
  );
}
