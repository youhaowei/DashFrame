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
  /** Whether the axis title fits below the ticks (barY only). */
  title?: boolean;
}

/** Largest value without spreading, so long arrays cannot overflow the stack. */
export function maxOf(values: Iterable<number>, initial = 0): number {
  let max = initial;
  for (const value of values) if (value > max) max = value;
  return max;
}

function widestLabel(labels: readonly string[], measure: MeasureText): number {
  let widest = 0;
  for (const label of labels) widest = Math.max(widest, measure(label));
  return widest;
}

/**
 * Horizontal bars: labels sit left of the plot. The margin grows with the
 * longest label up to 40% of the chart width; longer labels are truncated.
 * When rows pack tighter than one line of text, only every k-th bar is
 * labelled so horizontal labels do not stack on top of one another.
 */
export function layoutHorizontalCategoryAxis(
  labels: readonly string[],
  width: number,
  measure: MeasureText,
  vertical?: {
    values: readonly unknown[];
    innerHeight: number;
    fontSize: number;
  },
): CategoryAxisLayout {
  const widest = widestLabel(labels, measure);
  const cap = Math.max(40, Math.round(width * 0.4));
  const margin = Math.min(cap, Math.max(40, Math.ceil(widest) + LABEL_GAP));
  let ticks: unknown[] | undefined;
  if (vertical && vertical.values.length > 1 && vertical.innerHeight > 0) {
    const step = vertical.innerHeight / (vertical.values.length + 0.1);
    const minStep = vertical.fontSize * 1.15;
    if (step < minStep) {
      const every = Math.max(2, Math.ceil(minStep / Math.max(1, step)));
      ticks = vertical.values.filter((_, index) => index % every === 0);
    }
  }
  return { margin, rotate: 0, labelBudget: margin - LABEL_GAP, ticks };
}

/** Plot height the marks keep before the category axis may take more. */
export const MIN_PLOT_HEIGHT = 48;

/**
 * Vertical bars: labels share the band step under each bar. Labels that do
 * not fit are truncated while a meaningful prefix remains, then rotated, and
 * as a last resort only every k-th band is labelled.
 *
 * The marks keep at least MIN_PLOT_HEIGHT (or half the space below the top
 * margin on short charts) before the axis grows: when rotated labels would
 * not fit in what is left, the axis keeps level labels, truncated and thinned
 * to every k-th band. A title line is added only when it fits too.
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
    /** Margin Plot keeps above the plot. */
    marginTop?: number;
    /** Height of an axis title line below the ticks; 0 for no title. */
    titleHeight?: number;
  },
): CategoryAxisLayout {
  const {
    innerWidth,
    height,
    fontSize,
    baseMargin,
    measure,
    marginTop = 0,
    titleHeight = 0,
  } = options;
  const count = Math.max(1, labels.length);
  // Plot's band scale keeps 10% inner and outer padding.
  const step = innerWidth / (count + 0.1);
  const widest = widestLabel(labels, measure);
  const available = step - 6;
  const below = Math.max(0, height - marginTop);
  const room = Math.max(0, below - Math.min(MIN_PLOT_HEIGHT, below / 2));
  const base = Math.min(baseMargin, room);
  // Reserve the axis title line before sizing rotated ticks so long category
  // names shorten slightly rather than crowding out a nonredundant title.
  const tickRoom =
    titleHeight > 0 && room - titleHeight >= base ? room - titleHeight : room;
  const finish = (layout: CategoryAxisLayout): CategoryAxisLayout => {
    const margin = Math.min(room, layout.margin);
    const title = titleHeight > 0 && margin + titleHeight <= room;
    return {
      ...layout,
      margin: margin + (title ? titleHeight : 0),
      title,
    };
  };
  if (widest <= available) {
    return finish({ margin: base, rotate: 0, labelBudget: available });
  }
  const shortest = measure(
    "Abcdefgh".slice(0, MIN_TRUNCATED_CHARS - 1) + ELLIPSIS,
  );
  // Truncate only while most of each label survives; otherwise rotate so
  // the full names stay readable.
  if (available >= Math.max(shortest, widest * TRUNCATE_KEEP_RATIO)) {
    return finish({ margin: base, rotate: 0, labelBudget: available });
  }
  const lineHeight = fontSize * 1.25;
  const heightCap = Math.max(40, Math.round(height * 0.35));
  if (step >= lineHeight * 2) {
    // A −30° label's vertical spacing is half the step; its box spans
    // cos(30°) of its length to the left of the tick.
    const budget = Math.min(
      widest,
      ROTATED_LABEL_CAP,
      heightCap * 2,
      (tickRoom - fontSize - LABEL_GAP) * 2,
    );
    if (budget >= shortest) {
      const margin = Math.ceil(budget * 0.5 + fontSize + LABEL_GAP);
      const reach = budget * Math.cos(Math.PI / 6) - step / 2;
      return finish({
        margin: Math.max(base, margin),
        marginLeft: Math.ceil(reach + 4),
        rotate: -30,
        labelBudget: budget,
      });
    }
  }
  const budget = Math.min(
    widest,
    ROTATED_LABEL_CAP,
    heightCap,
    tickRoom - LABEL_GAP,
  );
  if (budget >= shortest) {
    const margin = Math.max(base, Math.ceil(budget + LABEL_GAP));
    if (step >= lineHeight) {
      return finish({ margin, rotate: -90, labelBudget: budget });
    }
    const every = Math.ceil(lineHeight / step);
    return finish({
      margin,
      rotate: -90,
      labelBudget: budget,
      ticks: values.filter((_, index) => index % every === 0),
    });
  }
  // No vertical room to rotate: keep level labels and label every k-th band
  // so each shown label keeps a meaningful prefix.
  const every = Math.max(1, Math.ceil((shortest + 6) / step));
  return finish({
    margin: base,
    rotate: 0,
    labelBudget: every * step - 6,
    ticks:
      every > 1 ? values.filter((_, index) => index % every === 0) : undefined,
  });
}
