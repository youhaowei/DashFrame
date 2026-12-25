/**
 * How a chart's axes, titles and size are set up. Attributes are plain
 * name/value pairs, so they carry no tie to the library that draws them.
 */
import { formatMeasureValue } from "@dashframe/engine";
import { chartTypeDraws } from "@dashframe/types";
import type {
  AxisType,
  ChannelTransform,
  ChartEncoding,
  VisualizationType,
} from "@dashframe/types";
import type { ChartConfig } from "../chart-renderers";

/** Named after the scale option it sets: "xTickFormat" is x.tickFormat. */
export type PlotAttribute = readonly [name: string, value: unknown];

const attribute = (name: string, value: unknown): PlotAttribute => [
  name,
  value,
];

export const COLOR_LEGEND_HEIGHT = 36;

export function hasColorLegend(
  type: VisualizationType,
  config: ChartConfig,
): boolean {
  return (
    !config.preview &&
    config.encoding.legend !== "hide" &&
    !!config.encoding.color &&
    chartTypeDraws(type, "color")
  );
}

function buildSizingOptions(
  config: ChartConfig,
  legend: boolean,
): PlotAttribute[] {
  const options: PlotAttribute[] = [];
  if (typeof config.width === "number")
    options.push(attribute("width", config.width));
  if (typeof config.height === "number")
    options.push(
      attribute(
        "height",
        Math.max(1, config.height - (legend ? COLOR_LEGEND_HEIGHT : 0)),
      ),
    );
  return options;
}

/** Text style shared by the plot and its legend. */
export function buildTextStyle(config: ChartConfig) {
  return {
    fontFamily: config.theme?.fontFamily ?? "inherit",
    fontSize: `${config.theme?.fontSize ?? 12}px`,
    color: config.theme?.textColor ?? "var(--neutral-fg-subtle)",
  };
}

/** Every attribute of a chart but its colors. */
export function buildPlotAttributes(
  type: VisualizationType,
  config: ChartConfig,
): PlotAttribute[] {
  return [
    attribute("style", {
      ...buildTextStyle(config),
      background: config.theme?.backgroundColor ?? "transparent",
    }),
    ...buildSizingOptions(config, hasColorLegend(type, config)),
    ...buildAxisOptions(!!config.preview, type, config),
  ];
}

/**
 * Build preview axis options (minimal for preview mode)
 */
function buildPreviewAxisOptions(
  chartType: VisualizationType,
): PlotAttribute[] {
  const previewOptions: PlotAttribute[] = [
    attribute("axis", null),
    attribute("margin", 4),
  ];

  if (chartType === "barY") {
    previewOptions.push(attribute("xScale", "band"));
  }
  if (chartType === "barX") {
    previewOptions.push(attribute("yScale", "band"));
  }

  return previewOptions;
}

/**
 * Build metric axis options (SI notation and grid)
 */
function buildMetricAxisOptions(
  chartType: VisualizationType,
  config: ChartConfig,
): PlotAttribute[] {
  const options: PlotAttribute[] = [];
  const extent = chartType === "barX" ? config.width : config.height;
  const pixelsPerTick = chartType === "barX" ? 100 : 70;
  const ticks =
    typeof extent === "number"
      ? Math.max(2, Math.min(4, Math.floor((extent - 72) / pixelsPerTick)))
      : 4;
  // Apply SI notation formatting to the metric axis
  // For horizontal bar charts, the metric (value) is on the X-axis
  // For vertical bar/line/area charts, the metric is on the Y-axis
  if (chartType === "barX") {
    options.push(attribute("xTickFormat", "~s"));
    options.push(
      attribute("xGrid", true),
      attribute("xTicks", ticks),
      attribute("xZero", true),
    );
  } else {
    options.push(attribute("yTickFormat", "~s"));
    options.push(attribute("yGrid", true), attribute("yTicks", ticks));
    if (chartType === "barY") options.push(attribute("yZero", true));
  }
  return options;
}

function buildMeasureFormatOptions(config: ChartConfig): PlotAttribute[] {
  const options: PlotAttribute[] = [];
  for (const channel of ["x", "y"] as const) {
    const column = config.encoding[channel];
    const format = column ? config.measureFormats?.[column] : undefined;
    if (!format) continue;
    const tickFormat = (value: unknown) => formatMeasureValue(value, format);
    options.push(
      channel === "x"
        ? attribute("xTickFormat", tickFormat)
        : attribute("yTickFormat", tickFormat),
    );
  }
  return options;
}

/**
 * Build categorical scale options for bar charts.
 */
function buildScaleOptions(chartType: VisualizationType): PlotAttribute[] {
  const options: PlotAttribute[] = [];
  // A report can apply its date grain in SQL, so the rendered encoding no
  // longer carries xTransform/yTransform. Bar category axes are discrete in
  // either case; declare the band scale instead of asking Plot to infer time
  // from date-valued result columns.
  if (chartType === "barY") {
    options.push(attribute("xScale", "band"));
  }
  if (chartType === "barX") {
    options.push(attribute("yScale", "band"));
  }
  return options;
}

/** Normalize for a title match: lowercase, single spaces. */
function normalizeTitle(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * True when `title` names `label` as a whole word or phrase ("Revenue by
 * product" names "product"; "Products sold" and "Q4 review" do not).
 */
export function titleNamesField(
  title: string | undefined,
  label: string | undefined,
): boolean {
  if (!title || !label) return false;
  const needle = normalizeTitle(label);
  if (!needle) return false;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`,
    "u",
  ).test(normalizeTitle(title));
}

/** A date axis reads as time from its ticks alone. */
function isTemporalAxis(
  type: AxisType | undefined,
  transform: ChannelTransform | undefined,
): boolean {
  return type === "temporal" || transform?.type === "date";
}

/**
 * Which axis titles a chart shows. Measure axes always keep theirs. A date
 * axis reads as time from its ticks, so it drops its title. A category axis
 * keeps its title unless the chart title already names the field ("Revenue
 * by product" makes "product" redundant; "Q4 review" does not).
 */
export function axisTitlePolicy(
  chartType: VisualizationType,
  encoding: ChartEncoding,
  title?: string,
): { x: boolean; y: boolean } {
  const xTime = isTemporalAxis(encoding.xType, encoding.xTransform);
  const yTime = isTemporalAxis(encoding.yType, encoding.yTransform);
  switch (chartType) {
    case "barX":
      return { x: true, y: !yTime && !titleNamesField(title, encoding.yLabel) };
    case "barY":
      return { x: !xTime && !titleNamesField(title, encoding.xLabel), y: true };
    case "line":
    case "areaY":
      return { x: !xTime, y: true };
    default:
      return { x: true, y: true };
  }
}

/**
 * Build label options from encoding
 */
function buildLabelOptions(
  chartType: VisualizationType,
  encoding: ChartEncoding,
  title: string | undefined,
): PlotAttribute[] {
  const options: PlotAttribute[] = [];
  const titles = axisTitlePolicy(chartType, encoding, title);
  // Apply human-readable axis labels when provided. These override the UUID
  // column names in the chart display. A suppressed title is set to null so
  // Mosaic does not infer one from the column name.
  if (!titles.x) options.push(attribute("xLabel", null));
  else if (encoding.xLabel) options.push(attribute("xLabel", encoding.xLabel));
  if (!titles.y) options.push(attribute("yLabel", null));
  else if (encoding.yLabel) options.push(attribute("yLabel", encoding.yLabel));

  // A band y axis would centre its title rotated in the left margin, on top
  // of the category ticks sized to fill it. Set it level above the axis.
  if (chartType === "barX" && titles.y)
    options.push(attribute("yLabelAnchor", "top"));

  if (encoding.colorLabel) {
    options.push(attribute("colorLabel", encoding.colorLabel));
  }
  return options;
}

/** Bottom margin for an x axis with tick labels and no title. */
export const BASE_MARGIN_BOTTOM = 28;
export const BASE_MARGIN_LEFT = 56;
/** Extra bottom margin for an x axis title line under the ticks. */
export const AXIS_TITLE_HEIGHT = 16;

/**
 * Build margin and axis options for the plot.
 * Applies SI notation formatting to the metric axis (Y for vertical, X for horizontal).
 * Uses human-readable axis labels from encoding when available.
 */
function buildAxisOptions(
  isPreview: boolean,
  chartType: VisualizationType,
  config: ChartConfig,
): PlotAttribute[] {
  const encoding = config.encoding;
  if (isPreview) {
    return buildPreviewAxisOptions(chartType);
  }

  const titles = axisTitlePolicy(chartType, encoding, config.title);
  const options: PlotAttribute[] = [
    attribute("marginRight", 16),
    attribute("marginTop", 24),
    // Time axes draw two-line ticks ("Jan" over "2025").
    attribute(
      "marginBottom",
      titles.x || chartType === "line" || chartType === "areaY"
        ? 40
        : BASE_MARGIN_BOTTOM,
    ),
    attribute("marginLeft", BASE_MARGIN_LEFT),
    attribute("xLabelArrow", false),
    attribute("yLabelArrow", false),
    attribute("xTickSize", 0),
    attribute("yTickSize", 0),
    ...buildMetricAxisOptions(chartType, config),
    ...buildMeasureFormatOptions(config),
    ...buildScaleOptions(chartType),
    ...buildLabelOptions(chartType, encoding, config.title),
  ];

  return options;
}
