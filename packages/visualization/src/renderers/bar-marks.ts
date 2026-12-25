import type { RenderFunction } from "@observablehq/plot";
import type { ChartEncoding } from "@dashframe/types";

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

export function barRenderTransform(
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

export function barCategorySort(
  chartType: "barY" | "barX",
  encoding: ChartEncoding,
) {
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
