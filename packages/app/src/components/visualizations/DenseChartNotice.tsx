import {
  denseChartChoices,
  type ChartRestyle,
} from "@/lib/visualizations/dense-chart-choices";
import type { ChartDensity } from "@dashframe/engine";
import { CHART_TYPE_METADATA, type Visualization } from "@dashframe/types";
import { Button } from "@wystack/ui-react";

/** Stands in for a chart with more marks than a person can read. */
export function DenseChartNotice({
  chart,
  density,
  compact = false,
  onRestyle,
  onShowTable,
}: {
  chart: Pick<Visualization, "visualizationType" | "encoding">;
  density: ChartDensity;
  /** Leave out the counts, for a thumbnail. */
  compact?: boolean;
  /** Omit where the chart can't be changed. */
  onRestyle?: (restyle: ChartRestyle) => void;
  onShowTable?: () => void;
}) {
  const { mark, count, limit } = density;
  const { displayName } = CHART_TYPE_METADATA[chart.visualizationType];
  const choices = onRestyle ? denseChartChoices(chart, density) : [];
  return (
    <div className="flex h-full w-full flex-col items-center justify-center overflow-auto p-3 text-center">
      <p className="text-sm font-medium text-neutral-fg">
        Too many {mark}s to read
      </p>
      {!compact && (
        <p className="mt-1 text-xs text-neutral-fg-subtle">
          This chart has {count.toLocaleString()} {mark}s. {displayName} charts
          show up to {limit.toLocaleString()}.
        </p>
      )}
      {(choices.length > 0 || onShowTable) && (
        <div className="mt-3 flex flex-wrap justify-center gap-2">
          {choices.map(({ label, restyle }) => (
            <Button
              key={label}
              label={label}
              variant="outline"
              size="sm"
              onClick={() => onRestyle?.(restyle)}
            />
          ))}
          {onShowTable && (
            <Button
              label="Show as table"
              variant="outline"
              size="sm"
              onClick={onShowTable}
            />
          )}
        </div>
      )}
    </div>
  );
}
