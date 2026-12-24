import { resolveEncodingToResultFrame } from "@dashframe/engine";
import { chartTypeDraws } from "@dashframe/types";
import type {
  VisualizationEncoding,
  VisualizationType,
} from "@dashframe/types";

export { buildChartPresentation } from "@dashframe/engine";

/** Presentation frames have already applied date transforms and source aggregations. */
export function resolveReportChartEncoding(
  encoding: VisualizationEncoding,
  context: Parameters<typeof resolveEncodingToResultFrame>[1],
  presentationApplied: boolean,
  chartType: VisualizationType = "dot",
) {
  const supported = chartTypeDraws(chartType, "size")
    ? encoding
    : { ...encoding, size: undefined };
  return resolveEncodingToResultFrame(
    presentationApplied
      ? { ...supported, xTransform: undefined, yTransform: undefined }
      : supported,
    context,
  );
}
