import { chartTypeDraws, fieldEncoding, parseEncoding } from "@dashframe/types";
import type {
  DateTransform,
  Insight,
  InsightPresentation,
  VisualizationEncoding,
  VisualizationType,
} from "@dashframe/types";

function channelDateTransform(
  encoding: VisualizationEncoding,
  channel: "x" | "y" | "color" | "size",
): DateTransform | undefined {
  if (channel !== "x" && channel !== "y") return undefined;
  const transform = encoding[`${channel}Transform`]?.transform;
  return transform?.kind === "temporal" && transform.aggregation === "none"
    ? undefined
    : transform;
}

/**
 * The color a report gives a chart that leaves color free: its first pivoted
 * field, so the chart shows the same breakdown as the pivoted table.
 */
export function pivotColor(
  encoding: VisualizationEncoding,
  insight: Pick<Insight, "reporting">,
  selected: readonly string[],
  chartType: VisualizationType,
): VisualizationEncoding["color"] {
  // A chart that computes its own fill has no color to give the pivot.
  if (encoding.color || !chartTypeDraws(chartType, "color")) return undefined;
  // A channel this chart type leaves out shows nothing, whatever it holds.
  const drawn = new Set(
    (["x", "y", "size"] as const)
      .filter((channel) => chartTypeDraws(chartType, channel))
      .map((channel) => parseEncoding(encoding[channel])?.id),
  );
  // Selected order, which is how the table nests its pivot columns.
  const pivots = new Set<string>(insight.reporting?.pivotFields);
  const pivot = selected.find((id) => pivots.has(id) && !drawn.has(id));
  return pivot ? fieldEncoding(pivot) : undefined;
}

/**
 * Whether the dates on an axis can be grouped by period. Only a metric can be
 * recalculated per period, and a field carries one date grouping per chart, so
 * it can't also be the color.
 */
export function canGroupDates(
  encoding: VisualizationEncoding,
  axis: "x" | "y",
): boolean {
  return (
    parseEncoding(encoding[axis === "x" ? "y" : "x"])?.type === "metric" &&
    encoding.color !== encoding[axis]
  );
}

/** Ask the host to recompute measures at the dimensions actually drawn by a chart. */
export function buildChartPresentation(
  insight: Insight | null | undefined,
  encoding: VisualizationEncoding | undefined,
  chartType: VisualizationType = "dot",
): InsightPresentation | undefined {
  if (!insight?.metrics?.length || !encoding) return undefined;
  const dimensions: string[] = [];
  const transforms: Record<string, DateTransform> = {};
  const seen = new Map<string, string>();
  for (const channel of ["x", "y", "color", "size"] as const) {
    if (channel === "size" && !chartTypeDraws(chartType, "size")) continue;
    const parsed = parseEncoding(encoding[channel]);
    if (parsed?.type !== "field") continue;
    const active = channelDateTransform(encoding, channel);
    const signature = JSON.stringify(active ?? null);
    if (seen.has(parsed.id) && seen.get(parsed.id) !== signature)
      throw new Error("Use one date grouping per field in a chart.");
    if (!seen.has(parsed.id)) dimensions.push(parsed.id);
    seen.set(parsed.id, signature);
    if (active) transforms[parsed.id] = active;
  }
  return {
    dimensions,
    ...(Object.keys(transforms).length ? { transforms } : {}),
  };
}
