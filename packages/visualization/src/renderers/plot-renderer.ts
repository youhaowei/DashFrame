/**
 * Draws bar, line, area and scatter charts with Observable Plot, from rows the
 * chart data step has already fetched.
 */
import * as Plot from "@observablehq/plot";
import { chartExpression } from "@dashframe/engine";
import { chartTypeDraws, type VisualizationType } from "@dashframe/types";
import "./chart-styles.css";
import type { ChartData, ChartDataSource } from "../chart-data";
import type { ChartConfig, ChartRenderer } from "../chart-renderers";
import {
  AXIS_FREE_MARGIN,
  installDataAwareLayout,
  type PlotSurface,
} from "./axis-layout";
import { planBarLabels } from "./bar-labels";
import { barCategorySort, barRenderTransform } from "./bar-marks";
import { createTextMeasurer } from "./category-axis-layout";
import { colorToHex, getChartColors, orderedCategories } from "./chart-colors";
import {
  missingChannels,
  renderChartError,
  renderIncompleteEncoding,
} from "./chart-messages";
import { installTooltip } from "./chart-tooltip";
import { planLineLabels } from "./line-labels";
import {
  buildPlotAttributes,
  buildTextStyle,
  hasColorLegend,
  type PlotAttribute,
} from "./plot-attributes";
import { seriesRange } from "./series-range";

const MARKS = {
  barY: Plot.barY,
  barX: Plot.barX,
  line: Plot.lineY,
  areaY: Plot.areaY,
  dot: Plot.dot,
} as const;
type PlotType = keyof typeof MARKS;

const PLOT_TYPES = Object.keys(MARKS) as PlotType[];

const DEFAULT_WIDTH = 640;
const DEFAULT_HEIGHT = 400;
/** Previews show no axes but still keep these margins. */
const DEFAULT_ATTRIBUTES: PlotAttribute[] = [
  ["width", DEFAULT_WIDTH],
  ["marginLeft", 40],
  ["marginRight", 20],
  ["marginTop", 20],
  ["marginBottom", 30],
];

/** "xTickFormat" becomes x.tickFormat; other names are top-level options. */
function plotOptions(attributes: Map<string, unknown>): Plot.PlotOptions {
  const options: Record<string, unknown> = {};
  const scales: Record<string, Record<string, unknown>> = {
    x: {},
    y: {},
    color: {},
  };
  for (const [name, value] of attributes) {
    const scale = /^(x|y|color)([A-Z])(\w*)$/.exec(name);
    if (!scale) {
      options[name] = value;
      continue;
    }
    const key = scale[2]!.toLowerCase() + scale[3]!;
    scales[scale[1]!]![key === "scale" ? "type" : key] = value;
  }
  return { ...options, ...scales };
}

/** Distinct values from low to high, with a missing value last. */
function ascendingDomain(values: unknown[]): unknown[] {
  const distinct = new Map<unknown, unknown>();
  for (const value of values)
    distinct.set(value instanceof Date ? value.getTime() : value, value);
  const present = [...distinct.values()].filter((value) => value != null);
  present.sort((a, b) => {
    if (a! < b!) return -1;
    return a! > b! ? 1 : 0;
  });
  return present.length < distinct.size ? [...present, null] : present;
}

function colorAttributes(
  type: PlotType,
  { encoding }: ChartConfig,
  values: unknown[] | undefined,
  palette: string[],
): { attributes: PlotAttribute[]; stackOrder?: unknown[] } {
  const custom =
    encoding.seriesOrder?.length && chartTypeDraws(type, "color")
      ? encoding.seriesOrder
      : undefined;
  const listed = type === "barY" && palette.length > 0;
  const domain =
    values && chartExpression(encoding.color!).kind === "column"
      ? ascendingDomain(values)
      : undefined;
  const order = custom && orderedCategories(domain, custom);
  const legend = order ?? (listed && domain?.length ? domain : undefined);
  const attributes: PlotAttribute[] = [];
  if (legend) attributes.push(["colorDomain", legend]);
  if (palette.length > 0)
    attributes.push([
      "colorRange",
      seriesRange(palette, encoding.seriesColors, order ? domain : undefined),
    ]);
  // Without one, Plot stacks by row, and rows come in any order within a bar.
  return { attributes, stackOrder: order ?? domain };
}

function paintOptions(
  type: PlotType,
  color: unknown[] | undefined,
  { encoding, theme }: ChartConfig,
  order: unknown[] | undefined,
): Record<string, unknown> {
  const channel = type === "line" ? "stroke" : "fill";
  if (!color)
    return {
      [channel]: theme?.accentColor
        ? colorToHex(theme.accentColor)
        : "var(--dashframe-chart-accent)",
    };
  // Naming the scale keeps a category called "red" from being read as paint.
  const paint = { [channel]: { value: color, scale: "color" } };
  // Plot joins points by z, not by stroke, so without it differently colored
  // series at the same x would connect into one path.
  if (type === "line")
    return chartExpression(encoding.color!).kind === "column"
      ? { ...paint, z: color }
      : paint;
  return order && type !== "dot" ? { ...paint, order, z: color } : paint;
}

function buildMark(
  type: PlotType,
  { length, columns }: ChartData,
  config: ChartConfig,
  order: unknown[] | undefined,
) {
  const { x, y, color, size } = columns;
  const options: Record<string, unknown> = {
    x,
    y,
    ...paintOptions(type, color, config, order),
  };
  if (size) options.r = size;
  if (type === "line") options.strokeWidth = 2;
  if (type === "areaY" && config.encoding.areaFill !== "solid")
    return softArea({ length }, options);
  if (type === "barY" || type === "barX") {
    const isHorizontal = type === "barX";
    Object.assign(options, barCategorySort(type, config.encoding));
    options.channels = { __dashframeBarValue: isHorizontal ? x : y };
    options.render = barRenderTransform(isHorizontal, !!color);
  }
  return MARKS[type]({ length }, options);
}

/** A light fill under a full-strength upper edge. */
function softArea(data: Plot.Data, options: Record<string, unknown>) {
  const { fill, ...stack } = options;
  const edge: Record<string, unknown> = {
    ...stack,
    stroke: fill,
    strokeWidth: 1.5,
  };
  return [
    Plot.areaY(data, { ...options, fillOpacity: 0.22 }),
    Plot.lineY(data, Plot.stackY2(edge)),
  ];
}

/** Labels drawn on the marks, which can stand in for an axis or a legend. */
function planLabels(
  type: PlotType,
  data: ChartData,
  config: ChartConfig,
  container: HTMLElement,
) {
  const fontSize = config.theme?.fontSize ?? 12;
  const family =
    config.theme?.fontFamily ??
    (getComputedStyle(container).fontFamily || "sans-serif");
  const measure = createTextMeasurer(`${fontSize}px ${family}`, fontSize);
  const size = {
    width: typeof config.width === "number" ? config.width : DEFAULT_WIDTH,
    height: typeof config.height === "number" ? config.height : DEFAULT_HEIGHT,
  };
  if (type === "barY" || type === "barX") {
    const planned = new Map<string, unknown>(buildPlotAttributes(type, config));
    const number = (name: string, fallback = 0) =>
      Number(planned.get(name) ?? fallback);
    const room = {
      width: size.width - AXIS_FREE_MARGIN - number("marginRight"),
      height:
        number("height", size.height) -
        number("marginTop") -
        number("marginBottom"),
    };
    return { bars: planBarLabels(type, data, config, room, measure) };
  }
  if (type === "line")
    return { lines: planLineLabels(data, config, size, measure) };
  return {};
}

function buildLegend(svg: ReturnType<typeof Plot.plot>, config: ChartConfig) {
  const label = config.encoding.colorLabel ?? null;
  const isSwatches = svg.scale("color")?.type === "ordinal";
  return svg.legend("color", {
    label,
    ...(!isSwatches && { tickSize: 2 }),
    ...(!isSwatches && !label && { marginTop: 1, height: 29 }),
    swatchSize: 10,
    style: {
      ...buildTextStyle(config),
      flexWrap: "wrap",
      whiteSpace: "nowrap",
      minHeight: "24px",
      marginBottom: "0",
    },
  } as unknown as Plot.LegendOptions);
}

function createSurface(
  type: PlotType,
  chartConfig: ChartConfig,
  data: ChartData,
  container: HTMLElement,
): PlotSurface {
  const palette = getChartColors(container);
  const { bars, lines } = planLabels(type, data, chartConfig, container);
  const labels = bars ?? lines;
  const config: ChartConfig = lines
    ? { ...chartConfig, encoding: { ...chartConfig.encoding, legend: "hide" } }
    : chartConfig;
  const showsLegend = hasColorLegend(type, config);
  const colors = colorAttributes(type, config, data.columns.color, palette);
  const attributes = new Map<string, unknown>([
    ...DEFAULT_ATTRIBUTES,
    ...buildPlotAttributes(type, config),
    ...colors.attributes,
    ...(labels?.attributes ?? []),
  ]);
  const marks = [
    buildMark(type, data, config, colors.stackOrder),
    ...(labels?.marks ?? []),
  ];

  const element = document.createElement("div");
  element.className = "plot dashframe-chart";
  element.style.display = "flex";
  element.classList.toggle("dashframe-chart-with-legend", showsLegend);
  element.classList.toggle(
    "dashframe-chart-soft-area",
    type === "areaY" && config.encoding.areaFill !== "solid",
  );
  if (config.theme?.borderColor)
    element.style.setProperty(
      "--dashframe-chart-grid",
      config.theme.borderColor,
    );

  // Kept across renders, because the layout sizes it between them.
  const legendBox = document.createElement("div");
  legendBox.className = "legend";

  return {
    element,
    hidesMeasureAxis: bars?.replacesAxis,
    column: (channel) => data.columns[channel],
    getAttribute: (name) => attributes.get(name),
    setAttribute(name, value) {
      if (Object.is(attributes.get(name), value)) return false;
      if (value === undefined) attributes.delete(name);
      else attributes.set(name, value);
      return true;
    },
    async render() {
      const svg = Plot.plot({ ...plotOptions(attributes), marks });
      const legend = showsLegend && buildLegend(svg, config);
      if (legend) legendBox.replaceChildren(legend);
      element.replaceChildren(svg, ...(legend ? [legendBox] : []));
    },
  };
}

/** An axis with no label of its own is named after its column. */
function withAxisLabels(config: ChartConfig): ChartConfig {
  const { encoding } = config;
  return {
    ...config,
    encoding: {
      ...encoding,
      xLabel: encoding.xLabel ?? encoding.x?.replaceAll('"', ""),
      yLabel: encoding.yLabel ?? encoding.y?.replaceAll('"', ""),
    },
  };
}

export function createPlotRenderer(load: ChartDataSource): ChartRenderer {
  return {
    supportedTypes: PLOT_TYPES,
    render(container, chartType, chartConfig) {
      const type = chartType as PlotType;
      const clear = () => container.replaceChildren();
      const missing = missingChannels(chartConfig.encoding);
      if (missing.length > 0) {
        renderIncompleteEncoding(container, missing);
        return clear;
      }
      const config = withAxisLabels(chartConfig);
      let cancelled = false;
      let removeTooltip = () => {};
      load({
        table: config.tableName,
        visualizationType: type as VisualizationType,
        encoding: config.encoding,
        detailRowsOnly: config.detailRowsOnly,
        pixels: typeof config.width === "number" ? config.width : DEFAULT_WIDTH,
      })
        .then((data) => {
          if (cancelled) return;
          if (config.theme?.backgroundColor)
            container.style.backgroundColor = config.theme.backgroundColor;
          const surface = createSurface(type, config, data, container);
          if (!config.preview) {
            installDataAwareLayout(surface, type, config, container);
            removeTooltip = installTooltip(surface.element, type, data, config);
          }
          container.replaceChildren(surface.element);
          return surface.render();
        })
        .catch((error: unknown) => {
          if (!cancelled) renderChartError(container, error);
        });
      return () => {
        cancelled = true;
        removeTooltip();
        clear();
      };
    },
  };
}
