/**
 * VgplotRenderer
 *
 * ChartRenderer implementation using Mosaic vgplot for standard chart types.
 * Supports bar, line, area, and scatter charts with DuckDB query pushdown.
 *
 * ## Supported Chart Types
 * - bar: Vertical bar charts (vgplot barY)
 * - line: Line charts (vgplot lineY)
 * - area: Area charts (vgplot areaY)
 * - scatter: Scatter/dot plots (vgplot dot)
 *
 * ## Data Flow
 * ```
 * ChartConfig.tableName ──► vgplot from() ──► Mosaic SQL ──► DuckDB ──► SVG
 * ```
 *
 * @example
 * ```typescript
 * import { registerRenderer } from "@dashframe/visualization";
 * import { createVgplotRenderer } from "@dashframe/visualization/renderers";
 *
 * const { api } = useVisualization();
 * if (api) {
 *   registerRenderer(createVgplotRenderer(api));
 * }
 * ```
 */

import type { RenderFunction } from "@observablehq/plot";
import "./chart-styles.css";
import { seriesRange } from "./series-range";
import { quoteIdentifier, formatMeasureValue } from "@dashframe/engine";
import {
  chartTypeDraws,
  isSeriesCategory,
  orderSeries,
} from "@dashframe/types";
import type {
  AxisType,
  ChannelTransform,
  ChartEncoding,
  MeasureFormat,
  VisualizationType,
} from "@dashframe/types";
import type {
  ChartCleanup,
  ChartConfig,
  ChartRenderer,
} from "../chart-renderers";
import {
  createTextMeasurer,
  layoutHorizontalCategoryAxis,
  layoutVerticalCategoryAxis,
  maxOf,
  truncateToWidth,
  type MeasureText,
} from "./category-axis-layout";

/**
 * vgplot API type from dynamic import.
 */
type VgplotAPI = ReturnType<typeof import("@uwdata/vgplot").createAPIContext>;

/**
 * Extended vgplot API with coordinator access (not in public types).
 * The coordinator provides direct DuckDB query access for data inspection.
 *
 * Note: The coordinator is at api.context.coordinator (not api.coordinator)
 * as set up by createAPIContext({ coordinator }).
 */
interface VgplotAPIExtended extends VgplotAPI {
  context?: {
    coordinator?: {
      query: (
        sql: string,
        options?: { type?: string; cache?: boolean },
      ) => Promise<unknown>;
    };
  };
  /**
   * vgplot's `colorDomain` is a directive factory — same shape as `colorRange`:
   * it returns a plot directive that must be passed into `api.plot(...directives)`
   * for the domain to take effect. It does not mutate anything by itself.
   */
  colorDomain?: (domain: unknown[]) => unknown;
}

// ============================================================================
// Color Conversion Utilities
// ============================================================================

/**
 * Convert any CSS color to hex format using Canvas API.
 * This works for lab, oklch, rgb, hsl, named colors, etc.
 *
 * @param color - CSS color string (e.g., "lab(57 64 89)", "oklch(0.6 0.2 41)", "steelblue")
 * @returns Hex color string (e.g., "#e97838") or fallback color
 */
function colorToHex(color: string): string {
  // Create a canvas to use browser's color parsing
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d");

  if (!ctx) return "#6b7280"; // Fallback to gray-500

  // Set the color and draw a pixel
  ctx.fillStyle = color;

  ctx.fillRect(0, 0, 1, 1);

  // Get the pixel data (RGBA)
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;

  // Convert to hex
  return `#${[r, g, b].map((x) => (x ?? 0).toString(16).padStart(2, "0")).join("")}`;
}

// ============================================================================
// Aggregation Expression Parsing
// ============================================================================

/**
 * Supported SQL function patterns.
 * - Aggregates: sum, avg, count, min, max, median, mode, first, last
 * - Date binning (legacy vgplot functions): dateMonth, dateDay, dateYear, dateMonthDay
 *
 * Note: New date transforms use DuckDB's date_trunc() which is passed through as-is.
 */
const SQL_FUNCTION_PATTERN =
  /^(sum|avg|count|min|max|median|mode|first|last|dateMonth|dateDay|dateYear|dateMonthDay)\((.+)\)$/i;

/**
 * Pattern for count_distinct(column) - handled specially via count(col).distinct()
 */
const COUNT_DISTINCT_PATTERN = /^count_distinct\((.+)\)$/i;

/**
 * Pattern for DuckDB date_trunc function.
 * Format: date_trunc('period', "column") or date_trunc('period', column)
 * These are passed through to DuckDB without vgplot transformation.
 */
const DATE_TRUNC_PATTERN = /^date_trunc\([^)]+\)$/i;

/**
 * Pattern for DuckDB categorical date functions.
 * Format: monthname("column"), dayname("column"), quarter("column")
 */
const CATEGORICAL_DATE_PATTERN = /^(monthname|dayname|quarter)\([^)]+\)$/i;

/** Whether an encoding value is a date transform DuckDB evaluates as written. */
export function isDateExpression(value: string): boolean {
  return DATE_TRUNC_PATTERN.test(value) || CATEGORICAL_DATE_PATTERN.test(value);
}

/**
 * AggregateNode type with distinct() method for count distinct support.
 */
interface AggregateNode {
  distinct: () => unknown;
}

/**
 * Parse an encoding value and convert SQL expressions to vgplot API calls.
 * Converts strings like "sum(contractpeak)" to api.sum("contractpeak")
 * and "dateMonth(created)" to api.dateMonth("created").
 *
 * Special handling:
 * - "count_distinct(column)" → api.count("column").distinct()
 * - "date_trunc('period', column)" → passed through as SQL (DuckDB expression)
 * - "monthname(column)", "dayname(column)", "quarter(column)" → passed through as SQL
 *
 * @param api - vgplot API instance
 * @param value - Encoding value (string or undefined)
 * @returns Converted value (API call for SQL functions, original string for columns)
 */
function parseEncodingValue(
  api: VgplotAPI,
  value: string | undefined,
): unknown {
  if (!value) return undefined;

  // Special case: count_distinct(column) → count(column).distinct()
  const countDistinctMatch = value.match(COUNT_DISTINCT_PATTERN);
  if (countDistinctMatch) {
    const [, columnName] = countDistinctMatch;
    // Mosaic uses count(col).distinct() for COUNT(DISTINCT col)
    const countResult = api.count(columnName) as AggregateNode;
    if (countResult && typeof countResult.distinct === "function") {
      return countResult.distinct();
    }
    // Fallback: return regular count if .distinct() not available
    return api.count(columnName);
  }

  // DuckDB date_trunc expressions are passed through as-is
  // These are SQL expressions that get executed by DuckDB before vgplot sees the data
  if (DATE_TRUNC_PATTERN.test(value)) {
    // For vgplot/Mosaic, we use api.sql() to pass raw SQL expressions
    // This tells Mosaic to use the expression directly in the query
    return api.sql`${value}`;
  }

  // DuckDB categorical date functions (monthname, dayname, quarter)
  // Also passed through as SQL expressions
  if (CATEGORICAL_DATE_PATTERN.test(value)) {
    return api.sql`${value}`;
  }

  // Check if this is a SQL function expression like "sum(column)" or "dateMonth(column)"
  const match = value.match(SQL_FUNCTION_PATTERN);
  if (match) {
    const [, funcName, columnName] = match;
    if (funcName && columnName) {
      // vgplot API uses camelCase (dateMonth, not datemonth)
      const apiFunc = funcName as keyof VgplotAPI;

      // Call the appropriate vgplot function
      if (typeof api[apiFunc] === "function") {
        return (api[apiFunc] as (col: string) => unknown)(columnName);
      }
    }
  }

  // Return as-is (plain column reference)
  return value;
}

// ============================================================================
// Mark Building
// ============================================================================

/**
 * Plot's bar width is the categorical scale bandwidth, not a mark `width`.
 * Its synchronous render transform lets us inset each band before Plot draws
 * it, using the current layout on every render (including resize).
 */
type BarRenderState = {
  insetLeft: number;
  insetRight: number;
  insetTop: number;
  insetBottom: number;
  rx1y1: number;
  rx1y2: number;
  rx2y1: number;
  rx2y2: number;
};

function roundBarEnd(
  mark: BarRenderState,
  isHorizontal: boolean,
  reverse: boolean,
) {
  mark.rx1y1 = reverse ? 3 : 0;
  mark.rx1y2 = isHorizontal === reverse ? 3 : 0;
  mark.rx2y1 = isHorizontal !== reverse ? 3 : 0;
  mark.rx2y2 = reverse ? 0 : 3;
}

function renderRoundedBars(
  mark: BarRenderState,
  isHorizontal: boolean,
  ...[
    index,
    scales,
    values,
    dimensions,
    context,
    next,
  ]: Parameters<RenderFunction>
) {
  if (!next) return null;
  const start = values[isHorizontal ? "x1" : "y1"];
  const end = values[isHorizontal ? "x2" : "y2"];
  if (!start || !end) return next(index, scales, values, dimensions, context);
  const towardsStart = index.filter((i) => end[i] < start[i]);
  const towardsEnd = index.filter((i) => end[i] >= start[i]);
  const group = context.document.createElementNS(
    "http://www.w3.org/2000/svg",
    "g",
  );
  for (const [indices, reverse] of [
    [towardsStart, true],
    [towardsEnd, false],
  ] as const) {
    if (!indices.length) continue;
    roundBarEnd(mark, isHorizontal, reverse);
    const node = next(indices, scales, values, dimensions, context);
    if (node) group.appendChild(node);
  }
  return group;
}

function normalizeCollapsedBarScale(
  isHorizontal: boolean,
  args: Parameters<RenderFunction>,
) {
  const [index, scales, values] = args;
  const valueAxis = isHorizontal ? "x" : "y";
  const valueScale = scales[valueAxis];
  if (
    !valueScale ||
    !("domain" in valueScale) ||
    typeof valueScale.domain !== "function"
  )
    return;
  const domain = (valueScale.domain as () => unknown[])();
  if (domain.length >= 2 && !Object.is(domain[0], domain.at(-1))) return;

  const rawValue = values.__dashframeBarValue;
  if (!rawValue) return;
  args[0] = index.filter(
    (i) => rawValue[i] != null && !Number.isNaN(rawValue[i]),
  );
  // A collapsed d3 scale makes Plot expand even genuine zero bars across the
  // full value axis. Give retained zero marks a non-collapsed copy so both
  // endpoints map to the baseline and their length stays 0.
  if (
    args[0].length &&
    "copy" in valueScale &&
    typeof valueScale.copy === "function"
  ) {
    const expandedValueScale = valueScale.copy();
    expandedValueScale.domain([0, 1]);
    args[1] = { ...scales, [valueAxis]: expandedValueScale };
  }
}

/** Thickest bar a sparse chart draws, in pixels. */
export const MAX_BAR_THICKNESS = 28;

function barRenderTransform(
  isHorizontal: boolean,
  isStacked: boolean,
): RenderFunction {
  return function (this: BarRenderState, ...args) {
    const [, scales, values, dimensions, context, next] = args;
    if (!next) return null;
    // Plot expands zero-length bars to the whole plot when the value scale
    // collapses. Remove NULL marks and keep genuine zero marks at the baseline
    // instead of fabricating full-height bars for either case.
    const categoryAxis = isHorizontal ? "y" : "x";
    const scale = scales[categoryAxis];
    normalizeCollapsedBarScale(isHorizontal, args);
    if (
      !scale ||
      !("bandwidth" in scale) ||
      typeof scale.bandwidth !== "function"
    ) {
      return next(args[0], args[1], values, dimensions, context);
    }
    const bandwidth = Number(scale.bandwidth());
    // Preserve a gap in dense charts and keep sparse charts to slim bars.
    const inset =
      (bandwidth - Math.min(MAX_BAR_THICKNESS, bandwidth * 0.72)) / 2;
    const previous = {
      insetLeft: this.insetLeft,
      insetRight: this.insetRight,
      insetTop: this.insetTop,
      insetBottom: this.insetBottom,
      rx1y1: this.rx1y1,
      rx1y2: this.rx1y2,
      rx2y1: this.rx2y1,
      rx2y2: this.rx2y2,
    };
    if (isHorizontal) this.insetTop = this.insetBottom = inset;
    else this.insetLeft = this.insetRight = inset;
    try {
      // Stack joints remain square and contiguous. For a single series, round
      // only the value end; screen direction reverses for negative values.
      return isStacked
        ? next(args[0], args[1], values, dimensions, context)
        : renderRoundedBars(this, isHorizontal, ...args);
    } finally {
      Object.assign(this, previous);
    }
  };
}

function barCategorySort(chartType: "barY" | "barX", encoding: ChartEncoding) {
  // Non-temporal insight results are materialized in their requested sort
  // order. Preserve the category channel's first-seen order instead of
  // letting Plot infer an alphabetical ordinal domain. Transformed temporal
  // categories retain Plot's chronological domain inference.
  const categoryTransform =
    chartType === "barX" ? encoding.yTransform : encoding.xTransform;
  const isTemporal = categoryTransform?.transform.kind === "temporal";
  if (chartType === "barX") return isTemporal ? {} : { sort: { y: null } };
  return isTemporal ? {} : { sort: { x: null } };
}

/**
 * Build encoding options for vgplot marks.
 * Parses aggregation expressions and converts them to vgplot API calls.
 */
function buildEncodingOptions(
  api: VgplotAPI,
  encoding: ChartEncoding,
  chartType?: VisualizationType,
  theme?: ChartConfig["theme"],
) {
  const options: Record<string, unknown> = {};

  if (encoding.x) options.x = parseEncodingValue(api, encoding.x);
  if (encoding.y) options.y = parseEncodingValue(api, encoding.y);

  // Color encoding - line charts use stroke, others use fill
  const isLineChart = chartType === "line";
  const colorProperty = isLineChart ? "stroke" : "fill";

  if (encoding.color) {
    const color = parseEncodingValue(api, encoding.color);
    options[colorProperty] = color;
    // Observable Plot groups connected marks by z, not by stroke. Without an
    // explicit series channel, differently colored rows at the same x value
    // are still joined into one path, producing vertical jumps between series.
    if (isLineChart && !isExpressionBoundColor(encoding.color)) {
      options.z = color;
    }
  } else {
    options[colorProperty] = theme?.accentColor
      ? colorToHex(theme.accentColor)
      : "var(--dashframe-chart-accent)";
  }

  // Line chart styling
  if (isLineChart) {
    options.strokeWidth = 2; // Reasonable line thickness
  }

  if (encoding.size) options.r = parseEncodingValue(api, encoding.size);

  // Bar chart styling (both vertical and horizontal)
  if (chartType === "barY" || chartType === "barX") {
    const isHorizontal = chartType === "barX";
    Object.assign(options, barCategorySort(chartType, encoding));
    options.channels = {
      __dashframeBarValue: parseEncodingValue(
        api,
        isHorizontal ? encoding.x : encoding.y,
      ),
    };
    options.render = barRenderTransform(isHorizontal, !!encoding.color);
  }

  return options;
}

const SERIES_COUNT = 8;

/**
 * Get the categorical series colors and convert them to hex.
 *
 * `chart-styles.css` defines one ordered palette (`--dashframe-series-*`) whose
 * hues keep the same order in light and dark themes, so a series keeps its
 * color when the theme changes. The shared `--chart-*` tokens are the fallback
 * when that stylesheet is absent.
 */
function getChartColors(container: HTMLElement): string[] {
  const swatch = document.createElement("span");
  swatch.className = "dashframe-chart";
  swatch.hidden = true;
  container.appendChild(swatch);
  try {
    const computed = getComputedStyle(swatch);
    const series = Array.from({ length: SERIES_COUNT }, (_, i) =>
      computed.getPropertyValue(`--dashframe-series-${i + 1}`).trim(),
    ).filter(Boolean);
    if (series.length > 0) return series.map(colorToHex);
    const root = getComputedStyle(document.documentElement);
    return [1, 2, 3, 4, 5]
      .map((i) => root.getPropertyValue(`--chart-${i}`).trim())
      .filter(Boolean)
      .map(colorToHex);
  } finally {
    swatch.remove();
  }
}

/**
 * Build sizing options for the plot.
 */
const COLOR_LEGEND_HEIGHT = 36;

function hasColorLegend(type: VisualizationType, config: ChartConfig): boolean {
  return (
    !config.preview && !!config.encoding.color && chartTypeDraws(type, "color")
  );
}

function buildSizingOptions(
  api: VgplotAPI,
  config: ChartConfig,
  legend: boolean,
): unknown[] {
  const options: unknown[] = [];

  if (config.width === "container") {
    options.push(api.width("container"));
  } else if (typeof config.width === "number") {
    options.push(api.width(config.width));
  }

  if (config.height === "container") {
    options.push(api.height("container"));
  } else if (typeof config.height === "number") {
    options.push(
      api.height(
        Math.max(1, config.height - (legend ? COLOR_LEGEND_HEIGHT : 0)),
      ),
    );
  }

  return options;
}

/**
 * Build preview axis options (minimal for preview mode)
 */
function buildPreviewAxisOptions(
  api: VgplotAPI,
  chartType: VisualizationType,
): unknown[] {
  const previewOptions: unknown[] = [api.axis(null), api.margin(4)];

  if (chartType === "barY") {
    previewOptions.push(api.xScale("band"));
  }
  if (chartType === "barX") {
    previewOptions.push(api.yScale("band"));
  }

  return previewOptions;
}

/**
 * Build metric axis options (SI notation and grid)
 */
function buildMetricAxisOptions(
  api: VgplotAPI,
  chartType: VisualizationType,
  config: ChartConfig,
): unknown[] {
  const options: unknown[] = [];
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
    options.push(api.xTickFormat("~s"));
    options.push(api.xGrid(true), api.xTicks(ticks), api.xZero(true));
  } else {
    options.push(api.yTickFormat("~s"));
    options.push(api.yGrid(true), api.yTicks(ticks));
    if (chartType === "barY") options.push(api.yZero(true));
  }
  return options;
}

function buildMeasureFormatOptions(
  api: VgplotAPI,
  config: ChartConfig,
): unknown[] {
  const options: unknown[] = [];
  for (const channel of ["x", "y"] as const) {
    const column = config.encoding[channel];
    const format = column ? config.measureFormats?.[column] : undefined;
    if (!format) continue;
    const tickFormat = (value: unknown) => formatMeasureValue(value, format);
    options.push(
      channel === "x"
        ? api.xTickFormat(tickFormat)
        : api.yTickFormat(tickFormat),
    );
  }
  return options;
}

/**
 * Build categorical scale options for bar charts.
 */
function buildScaleOptions(
  api: VgplotAPI,
  chartType: VisualizationType,
): unknown[] {
  const options: unknown[] = [];
  // A report can apply its date grain in SQL, so the rendered encoding no
  // longer carries xTransform/yTransform. Bar category axes are discrete in
  // either case; declare the band scale instead of asking Plot to infer time
  // from date-valued result columns.
  if (chartType === "barY") {
    options.push(api.xScale("band"));
  }
  if (chartType === "barX") {
    options.push(api.yScale("band"));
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
  api: VgplotAPI,
  chartType: VisualizationType,
  encoding: ChartEncoding,
  title: string | undefined,
): unknown[] {
  const options: unknown[] = [];
  const titles = axisTitlePolicy(chartType, encoding, title);
  // Apply human-readable axis labels when provided. These override the UUID
  // column names in the chart display. A suppressed title is set to null so
  // Mosaic does not infer one from the column name.
  if (!titles.x) options.push(api.xLabel(null));
  else if (encoding.xLabel) options.push(api.xLabel(encoding.xLabel));
  if (!titles.y) options.push(api.yLabel(null));
  else if (encoding.yLabel) options.push(api.yLabel(encoding.yLabel));

  // A band y axis would centre its title rotated in the left margin, on top
  // of the category ticks sized to fill it. Set it level above the axis.
  if (chartType === "barX" && titles.y) options.push(api.yLabelAnchor("top"));

  if (encoding.colorLabel) {
    options.push(api.colorLabel(encoding.colorLabel));
  }
  return options;
}

/** Bottom margin for an x axis with tick labels and no title. */
const BASE_MARGIN_BOTTOM = 28;
const BASE_MARGIN_LEFT = 56;
/** Extra bottom margin for an x axis title line under the ticks. */
const AXIS_TITLE_HEIGHT = 16;

/**
 * Build margin and axis options for the plot.
 * Applies SI notation formatting to the metric axis (Y for vertical, X for horizontal).
 * Uses human-readable axis labels from encoding when available.
 */
function buildAxisOptions(
  api: VgplotAPI,
  isPreview: boolean,
  chartType: VisualizationType,
  config: ChartConfig,
): unknown[] {
  const encoding = config.encoding;
  if (isPreview) {
    return buildPreviewAxisOptions(api, chartType);
  }

  const titles = axisTitlePolicy(chartType, encoding, config.title);
  const options: unknown[] = [
    api.marginRight(16),
    api.marginTop(24),
    // Time axes draw two-line ticks ("Jan" over "2025").
    api.marginBottom(
      titles.x || chartType === "line" || chartType === "areaY"
        ? 40
        : BASE_MARGIN_BOTTOM,
    ),
    api.marginLeft(BASE_MARGIN_LEFT),
    api.xLabelArrow(false),
    api.yLabelArrow(false),
    api.xTickSize(0),
    api.yTickSize(0),
    ...buildMetricAxisOptions(api, chartType, config),
    ...buildMeasureFormatOptions(api, config),
    ...buildScaleOptions(api, chartType),
    ...buildLabelOptions(api, chartType, encoding, config.title),
  ];

  return options;
}

// ============================================================================
// Data-aware axis layout
// ============================================================================

/** The parts of a Mosaic `Plot` instance the axis layout reads and sets. */
interface MosaicPlotInstance {
  element: HTMLElement;
  marks: Array<{
    type: string;
    data?: { columns?: Record<string, ArrayLike<unknown>> } | null;
    channelField(
      channel: string,
      options?: { exact?: boolean },
    ): { as?: string } | null;
  }>;
  getAttribute(name: string): unknown;
  setAttribute(
    name: string,
    value: unknown,
    options?: { silent?: boolean },
  ): boolean;
  render(): Promise<void>;
}

function markColumn(
  instance: MosaicPlotInstance,
  type: VisualizationType,
  channel: "x" | "y",
): unknown[] | undefined {
  // Line charts are drawn by vgplot's lineY mark; other names match.
  const markType = type === "line" ? "lineY" : type;
  const mark = instance.marks.find((candidate) => candidate.type === markType);
  const name = mark?.channelField(channel, { exact: true })?.as;
  const column = name ? mark?.data?.columns?.[name] : undefined;
  return column ? Array.from(column) : undefined;
}

function formatCategory(value: string | number): string {
  return typeof value === "number" ? value.toLocaleString("en-US") : value;
}

const compactNumber = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});

/**
 * Widest measure-axis tick label, estimated from the data extent. Stacked
 * bars sum each category so the estimate covers the tallest stack.
 */
export function widestMeasureTick(
  values: unknown[],
  measure: MeasureText,
  format: MeasureFormat | undefined,
  categories?: unknown[],
): number {
  let numbers = values.map(Number).filter(Number.isFinite);
  if (categories && categories.length === values.length) {
    const totals = new Map<unknown, number>();
    values.forEach((value, i) => {
      const n = Number(value);
      if (!Number.isFinite(n)) return;
      const key = categories[i];
      totals.set(key, (totals.get(key) ?? 0) + n);
    });
    numbers = numbers.concat([...totals.values()]);
  }
  if (numbers.length === 0) return 0;
  // A loop, not Math.min(...numbers): large results overflow the call stack.
  let min = 0;
  let max = 0;
  for (const value of numbers) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return maxOf(
    [min, max].map((value) =>
      measure(
        format
          ? formatMeasureValue(value, format)
          : compactNumber.format(value),
      ),
    ),
  );
}

type SetAttribute = (name: string, value: unknown) => void;

function measureMarginCap(width: number) {
  return Math.max(40, Math.round(width * 0.3));
}

/** Size the left margin to the widest measure tick (all but barX). */
function estimateMeasureAxisMargin(
  instance: MosaicPlotInstance,
  type: VisualizationType,
  config: ChartConfig,
  measure: MeasureText,
): number {
  const width = Number(instance.getAttribute("width")) || 640;
  const yValues = type === "barX" ? undefined : markColumn(instance, type, "y");
  if (!yValues) return BASE_MARGIN_LEFT;
  const column = config.encoding.y;
  const stacked = type === "barY" && !!config.encoding.color;
  const widest = widestMeasureTick(
    yValues,
    measure,
    column ? config.measureFormats?.[column] : undefined,
    stacked ? markColumn(instance, type, "x") : undefined,
  );
  if (widest === 0) return BASE_MARGIN_LEFT;
  return Math.min(
    measureMarginCap(width),
    Math.max(32, Math.ceil(widest) + 12),
  );
}

/** Distinct category labels, or undefined for values Plot should format. */
function categoryValues(
  instance: MosaicPlotInstance,
  type: "barX" | "barY",
): Array<string | number> | undefined {
  const column = markColumn(instance, type, type === "barX" ? "y" : "x");
  if (!column) return undefined;
  const values = [...new Set(column.filter((value) => value != null))];
  // Dates and other values keep Plot's own tick formatting.
  const plain = values.every(
    (value) => typeof value === "string" || typeof value === "number",
  );
  return plain ? (values as Array<string | number>) : undefined;
}

/** One rendered category tick: the text drawn and the label it stands for. */
interface CategoryTick {
  short: string;
  full: string;
}

/**
 * Fit a bar chart's category axis: margin, rotation and a truncating tick
 * format. Returns the ticks in the order Plot formats them; Plot draws one
 * text per non-empty tick in that order, so each drawn label is matched to
 * its own category by position, never by its (possibly shared) short text.
 */
function applyCategoryAxisLayout(
  instance: MosaicPlotInstance,
  type: "barX" | "barY",
  config: ChartConfig,
  marginLeft: number,
  measure: MeasureText,
  fontSize: number,
  set: SetAttribute,
): CategoryTick[] | undefined {
  const values = categoryValues(instance, type);
  if (!values) return undefined;
  const labels = values.map(formatCategory);
  const width = Number(instance.getAttribute("width")) || 640;

  let budget: number;
  if (type === "barX") {
    const height = Number(instance.getAttribute("height")) || 400;
    const marginTop = Number(instance.getAttribute("marginTop")) || 0;
    const marginBottom =
      Number(instance.getAttribute("marginBottom")) || BASE_MARGIN_BOTTOM;
    const layout = layoutHorizontalCategoryAxis(labels, width, measure, {
      values,
      innerHeight: Math.max(0, height - marginTop - marginBottom),
      fontSize,
    });
    set("marginLeft", layout.margin);
    set("yTicks", layout.ticks);
    budget = layout.labelBudget;
  } else {
    const marginRight = Number(instance.getAttribute("marginRight")) || 0;
    const title = axisTitlePolicy(type, config.encoding, config.title).x;
    const layout = layoutVerticalCategoryAxis(values, labels, {
      innerWidth: width - marginLeft - marginRight,
      height: Number(instance.getAttribute("height")) || 400,
      marginTop: Number(instance.getAttribute("marginTop")) || 0,
      fontSize,
      baseMargin: BASE_MARGIN_BOTTOM,
      titleHeight: title ? AXIS_TITLE_HEIGHT : 0,
      measure,
    });
    set("marginBottom", layout.margin);
    set("marginLeft", Math.max(marginLeft, layout.marginLeft ?? 0));
    set("xTickRotate", layout.rotate || undefined);
    set("xTicks", layout.ticks);
    // A title that does not fit under the ticks gives way to the marks; a
    // later render with room (new rows) shows it again.
    if (title) set("xLabel", layout.title ? config.encoding.xLabel : null);
    budget = layout.labelBudget;
  }

  const ticks: CategoryTick[] = [];
  set(
    `${type === "barX" ? "y" : "x"}TickFormat`,
    (value: unknown, index: number) => {
      if (typeof value !== "string" && typeof value !== "number") {
        const text = String(value ?? "");
        ticks[index] = { short: text, full: text };
        return text;
      }
      const label = formatCategory(value);
      const short = truncateToWidth(label, budget, measure);
      ticks[index] = { short, full: label };
      return short;
    },
  );
  return ticks;
}

/** True when every non-null value in the column is a Date. */
function isDateColumn(values: unknown[] | undefined): boolean {
  if (!values) return false;
  let seen = false;
  for (const value of values) {
    if (value == null) continue;
    if (!(value instanceof Date)) return false;
    seen = true;
  }
  return seen;
}

/** Narrowest space a month tick label ("Jan" over "2024") reads well in. */
const MONTH_TICK_WIDTH = 48;

/**
 * Ticks for a date axis that holds one point per month: the months themselves,
 * when each label has room. Plot picks ticks by width alone, so a short monthly
 * series would otherwise read as weeks it has no data for.
 */
export function monthTicks(
  values: unknown[] | undefined,
  width: number,
): Date[] | undefined {
  const months = new Set<number>();
  for (const value of values ?? []) {
    if (value == null) continue;
    if (!(value instanceof Date)) return undefined;
    if (value.getUTCDate() !== 1 || value.getTime() % 86_400_000 !== 0) {
      return undefined;
    }
    months.add(value.getTime());
  }
  if (months.size < 2) return undefined;
  const times = [...months].sort((a, b) => a - b);
  const pixelsPerMs = width / (times[times.length - 1]! - times[0]!);
  const hasRoom = times.every(
    (time, index) =>
      index === 0 ||
      (time - times[index - 1]!) * pixelsPerMs >= MONTH_TICK_WIDTH,
  );
  return hasRoom ? times.map((time) => new Date(time)) : undefined;
}

/** Narrowest space a date label reads well in along a vertical axis. */
const DATE_TICK_HEIGHT = 18;

/**
 * Ticks for bars along a date axis: evenly spaced bars, when there are more
 * than have room for a label. Each bar is its own band, so Plot would label
 * every one of them.
 */
export function barDateTicks(
  values: unknown[] | undefined,
  length: number,
  labelSize: number,
): Date[] | undefined {
  if (!values || !isDateColumn(values)) return undefined;
  const times = new Set(
    values.flatMap((value) => (value instanceof Date ? [value.getTime()] : [])),
  );
  const step = Math.ceil((times.size * labelSize) / Math.max(length, 1));
  if (step <= 1) return undefined;
  return [...times]
    .sort((a, b) => a - b)
    .filter((_, index) => index % step === 0)
    .map((time) => new Date(time));
}

/**
 * Set margins, tick rotation and a truncating tick format from the rows the
 * mark received. Returns the category ticks so the rendered labels that were
 * truncated can carry their full text as a tooltip.
 */
function applyDataAwareLayout(
  instance: MosaicPlotInstance,
  type: VisualizationType,
  config: ChartConfig,
  measure: MeasureText,
  fontSize: number,
  marginLeft = estimateMeasureAxisMargin(instance, type, config, measure),
): CategoryTick[] | undefined {
  const set: SetAttribute = (name, value) =>
    instance.setAttribute(name, value, { silent: true });
  set("marginLeft", marginLeft);
  // A line over date values reads as time even without a declared xType.
  if (type === "line" || type === "areaY") {
    const dates = markColumn(instance, type, "x");
    if (isDateColumn(dates)) set("xLabel", null);
    const width = Number(instance.getAttribute("width")) || 640;
    set("xTicks", monthTicks(dates, width - marginLeft));
  }
  if (type !== "barX" && type !== "barY") return undefined;
  const dates = markColumn(instance, type, type === "barX" ? "y" : "x");
  if (isDateColumn(dates)) {
    if (type === "barX") {
      const height = Number(instance.getAttribute("height")) || 400;
      set("yTicks", barDateTicks(dates, height, DATE_TICK_HEIGHT));
    } else {
      const width = Number(instance.getAttribute("width")) || 640;
      set("xTicks", barDateTicks(dates, width - marginLeft, MONTH_TICK_WIDTH));
      // Plot puts the month or year on a second line under the first label.
      set("marginBottom", BASE_MARGIN_BOTTOM + DATE_TICK_HEIGHT);
    }
    return undefined;
  }
  return applyCategoryAxisLayout(
    instance,
    type,
    config,
    marginLeft,
    measure,
    fontSize,
    set,
  );
}

/** Give each truncated tick label its own category's full text as a tooltip. */
export function titleTruncatedTicks(
  root: Element,
  axis: "x" | "y",
  ticks: readonly CategoryTick[],
) {
  // Plot may emit an empty <text> node for a blank category or omit it; match
  // against the full formatted list first, then fall back to non-empty ticks.
  const allTicks = ticks.filter((tick): tick is CategoryTick => Boolean(tick));
  const nonEmptyTicks = allTicks.filter((tick) => tick.short !== "");
  const texts = root.querySelectorAll(
    `[aria-label="${axis}-axis tick label"] text`,
  );
  let matched: readonly CategoryTick[] | null = null;
  if (texts.length === allTicks.length) {
    matched = allTicks;
  } else if (texts.length === nonEmptyTicks.length) {
    matched = nonEmptyTicks;
  }
  if (!matched) return;
  texts.forEach((text, index) => {
    const tick = matched[index]!;
    text.querySelector("title")?.remove();
    if (tick.short === tick.full || text.textContent !== tick.short) return;
    const title = document.createElementNS(
      "http://www.w3.org/2000/svg",
      "title",
    );
    title.textContent = tick.full;
    text.appendChild(title);
  });
}

function fitLegend(
  plot: HTMLElement,
  config: ChartConfig,
  instance: MosaicPlotInstance,
): boolean {
  // Both swatches and labeled color ramps can exceed the initial reservation.
  const legend = plot.querySelector<HTMLElement>(":scope > .legend");
  if (legend && typeof config.height === "number" && legend.clientHeight) {
    legend.style.removeProperty("max-height");
    legend.removeAttribute("data-overflow");
    const natural = Math.max(COLOR_LEGEND_HEIGHT, legend.scrollHeight);
    const minimum = Math.min(160, Math.floor(config.height * 0.65));
    const reserved = Math.min(
      natural,
      Math.max(COLOR_LEGEND_HEIGHT, config.height - minimum),
    );
    // Base this on intrinsic content, not overflow after grid expansion,
    // so a resize cannot alternate between growing and shrinking.
    const swatches = legend.querySelector(":scope > div > span");
    config.onMinimumHeight?.(
      swatches && natural > COLOR_LEGEND_HEIGHT ? natural + 160 : 0,
    );
    legend.style.maxHeight = reserved + "px";
    legend.toggleAttribute("data-overflow", natural > reserved);
    if (natural > reserved) {
      legend.tabIndex = 0;
      legend.setAttribute("role", "region");
      legend.setAttribute("aria-label", "Legend");
    } else {
      legend.removeAttribute("tabindex");
      legend.removeAttribute("role");
      legend.removeAttribute("aria-label");
    }
    const height = Math.max(1, config.height - reserved);
    return instance.setAttribute("height", height, { silent: true });
  } else if (!legend) config.onMinimumHeight?.(0);
  return false;
}

/**
 * Wrap the Mosaic plot's render so every render (initial data and later
 * updates) lays out its axes from the rows it is about to draw.
 */
function installDataAwareLayout(
  plot: HTMLElement,
  type: VisualizationType,
  config: ChartConfig,
  container: HTMLElement,
) {
  const instance = (plot as HTMLElement & { value?: MosaicPlotInstance }).value;
  if (!instance || typeof instance.render !== "function") return;
  const fontSize = config.theme?.fontSize ?? 12;
  const family =
    config.theme?.fontFamily ??
    (getComputedStyle(container).fontFamily || "sans-serif");
  const measure = createTextMeasurer(`${fontSize}px ${family}`, fontSize);
  const render = instance.render.bind(instance);
  const renderWithLayout = async (marginLeft?: number) => {
    const ticks = applyDataAwareLayout(
      instance,
      type,
      config,
      measure,
      fontSize,
      marginLeft,
    );
    await render();
    return ticks;
  };
  instance.render = async () => {
    let ticks = await renderWithLayout();
    if (fitLegend(plot, config, instance)) ticks = await renderWithLayout();

    // Plot chooses tick precision and grouping after the domain is known.
    // Correct the estimate against the actual glyphs, including negative signs.
    const svg = plot.querySelector(":scope > svg");
    const left = svg?.getBoundingClientRect().left ?? 0;
    let extra = 0;
    if (type !== "barX" && svg?.clientWidth) {
      for (const tick of plot.querySelectorAll(
        '[aria-label="y-axis tick label"] text',
      )) {
        extra = Math.max(extra, left + 4 - tick.getBoundingClientRect().left);
      }
    }
    if (extra > 0 && svg) {
      const margin = Number(instance.getAttribute("marginLeft"));
      const corrected = Math.min(
        measureMarginCap(svg.clientWidth),
        margin + Math.ceil(extra),
      );
      if (corrected > margin) ticks = await renderWithLayout(corrected);
    }

    for (const item of plot.querySelectorAll<HTMLElement>(".legend span")) {
      item.title = item.textContent ?? "";
    }
    if (ticks) {
      titleTruncatedTicks(instance.element, type === "barX" ? "y" : "x", ticks);
    }
  };
}

/**
 * True when the color channel is bound to a SQL aggregation/expression
 * (e.g. `sum(amount)`) rather than a plain column name. Domain queries quote
 * the value as one identifier, which DuckDB rejects for expressions.
 */
export function isExpressionBoundColor(color: string): boolean {
  return (
    COUNT_DISTINCT_PATTERN.test(color) ||
    DATE_TRUNC_PATTERN.test(color) ||
    CATEGORICAL_DATE_PATTERN.test(color) ||
    SQL_FUNCTION_PATTERN.test(color)
  );
}

function orderedCategories(domain: unknown[] | undefined, order: string[]) {
  const present = domain?.filter((value) => value != null);
  if (!present?.length || !present.every(isSeriesCategory)) return;
  const ordered = orderSeries(present, order, String);
  return domain?.some((value) => value == null) ? [...ordered, null] : ordered;
}

/**
 * Read the ascending color domain for the legend and optional stack order.
 *
 * Metric/expression-bound color channels skip the query (returns undefined;
 * colors stay unordered). Query failures are logged and return undefined so
 * the chart still renders without a domain.
 *
 * Identifier quoting: both the color column and tableName are passed through
 * `quoteIdentifier` as single identifiers. That matches plain table names, but
 * diverges from `api.from(tableName)` for schema-qualified names (e.g.
 * `schema.table`): the domain query treats the whole string as one identifier
 * (`"schema.table"`), while Mosaic's `from()` splits schema and table
 * structurally. Pin the single-identifier behavior until a coordinated
 * redesign; do not "fix" one side without the other.
 */
export async function queryColorDomain(
  api: VgplotAPIExtended,
  colorColumn: string,
  tableName: string,
  detailRowsOnly = false,
): Promise<unknown[] | undefined> {
  // Aggregation/expression-bound color: skip domain query entirely.
  if (isExpressionBoundColor(colorColumn)) {
    return undefined;
  }

  const coordinator = api.context?.coordinator;
  if (!coordinator?.query || !api.colorDomain) return undefined;

  try {
    // Single-identifier quoting for tableName (see function doc): schema-qualified
    // names are quoted as one identifier, not split into schema.table.
    const result = await coordinator.query(
      `SELECT DISTINCT ${quoteIdentifier(colorColumn)} as val FROM ${quoteIdentifier(tableName)}${detailRowsOnly ? ' WHERE "__report_grouping" = 0' : ""} ORDER BY ${quoteIdentifier(colorColumn)}`,
      { type: "json" },
    );

    if (!Array.isArray(result)) return undefined;

    // Keep the value's own type: the plot's color channel carries raw column
    // values, so a string domain would not match a numeric color column and the
    // palette mapping would silently fall through. BigInt (DuckDB's integer
    // JSON representation) is narrowed to number for the same reason.
    //
    // Past Number.MAX_SAFE_INTEGER that narrowing is lossy, and distinct
    // categories can collapse onto one another — an explicit domain that is
    // silently wrong. Bail out instead and let vgplot pick its own palette: a
    // missing ordering is recoverable, a wrong colour-to-value mapping is not.
    const domain: unknown[] = [];
    for (const row of result) {
      const value = (row as { val: unknown }).val;
      if (typeof value !== "bigint") {
        domain.push(value);
        continue;
      }
      const narrowed = Number(value);
      if (!Number.isSafeInteger(narrowed)) return undefined;
      domain.push(narrowed);
    }

    if (domain.length === 0) return undefined;

    return domain;
  } catch (e: unknown) {
    console.warn("[VgplotRenderer] Could not set color domain:", e);
    return undefined;
  }
}

// ============================================================================
// Encoding Validation
// ============================================================================

/**
 * Validation result for chart encoding.
 */
interface EncodingValidation {
  valid: boolean;
  missingChannels: string[];
}

/**
 * Validate that required encoding channels are present for a chart type.
 * All vgplot marks require at least x and y channels.
 *
 * @param encoding - The chart encoding to validate
 * @param _chartType - The visualization type (unused, all types require x/y)
 * @returns Validation result with missing channel names
 */
function validateEncoding(
  encoding: ChartEncoding,
  _chartType: VisualizationType,
): EncodingValidation {
  const missingChannels: string[] = [];

  // All supported chart types require both x and y
  if (!encoding.x) {
    missingChannels.push("x");
  }
  if (!encoding.y) {
    missingChannels.push("y");
  }

  return {
    valid: missingChannels.length === 0,
    missingChannels,
  };
}

/**
 * Render an "incomplete encoding" message in the container using safe DOM methods.
 */
function renderIncompleteEncoding(
  container: HTMLElement,
  missingChannels: string[],
): void {
  // Clear container safely
  while (container.firstChild) {
    container.removeChild(container.firstChild);
  }

  const channelList = missingChannels.map((c) => c.toUpperCase()).join(" and ");

  // Create wrapper div
  const wrapper = document.createElement("div");
  wrapper.style.cssText = `
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    height: 100%;
    padding: 24px;
    text-align: center;
    color: var(--neutral-fg-subtle);
  `;

  // Create SVG icon
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.style.cssText =
    "width: 48px; height: 48px; margin-bottom: 12px; opacity: 0.5;";

  const path1 = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path1.setAttribute("d", "M3 3v18h18");
  path1.setAttribute("stroke-linecap", "round");
  path1.setAttribute("stroke-linejoin", "round");

  const path2 = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path2.setAttribute("d", "M18.7 8l-5.1 5.2-2.8-2.7L7 14.3");
  path2.setAttribute("stroke-linecap", "round");
  path2.setAttribute("stroke-linejoin", "round");

  svg.appendChild(path1);
  svg.appendChild(path2);

  // Create title text
  const title = document.createElement("p");
  title.style.cssText = "font-size: 14px; font-weight: 500; margin: 0 0 4px 0;";
  title.textContent = `Select ${channelList} axis`;

  // Create description text
  const desc = document.createElement("p");
  desc.style.cssText = "font-size: 12px; opacity: 0.7; margin: 0;";
  desc.textContent = "Configure the encoding to render this chart";

  wrapper.appendChild(svg);
  wrapper.appendChild(title);
  wrapper.appendChild(desc);
  container.appendChild(wrapper);
}

// ============================================================================
// Mark Building
// ============================================================================

/**
 * Build a vgplot mark for the given chart type.
 *
 * Note on temporal bar charts:
 * Our data is pre-aggregated via SQL (date_trunc), so X values are already
 * discrete dates (e.g., Jan 1 2020, Jan 1 2021). We use regular barY which
 * treats these as categorical values with band scale. This is simpler and
 * avoids the complexity of rectY+interval which expects raw unaggregated dates.
 */
function reportMarkSource(
  api: VgplotAPI,
  tableName: string,
  detailRowsOnly: boolean,
) {
  if (!detailRowsOnly) return api.from(tableName);
  const selection = api.Selection.intersect();
  selection.update({
    source: {},
    value: 0,
    predicate: api.eq(api.column("__report_grouping"), api.literal(0)),
  });
  return api.from(tableName, { filterBy: selection });
}

/** Density charts fill by a count, so their color runs along one hue. */
const DENSITY_TYPES: ReadonlySet<VisualizationType> = new Set([
  "hexbin",
  "heatmap",
  "raster",
]);

/**
 * From a tint of the page to the full series color, so more points always
 * stand out more, in light and dark. Raster pixels need resolved colors, and
 * more than two of them: vgplot paints a two-color range solid black.
 */
function densityRange(container: HTMLElement, accent: string): string[] {
  const surface =
    getComputedStyle(container).getPropertyValue("--neutral-bg").trim() ||
    "white";
  return [12, 56, 100].map((share) =>
    colorToHex(`color-mix(in oklab, ${accent} ${share}%, ${surface})`),
  );
}

function buildMark(
  api: VgplotAPI,
  type: VisualizationType,
  tableName: string,
  encoding: ChartEncoding,
  theme?: ChartConfig["theme"],
  detailRowsOnly = false,
  order?: unknown[],
) {
  const source = reportMarkSource(api, tableName, detailRowsOnly);
  const options = buildEncodingOptions(api, encoding, type, theme);

  // Plot stacks by input row unless the mark itself gets an explicit z order.
  if (order && (type === "barY" || type === "barX" || type === "areaY")) {
    options.order = order;
    options.z = options.fill;
  }

  switch (type) {
    case "barY":
      return api.barY(source, options);
    case "barX":
      return api.barX(source, options);
    case "line":
      return api.lineY(source, options);
    case "areaY":
      return api.areaY(source, options);
    case "dot":
      return api.dot(source, options);
    case "hexbin":
      // Hexagonal binning - aggregates points into hex cells
      // Color intensity shows point density (count per cell)
      return api.hexbin(source, {
        ...options,
        binWidth: 20, // Hex cell size in pixels
        fill: api.count(), // Color by density
      });
    case "heatmap":
      // Density heatmap - smooth color gradient
      // Uses kernel density estimation with linear interpolation
      return api.heatmap(source, {
        ...options,
        fill: "density",
        bandwidth: 20, // Smoothing kernel size
        pixelSize: 2, // Grid resolution
      });
    case "raster":
      // Pixel-based aggregation - fastest for huge datasets
      // Each pixel shows aggregate value for that region
      return api.raster(source, {
        ...options,
        fill: "density",
        pixelSize: 1, // 1:1 pixel mapping
      });
    default:
      throw new Error(`Unsupported chart type: ${type}`);
  }
}

// ============================================================================
// Renderer Factory
// ============================================================================

/**
 * Create a VgplotRenderer with the given vgplot API.
 *
 * The renderer must be created with an API instance from VisualizationProvider.
 * This ensures charts are connected to the Mosaic coordinator and DuckDB.
 *
 * @param api - vgplot API from useVisualization()
 * @returns ChartRenderer implementation
 *
 * @example
 * ```typescript
 * function ChartSetup() {
 *   const { api, isReady } = useVisualization();
 *
 *   useEffect(() => {
 *     if (isReady && api) {
 *       registerRenderer(createVgplotRenderer(api));
 *     }
 *   }, [api, isReady]);
 *
 *   return null;
 * }
 * ```
 */
export function createVgplotRenderer(api: VgplotAPI): ChartRenderer {
  const extendedApi = api as VgplotAPIExtended;

  return {
    supportedTypes: [
      "barY",
      "barX",
      "line",
      "areaY",
      "dot",
      "hexbin",
      "heatmap",
      "raster",
    ] as const,

    render(
      container: HTMLElement,
      type: VisualizationType,
      config: ChartConfig,
    ): ChartCleanup {
      // Validate encoding has required channels before attempting to render
      const validation = validateEncoding(config.encoding, type);
      if (!validation.valid) {
        renderIncompleteEncoding(container, validation.missingChannels);
        return () => {
          while (container.firstChild) {
            container.removeChild(container.firstChild);
          }
        };
      }

      let cancelled = false;

      const showRenderError = (error: unknown) => {
        console.error("[VgplotRenderer] Error rendering chart:", error);

        const message =
          error instanceof Error ? error.message : "Unknown error";
        container.replaceChildren();
        const errDiv = document.createElement("div");
        errDiv.style.cssText =
          "color: red; padding: 16px; text-align: center; font-size: 12px;";
        errDiv.textContent = `Failed to render chart: ${message}`;
        container.appendChild(errDiv);
      };

      const mountPlot = (plotOptions: unknown[], order?: unknown[]) => {
        if (cancelled) return;
        const mark = buildMark(
          api,
          type,
          config.tableName,
          config.encoding,
          config.theme,
          config.detailRowsOnly,
          order,
        );

        // Theme background
        if (config.theme?.backgroundColor) {
          container.style.backgroundColor = config.theme.backgroundColor;
        }

        // Create and mount the plot
        const plot = api.plot(mark, ...plotOptions);
        plot.classList.add("dashframe-chart");
        if (hasColorLegend(type, config)) {
          plot.classList.add("dashframe-chart-with-legend");
        }
        if (config.theme?.borderColor) {
          plot.style.setProperty(
            "--dashframe-chart-grid",
            config.theme.borderColor,
          );
        }
        if (!config.preview)
          installDataAwareLayout(plot, type, config, container);
        container.appendChild(plot);
      };

      try {
        const chartColors = getChartColors(container);
        const legend = hasColorLegend(type, config);

        const plotOptions: unknown[] = [
          api.style({
            fontFamily: config.theme?.fontFamily ?? "inherit",
            fontSize: `${config.theme?.fontSize ?? 12}px`,
            color: config.theme?.textColor ?? "var(--neutral-fg-subtle)",
            background: config.theme?.backgroundColor ?? "transparent",
          }),
          ...buildSizingOptions(api, config, legend),
          ...buildAxisOptions(api, !!config.preview, type, config),
        ];

        if (legend) {
          plotOptions.push(
            api.colorLegend({
              swatchSize: 10,
              style: {
                fontFamily: config.theme?.fontFamily ?? "inherit",
                fontSize: `${config.theme?.fontSize ?? 12}px`,
                color: config.theme?.textColor ?? "var(--neutral-fg-subtle)",
                flexWrap: "wrap",
                whiteSpace: "nowrap",
                minHeight: "24px",
                marginBottom: "0",
              },
            }),
          );
        }

        const { color, seriesOrder, seriesColors } = config.encoding;
        const applyColorRange = (ascendingDomain?: unknown[]) => {
          if (chartColors.length > 0 && DENSITY_TYPES.has(type)) {
            plotOptions.push(
              // Without this, three colors read as three unordered categories.
              api.colorScale("linear"),
              api.colorRange(densityRange(container, chartColors[0]!)),
            );
          } else if (chartColors.length > 0) {
            plotOptions.push(
              api.colorRange(
                seriesRange(chartColors, seriesColors, ascendingDomain),
              ),
            );
          }
        };
        const customOrder =
          seriesOrder?.length && chartTypeDraws(type, "color")
            ? seriesOrder
            : undefined;
        const defaultDomain = type === "barY" && chartColors.length > 0;
        if (
          color &&
          (defaultDomain || customOrder) &&
          !isExpressionBoundColor(color)
        ) {
          queryColorDomain(
            extendedApi,
            color,
            config.tableName,
            config.detailRowsOnly,
          )
            .then((domain) => {
              if (cancelled) return;
              const order =
                customOrder && orderedCategories(domain, customOrder);
              const legendDomain =
                order ?? (defaultDomain ? domain : undefined);
              if (legendDomain && extendedApi.colorDomain)
                plotOptions.push(extendedApi.colorDomain(legendDomain));
              applyColorRange(order ? domain : undefined);
              mountPlot(plotOptions, order);
            })
            .catch((error) => {
              if (!cancelled) showRenderError(error);
            });
        } else {
          // Sync path: no domain query needed (or expression-bound color).
          applyColorRange();
          mountPlot(plotOptions);
        }

        return () => {
          cancelled = true;
          container.innerHTML = "";
        };
      } catch (error) {
        showRenderError(error);

        return () => {
          container.replaceChildren();
        };
      }
    },
  };
}

// ============================================================================
// Supported Types Export
// ============================================================================

/**
 * Chart types supported by VgplotRenderer.
 */
export const VGPLOT_SUPPORTED_TYPES: readonly VisualizationType[] = [
  "barY",
  "barX",
  "line",
  "areaY",
  "dot",
  "hexbin",
  "heatmap",
  "raster",
] as const;
