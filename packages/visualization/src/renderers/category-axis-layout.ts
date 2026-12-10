/**
 * Category axis layout for bar charts.
 *
 * Plot needs its margins before it renders, but the space a category axis
 * needs depends on the labels the query returns. These helpers turn the
 * measured label widths into margins, an optional tick rotation and a
 * truncating tick formatter so labels are never clipped or drawn over each
 * other.
 */

export type MeasureText = (text: string) => number;

const ELLIPSIS = "…";
/** Gap between a tick label and the plot edge or neighbouring label. */
const LABEL_GAP = 12;
/** Shortest truncated label worth showing before rotating instead. */
const MIN_TRUNCATED_CHARS = 6;
const ROTATED_LABEL_CAP = 120;
/** Share of the widest label a level, truncated axis must still show. */
const TRUNCATE_KEEP_RATIO = 0.7;

/**
 * Measure text with a canvas when the runtime has one, else estimate from the
 * character count. jsdom and other non-visual runtimes take the estimate.
 */
export function createTextMeasurer(
  font: string,
  fontSize: number,
): MeasureText {
  let context: CanvasRenderingContext2D | null = null;
  try {
    const candidate = document.createElement("canvas").getContext("2d");
    if (candidate && typeof candidate.measureText === "function") {
      candidate.font = font;
      context = candidate;
    }
  } catch {
    context = null;
  }
  const cache = new Map<string, number>();
  return (text) => {
    let width = cache.get(text);
    if (width === undefined) {
      width = context
        ? context.measureText(text).width
        : text.length * fontSize * 0.6;
      cache.set(text, width);
    }
    return width;
  };
}

/** Shorten a label with an ellipsis until it fits `maxWidth`. */
export function truncateToWidth(
  label: string,
  maxWidth: number,
  measure: MeasureText,
): string {
  if (measure(label) <= maxWidth) return label;
  const chars = [...label];
  let low = 0;
  let high = chars.length;
  // Binary search the longest prefix that fits with the ellipsis.
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = chars.slice(0, mid).join("").trimEnd() + ELLIPSIS;
    if (measure(candidate) <= maxWidth) low = mid;
    else high = mid - 1;
  }
  return low === 0
    ? ELLIPSIS
    : chars.slice(0, low).join("").trimEnd() + ELLIPSIS;
}

export interface CategoryAxisLayout {
  /** Margin on the category side (left for barX, bottom for barY). */
  margin: number;
  /** Extra left margin a rotated barY axis needs for its first label. */
  marginLeft?: number;
  /** Tick rotation in degrees (barY only). */
  rotate: 0 | -30 | -90;
  /** Widest label the axis has room for; longer labels are truncated. */
  labelBudget: number;
  /** Category values to label when not every band has room for one. */
  ticks?: unknown[];
}

/**
 * Horizontal bars: labels sit left of the plot. The margin grows with the
 * longest label up to 40% of the chart width; longer labels are truncated.
 */
export function layoutHorizontalCategoryAxis(
  labels: readonly string[],
  width: number,
  measure: MeasureText,
): CategoryAxisLayout {
  const widest = Math.max(0, ...labels.map(measure));
  const cap = Math.max(40, Math.round(width * 0.4));
  const margin = Math.min(cap, Math.max(40, Math.ceil(widest) + LABEL_GAP));
  return { margin, rotate: 0, labelBudget: margin - LABEL_GAP };
}

/**
 * Vertical bars: labels share the band step under each bar. Labels that do
 * not fit are truncated while a meaningful prefix remains, then rotated, and
 * as a last resort only every k-th band is labelled.
 */
export function layoutVerticalCategoryAxis(
  values: readonly unknown[],
  labels: readonly string[],
  options: {
    innerWidth: number;
    height: number;
    fontSize: number;
    baseMargin: number;
    measure: MeasureText;
  },
): CategoryAxisLayout {
  const { innerWidth, height, fontSize, baseMargin, measure } = options;
  const count = Math.max(1, labels.length);
  // Plot's band scale keeps 10% inner and outer padding.
  const step = innerWidth / (count + 0.1);
  const widest = Math.max(0, ...labels.map(measure));
  const available = step - 6;
  if (widest <= available) {
    return { margin: baseMargin, rotate: 0, labelBudget: available };
  }
  const shortest = measure(
    "Abcdefgh".slice(0, MIN_TRUNCATED_CHARS - 1) + ELLIPSIS,
  );
  // Truncate only while most of each label survives; otherwise rotate so
  // the full names stay readable.
  if (available >= Math.max(shortest, widest * TRUNCATE_KEEP_RATIO)) {
    return { margin: baseMargin, rotate: 0, labelBudget: available };
  }
  const lineHeight = fontSize * 1.25;
  const heightCap = Math.max(40, Math.round(height * 0.35));
  if (step >= lineHeight * 2) {
    // A −30° label's vertical spacing is half the step; its box spans
    // cos(30°) of its length to the left of the tick.
    const budget = Math.min(widest, ROTATED_LABEL_CAP, heightCap * 2);
    const margin = Math.ceil(budget * 0.5 + fontSize + LABEL_GAP);
    const reach = budget * Math.cos(Math.PI / 6) - step / 2;
    return {
      margin: Math.max(baseMargin, margin),
      marginLeft: Math.ceil(reach + 4),
      rotate: -30,
      labelBudget: budget,
    };
  }
  const budget = Math.min(widest, ROTATED_LABEL_CAP, heightCap);
  const margin = Math.max(baseMargin, Math.ceil(budget + LABEL_GAP));
  if (step >= lineHeight) {
    return { margin, rotate: -90, labelBudget: budget };
  }
  const every = Math.ceil(lineHeight / step);
  return {
    margin,
    rotate: -90,
    labelBudget: budget,
    ticks: values.filter((_, index) => index % every === 0),
  };
}
