/** Value labels at the end of each bar. */
import type { MeasureFormat } from "@dashframe/types";
import * as Plot from "@observablehq/plot";
import type { ChartData } from "../chart-data";
import type { ChartConfig } from "../chart-renderers";
import { maxOf, type MeasureText } from "./category-axis-layout";
import type { PlotAttribute } from "./plot-attributes";
import { compactValueText } from "./value-text";

/** More bars than this read better against an axis. */
const MAX_AUTO_LABELS = 12;
const LABEL_HEIGHT = 14;
const LABEL_GAP = 6;

interface BarLabel {
  category: unknown;
  text: string;
  /** Where the bar ends, and so where its label sits. */
  end: number;
}

export interface BarLabels {
  marks: Plot.Markish[];
  attributes: PlotAttribute[];
  /** Every bar has its value on it, so the measure axis says nothing more. */
  replacesAxis: boolean;
}

/** One total per place on the category axis; some have no bar to label. */
function barTotals(categories: unknown[], values: unknown[]) {
  const bars = new Map<
    unknown,
    { category: unknown; up: number; down: number; isDrawn: boolean }
  >();
  categories.forEach((category, index) => {
    if (category === undefined) return;
    const value = Number(values[index] ?? NaN);
    const key = category instanceof Date ? category.getTime() : category;
    const bar = bars.get(key) ?? {
      category,
      up: 0,
      down: 0,
      isDrawn: false,
    };
    bar.isDrawn ||= Number.isFinite(value);
    if (value < 0) bar.down += value;
    else if (value > 0) bar.up += value;
    bars.set(key, bar);
  });
  const totals = [...bars.values()].map(({ category, up, down, isDrawn }) => ({
    category,
    isDrawn,
    value: up + down,
    end: up + down < 0 ? down : up,
  }));
  // Plot draws dates in time order and other categories as they come.
  return totals.every(({ category }) => category instanceof Date)
    ? totals.sort((a, b) => Number(a.category) - Number(b.category))
    : totals;
}

/** Text for every bar, and how many bars apart labels must be to fit. */
function writeLabels(
  totals: ReturnType<typeof barTotals>,
  isHorizontal: boolean,
  format: MeasureFormat | undefined,
  size: { width: number; height: number },
  measure: MeasureText,
) {
  const step = (isHorizontal ? size.height : size.width) / totals.length;
  const write = (decimals: number) => {
    const labels: BarLabel[] = totals.map(
      ({ category, value, end, isDrawn }) => ({
        category,
        end,
        text: isDrawn ? compactValueText(value, format, decimals) : "",
      }),
    );
    const widest = maxOf(labels.map(({ text }) => measure(text)));
    const needed = isHorizontal ? LABEL_HEIGHT : widest + LABEL_GAP;
    return { labels, widest, every: Math.ceil(needed / Math.max(step, 1)) };
  };
  const precise = write(1);
  return precise.every > 1 ? write(0) : precise;
}

function labelMark(
  labels: BarLabel[],
  isHorizontal: boolean,
  isNegative: boolean,
) {
  const sign = isNegative ? -1 : 1;
  const text = { text: "text", fill: "var(--neutral-fg)" } as const;
  return isHorizontal
    ? Plot.text(labels, {
        ...text,
        x: "end",
        y: "category",
        dx: sign * LABEL_GAP,
        textAnchor: isNegative ? "end" : "start",
      })
    : Plot.text(labels, {
        ...text,
        x: "category",
        y: "end",
        dy: -sign * LABEL_GAP,
        lineAnchor: isNegative ? "top" : "bottom",
      });
}

function drawLabels(
  labels: BarLabel[],
  widest: number,
  isHorizontal: boolean,
  replacesAxis: boolean,
): BarLabels {
  const above = labels.filter(({ end }) => end >= 0);
  const below = labels.filter(({ end }) => end < 0);
  const room = isHorizontal ? widest + LABEL_GAP * 2 : LABEL_HEIGHT + LABEL_GAP;
  const marks: Plot.Markish[] = [
    labelMark(above, isHorizontal, false),
    labelMark(below, isHorizontal, true),
  ];
  const attributes: PlotAttribute[] = [
    [isHorizontal ? "xInsetRight" : "yInsetTop", room],
  ];
  if (below.length > 0)
    attributes.push([isHorizontal ? "xInsetLeft" : "yInsetBottom", room]);
  if (replacesAxis) {
    const axis = isHorizontal ? "x" : "y";
    const rule = isHorizontal ? Plot.ruleX : Plot.ruleY;
    marks.unshift(rule([0], { stroke: "var(--dashframe-chart-grid)" }));
    attributes.push([`${axis}Ticks`, []], [`${axis}Grid`, false]);
  }
  return { marks, attributes, replacesAxis };
}

/** `size` is the area the bars are drawn in, without margins or legend. */
export function planBarLabels(
  type: "barY" | "barX",
  { columns: { x = [], y = [] } }: ChartData,
  config: ChartConfig,
  size: { width: number; height: number },
  measure: MeasureText,
): BarLabels | undefined {
  const { encoding, measureFormats } = config;
  if (config.preview || encoding.valueLabels === "hide") return undefined;
  const always = encoding.valueLabels === "show";
  // A total on a stack is one more number to explain, so only on request.
  if (!always && encoding.color) return undefined;

  const isHorizontal = type === "barX";
  const column = isHorizontal ? encoding.x : encoding.y;
  const totals = isHorizontal ? barTotals(y, x) : barTotals(x, y);
  if (!totals.some(({ end }) => end !== 0)) return undefined;
  if (!always && totals.length > MAX_AUTO_LABELS) return undefined;

  const { labels, widest, every } = writeLabels(
    totals,
    isHorizontal,
    column ? measureFormats?.[column] : undefined,
    size,
    measure,
  );
  if (every > 1 && !always) return undefined;
  return drawLabels(
    labels.filter(({ text }, index) => text && index % every === 0),
    widest,
    isHorizontal,
    every === 1,
  );
}
