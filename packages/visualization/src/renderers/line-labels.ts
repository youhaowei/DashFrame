/** Series names at the end of each line, in place of a legend. */
import * as Plot from "@observablehq/plot";
import type { ChartData } from "../chart-data";
import type { ChartConfig } from "../chart-renderers";
import type { MeasureText } from "./category-axis-layout";
import type { PlotAttribute } from "./plot-attributes";
import { columnText } from "./value-text";

const MAX_SERIES = 8;
const LINE_HEIGHT = 14;
/** A name further than this from its line reads as another line's. */
const MAX_SHIFT = 10;
const MAX_WIDTH_SHARE = 0.25;
const NAME_GAP = 8;

interface LineEnd {
  series: unknown;
  x: unknown;
  y: number;
}

/** Each line's last point, if every line reaches the chart's right edge. */
function lineEnds({ columns, length }: ChartData): LineEnd[] | undefined {
  const { x = [], y = [], color = [] } = columns;
  const ends = new Map<unknown, LineEnd>();
  let last = -Infinity;
  for (let index = 0; index < length; index++) {
    const at = x[index];
    if (at == null) continue;
    if (!(at instanceof Date) && typeof at !== "number") return undefined;
    const series = color[index];
    if (typeof series !== "string" && typeof series !== "boolean")
      return undefined;
    // The axis runs to the last date, even one where no line has a value.
    last = Math.max(last, Number(at));
    if (y[index] == null) continue;
    const end = ends.get(series);
    if (!end || Number(at) >= Number(end.x))
      ends.set(series, { series, x: at, y: Number(y[index]) });
  }
  const all = [...ends.values()];
  return all.every((end) => Number(end.x) === last && Number.isFinite(end.y))
    ? all
    : undefined;
}

/**
 * Moves names apart until none overlap. Undefined when one would end up too
 * far from its line, or outside the plot.
 */
export function spreadNames(
  positions: number[],
  top: number,
  bottom: number,
): number[] | undefined {
  const order = positions.map((_, index) => index);
  order.sort((a, b) => positions[a]! - positions[b]!);
  const placed = [...positions];
  // Neighbours that touch share the shift, so none moves further than needed.
  const blocks: { start: number; members: number[] }[] = [];
  for (const index of order) {
    let block = { start: positions[index]!, members: [index] };
    for (;;) {
      const above = blocks.at(-1);
      if (
        !above ||
        above.start + above.members.length * LINE_HEIGHT <= block.start
      )
        break;
      blocks.pop();
      const members = [...above.members, ...block.members];
      const middle =
        members.reduce(
          (sum, member, at) => sum + positions[member]! - at * LINE_HEIGHT,
          0,
        ) / members.length;
      block = { start: middle, members };
    }
    blocks.push(block);
  }
  for (const { start, members } of blocks)
    members.forEach((member, at) => {
      placed[member] = start + at * LINE_HEIGHT;
    });
  const fits = placed.every(
    (at, index) =>
      Math.abs(at - positions[index]!) <= MAX_SHIFT &&
      at >= top &&
      at <= bottom,
  );
  return fits ? placed : undefined;
}

export function planLineLabels(
  data: ChartData,
  config: ChartConfig,
  size: { width: number; height: number },
  measure: MeasureText,
): { marks: Plot.Markish[]; attributes: PlotAttribute[] } | undefined {
  const { encoding } = config;
  if (config.preview || !encoding.color || encoding.legend) return undefined;
  const ends = lineEnds(data);
  if (!ends?.length || ends.length > MAX_SERIES) return undefined;

  const write = columnText([]);
  const names = ends.map(({ series }) => write(series));
  const widest = Math.max(...names.map(measure));
  if (widest > size.width * MAX_WIDTH_SHARE) return undefined;

  let low = Infinity;
  let high = -Infinity;
  for (const value of data.columns.y ?? []) {
    if (value == null) continue;
    low = Math.min(low, Number(value));
    high = Math.max(high, Number(value));
  }
  // The margins buildAxisOptions gives a line chart.
  const top = 24;
  const bottom = size.height - 40;
  const positions = ends.map(({ y }) =>
    high > low
      ? bottom - ((y - low) / (high - low)) * (bottom - top)
      : (top + bottom) / 2,
  );
  const placed = spreadNames(positions, top - 4, bottom + 4);
  if (!placed) return undefined;
  return {
    marks: [
      Plot.dot(ends, {
        x: "x",
        y: "y",
        r: 3,
        fill: { value: "series", scale: "color" },
      }),
      ...ends.map((end, index) =>
        Plot.text([end], {
          x: "x",
          y: "y",
          text: () => names[index]!,
          dx: NAME_GAP,
          dy: placed[index]! - positions[index]!,
          textAnchor: "start",
          fill: "var(--neutral-fg)",
        }),
      ),
    ],
    attributes: [["marginRight", Math.ceil(widest) + NAME_GAP * 2]],
  };
}
