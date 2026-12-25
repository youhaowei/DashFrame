import type { ChartDataSource } from "../chart-data";
import type { ChartRenderer } from "../chart-renderers";
import { createDensityRenderer } from "./density-renderer";
import { createPlotRenderer } from "./plot-renderer";

/** One renderer for every chart type, each drawn by the library that suits it. */
export function createChartRenderer(
  load: ChartDataSource,
  api: Parameters<typeof createDensityRenderer>[0],
): ChartRenderer {
  const renderers = [createPlotRenderer(load), createDensityRenderer(api)];
  return {
    supportedTypes: renderers.flatMap(({ supportedTypes }) => supportedTypes),
    render(container, type, config) {
      const renderer = renderers.find(({ supportedTypes }) =>
        supportedTypes.includes(type),
      );
      if (!renderer) throw new Error(`Unsupported chart type: ${type}`);
      return renderer.render(container, type, config);
    },
  };
}
