/**
 * @dashframe/visualization
 *
 * Pluggable visualization rendering system for DashFrame.
 *
 * ```
 * Chart ──► renderer ──┬─► bar, line, area, scatter: chart-data.ts runs one
 *                      │   SQL query, Observable Plot draws the rows
 *                      └─► hexbin, heatmap, raster: Mosaic vgplot bins in the
 *                          database and draws
 * ```
 *
 * `VisualizationProvider` builds the renderer from the host's connector.
 * `registerRenderer` adds a renderer for more chart types.
 */

// ============================================================================
// Provider
// ============================================================================

export {
  VisualizationProvider,
  useVisualization,
  type MosaicConnector,
  type VisualizationProviderProps,
} from "./VisualizationProvider";

export {
  createServerFrameConnector,
  type ServerFrameConnectorOptions,
} from "./server-frame-connector";

// ============================================================================
// Registry
// ============================================================================

export {
  chartRendererRegistry,
  clearRegistry,
  getRenderer,
  hasRenderer,
  registerRenderer,
  useRegistryVersion,
} from "./registry";

// ============================================================================
// Components
// ============================================================================

export { Chart, type ChartProps } from "./components";

export { useChartDensity } from "./useChartDensity";

// ============================================================================
// Re-export Types
// ============================================================================

// Chart renderer plugin contract — defined here, re-exported as public API
export type {
  ChartCleanup,
  ChartConfig,
  ChartRenderer,
  ChartRendererRegistry,
  ChartTheme,
} from "./chart-renderers";

// Visualization types from @dashframe/types
export type {
  ChartEncoding,
  VisualizationEncoding,
  VisualizationType,
} from "@dashframe/types";
