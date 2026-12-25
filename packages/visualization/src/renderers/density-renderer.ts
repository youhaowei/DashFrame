/**
 * Draws hexbin, heatmap and raster charts with Mosaic vgplot, which bins the
 * points in the database.
 */
import { chartExpression } from "@dashframe/engine";
import type { ChartEncoding, VisualizationType } from "@dashframe/types";
import "./chart-styles.css";
import type { ChartConfig, ChartRenderer } from "../chart-renderers";
import { installDataAwareLayout, type PlotSurface } from "./axis-layout";
import { colorToHex, getChartColors } from "./chart-colors";
import {
  missingChannels,
  renderChartError,
  renderIncompleteEncoding,
} from "./chart-messages";
import { buildPlotAttributes, type PlotAttribute } from "./plot-attributes";

type VgplotAPI = ReturnType<typeof import("@uwdata/vgplot").createAPIContext>;

/** The parts of a Mosaic `Plot` instance the axis layout needs. */
interface MosaicPlot {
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

/**
 * Mosaic calls its own plot's `render` when rows arrive, so the layout wraps
 * that method through this surface.
 */
function mosaicSurface(plot: MosaicPlot, type: VisualizationType): PlotSurface {
  return {
    element: plot.element,
    column(channel) {
      const mark = plot.marks.find((candidate) => candidate.type === type);
      const name = mark?.channelField(channel, { exact: true })?.as;
      const column = name ? mark?.data?.columns?.[name] : undefined;
      return column ? Array.from(column) : undefined;
    },
    getAttribute: (name) => plot.getAttribute(name),
    setAttribute: (name, value) =>
      plot.setAttribute(name, value, { silent: true }),
    get render() {
      return plot.render.bind(plot);
    },
    set render(render) {
      plot.render = render;
    },
  };
}

function markSource(
  api: VgplotAPI,
  { tableName, detailRowsOnly }: ChartConfig,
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

function position(api: VgplotAPI, value: string) {
  const { sql, kind } = chartExpression(value);
  return kind === "column" ? value : api.sql`${sql}`;
}

function buildMark(
  api: VgplotAPI,
  type: VisualizationType,
  config: ChartConfig,
) {
  const { x, y } = config.encoding as Required<ChartEncoding>;
  const source = markSource(api, config);
  const options = { x: position(api, x), y: position(api, y) };
  switch (type) {
    case "hexbin":
      return api.hexbin(source, {
        ...options,
        binWidth: 20, // Hex cell size in pixels
        fill: api.count(), // Color by density
      });
    case "heatmap":
      return api.heatmap(source, {
        ...options,
        fill: "density",
        bandwidth: 20, // Smoothing kernel size
        pixelSize: 2, // Grid resolution
      });
    case "raster":
      return api.raster(source, {
        ...options,
        fill: "density",
        pixelSize: 1, // 1:1 pixel mapping
      });
    default:
      throw new Error(`Unsupported chart type: ${type}`);
  }
}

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

function draw(
  api: VgplotAPI,
  container: HTMLElement,
  type: VisualizationType,
  config: ChartConfig,
) {
  // vgplot sets each attribute through a function of the same name.
  const directive = ([name, value]: PlotAttribute) =>
    (api as unknown as Record<string, (value: unknown) => unknown>)[name]!(
      value,
    );
  const [accent] = getChartColors(container);
  const attributes = buildPlotAttributes(type, config);
  if (accent)
    attributes.push(
      // Without this, three colors read as three unordered categories.
      ["colorScale", "linear"],
      ["colorRange", densityRange(container, accent)],
    );
  if (config.theme?.backgroundColor)
    container.style.backgroundColor = config.theme.backgroundColor;
  const element = api.plot(
    buildMark(api, type, config),
    ...attributes.map(directive),
  ) as HTMLElement & { value: MosaicPlot };
  element.classList.add("dashframe-chart");
  if (config.theme?.borderColor)
    element.style.setProperty(
      "--dashframe-chart-grid",
      config.theme.borderColor,
    );
  if (!config.preview)
    installDataAwareLayout(
      mosaicSurface(element.value, type),
      type,
      config,
      container,
    );
  container.appendChild(element);
}

export function createDensityRenderer(api: VgplotAPI): ChartRenderer {
  return {
    supportedTypes: ["hexbin", "heatmap", "raster"],
    render(container, type, config) {
      const missing = missingChannels(config.encoding);
      try {
        if (missing.length > 0) renderIncompleteEncoding(container, missing);
        else draw(api, container, type, config);
      } catch (error) {
        renderChartError(container, error);
      }
      return () => container.replaceChildren();
    },
  };
}
