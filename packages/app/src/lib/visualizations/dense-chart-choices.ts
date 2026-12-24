import { DATE_GRAINS, type ChartDensity } from "@dashframe/engine";
import {
  CHART_TYPE_METADATA,
  parseEncoding,
  type TemporalAggregation,
  type Visualization,
  type VisualizationType,
} from "@dashframe/types";

type RestyledChart = Pick<Visualization, "visualizationType" | "encoding">;

/** A change to a chart: another type, a date grouping on one axis, or both. */
export interface ChartRestyle {
  visualizationType?: VisualizationType;
  grouping?: { axis: "x" | "y"; aggregation: TemporalAggregation };
}

export function restyleChart<T extends RestyledChart>(
  chart: T,
  { visualizationType, grouping }: ChartRestyle,
): T {
  return {
    ...chart,
    ...(visualizationType ? { visualizationType } : {}),
    ...(grouping
      ? {
          encoding: {
            ...chart.encoding,
            [`${grouping.axis}Transform`]: {
              type: "date",
              transform: {
                kind: "temporal",
                aggregation: grouping.aggregation,
              },
            },
          },
        }
      : {}),
  };
}

export interface DenseChartChoice {
  label: string;
  restyle: ChartRestyle;
}

const MAX_GROUPINGS = 3;

function showAs(visualizationType: VisualizationType): DenseChartChoice {
  const name = CHART_TYPE_METADATA[visualizationType].displayName;
  return {
    label: `Show as ${name.toLowerCase()}`,
    restyle: { visualizationType },
  };
}

/** Date groupings of the bars' own axis that leave few enough bars. */
function groupingChoices(
  axis: "x" | "y",
  counts: Record<(typeof DATE_GRAINS)[number]["grain"], number>,
  limit: number,
): DenseChartChoice[] {
  return DATE_GRAINS.filter(
    ({ grain }) => counts[grain] >= 2 && counts[grain] <= limit,
  )
    .slice(0, MAX_GROUPINGS)
    .map(({ grain, aggregation }) => ({
      label: `Group by ${grain}`,
      restyle: { grouping: { axis, aggregation } },
    }));
}

/** The changes that make a chart with too many marks readable. */
export function denseChartChoices(
  chart: RestyledChart,
  density: ChartDensity,
): DenseChartChoice[] {
  if (density.mark === "point") {
    return density.x === "number" && density.y === "number"
      ? [showAs("hexbin"), showAs("heatmap")]
      : [];
  }

  const [axis, valueAxis] =
    chart.visualizationType === "barX"
      ? (["y", "x"] as const)
      : (["x", "y"] as const);
  const { encoding = {} } = chart;
  // Only a metric can be recalculated per period, and a field carries one date
  // grouping per chart, so it can't also be the color.
  const canGroup =
    parseEncoding(encoding[valueAxis])?.type === "metric" &&
    encoding.color !== encoding[axis];
  const counts = canGroup ? density.dates?.counts : undefined;
  const choices = counts ? groupingChoices(axis, counts, density.limit) : [];
  if (axis === "x" && density.x !== "other") {
    const days = counts?.day ?? 0;
    // A metric per raw timestamp is mostly ones; per day it shows the trend.
    choices.push(
      days > 1 && days < density.count
        ? {
            label: "Show as daily line",
            restyle: {
              visualizationType: "line",
              grouping: { axis, aggregation: "yearMonthDay" },
            },
          }
        : showAs("line"),
    );
  }
  return choices;
}
