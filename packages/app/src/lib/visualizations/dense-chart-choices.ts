import { DATE_GRAINS, type ChartDensity } from "@dashframe/engine";
import {
  CHART_TYPE_METADATA,
  parseEncoding,
  type TemporalAggregation,
  type Visualization,
  type VisualizationEncoding,
  type VisualizationType,
} from "@dashframe/types";

type RestyledChart = Pick<Visualization, "visualizationType" | "encoding">;

type Axis = "x" | "y";

/** Dates on one axis grouped by period, for as long as it shows `field`. */
interface AxisGrouping {
  axis: Axis;
  field: string;
  aggregation: TemporalAggregation;
}

/** A change to a chart: another type, a date grouping on one axis, or both. */
export interface ChartRestyle {
  visualizationType?: VisualizationType;
  grouping?: AxisGrouping;
}

/**
 * Groups the axis the reader saw. A viewer can put another field on it, which
 * may hold no dates, so the grouping then no longer applies.
 */
export function groupAxis(
  encoding: VisualizationEncoding,
  grouping: AxisGrouping | undefined,
): VisualizationEncoding {
  if (!grouping || encoding[grouping.axis] !== grouping.field) return encoding;
  return {
    ...encoding,
    [`${grouping.axis}Transform`]: {
      type: "date",
      transform: { kind: "temporal", aggregation: grouping.aggregation },
    },
  };
}

export function restyleChart<T extends RestyledChart>(
  chart: T,
  { visualizationType, grouping }: ChartRestyle,
): T {
  return {
    ...chart,
    ...(visualizationType ? { visualizationType } : {}),
    ...(grouping
      ? { encoding: groupAxis(chart.encoding ?? {}, grouping) }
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
  axis: Axis,
  field: string,
  counts: Record<(typeof DATE_GRAINS)[number]["grain"], number>,
  limit: number,
): DenseChartChoice[] {
  return DATE_GRAINS.filter(
    ({ grain }) => counts[grain] >= 2 && counts[grain] <= limit,
  )
    .slice(0, MAX_GROUPINGS)
    .map(({ grain, aggregation }) => ({
      label: `Group by ${grain}`,
      restyle: { grouping: { axis, field, aggregation } },
    }));
}

// Only a metric can be recalculated per period, and a field carries one date
// grouping per chart, so it can't also be the color.
function canGroup(encoding: VisualizationEncoding, axis: Axis): boolean {
  return (
    parseEncoding(encoding[axis === "x" ? "y" : "x"])?.type === "metric" &&
    encoding.color !== encoding[axis]
  );
}

/**
 * The changes that make a chart with too many marks readable. `chart` is what
 * is on screen. Pass `saved` where a choice is written to the saved chart: a
 * viewer may have another field on the axis, and grouping must not land on the
 * saved one.
 */
export function denseChartChoices(
  chart: RestyledChart,
  density: ChartDensity,
  saved: VisualizationEncoding = chart.encoding ?? {},
): DenseChartChoice[] {
  if (density.mark === "point") {
    return density.x === "number" && density.y === "number"
      ? [showAs("hexbin"), showAs("heatmap")]
      : [];
  }

  const axis = chart.visualizationType === "barX" ? "y" : "x";
  const { encoding = {} } = chart;
  const field = encoding[axis] ?? "";
  const counts =
    saved[axis] === field && [encoding, saved].every((e) => canGroup(e, axis))
      ? density.dates?.counts
      : undefined;
  const choices = counts
    ? groupingChoices(axis, field, counts, density.limit)
    : [];
  if (axis === "x" && density.x !== "other") {
    const days = counts?.day ?? 0;
    // A metric per raw timestamp is mostly ones; per day it shows the trend.
    choices.push(
      days > 1 && days < density.count
        ? {
            label: "Show as daily line",
            restyle: {
              visualizationType: "line",
              grouping: { axis, field, aggregation: "yearMonthDay" },
            },
          }
        : showAs("line"),
    );
  }
  return choices;
}
