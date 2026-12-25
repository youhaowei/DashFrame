/**
 * Fits margins, ticks and the legend to the rows a chart is about to draw.
 */
import { formatMeasureValue } from "@dashframe/engine";
import type { MeasureFormat, VisualizationType } from "@dashframe/types";
import type { ChartConfig } from "../chart-renderers";
import {
  createTextMeasurer,
  layoutHorizontalCategoryAxis,
  layoutVerticalCategoryAxis,
  maxOf,
  truncateToWidth,
  type MeasureText,
} from "./category-axis-layout";
import {
  AXIS_TITLE_HEIGHT,
  axisTitlePolicy,
  BASE_MARGIN_BOTTOM,
  BASE_MARGIN_LEFT,
  COLOR_LEGEND_HEIGHT,
} from "./plot-attributes";

/** A drawn plot whose attributes can change between renders. */
export interface PlotSurface {
  element: HTMLElement;
  /** Set when labels on the marks replace the measure axis. */
  hidesMeasureAxis?: boolean;
  /** The values the current rows give a channel, if it draws them. */
  column(channel: "x" | "y"): unknown[] | undefined;
  getAttribute(name: string): unknown;
  /** Returns whether the value changed. */
  setAttribute(name: string, value: unknown): boolean;
  render(): Promise<void>;
}

function formatCategory(value: string | number): string {
  return typeof value === "number" ? value.toLocaleString("en-US") : value;
}

const compactNumber = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});

/**
 * Widest measure-axis tick label, estimated from the data extent. Stacked
 * bars sum each category so the estimate covers the tallest stack.
 */
export function widestMeasureTick(
  values: unknown[],
  measure: MeasureText,
  format: MeasureFormat | undefined,
  categories?: unknown[],
): number {
  let numbers = values.map(Number).filter(Number.isFinite);
  if (categories && categories.length === values.length) {
    const totals = new Map<unknown, number>();
    values.forEach((value, i) => {
      const n = Number(value);
      if (!Number.isFinite(n)) return;
      const key = categories[i];
      totals.set(key, (totals.get(key) ?? 0) + n);
    });
    numbers = numbers.concat([...totals.values()]);
  }
  if (numbers.length === 0) return 0;
  // A loop, not Math.min(...numbers): large results overflow the call stack.
  let min = 0;
  let max = 0;
  for (const value of numbers) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return maxOf(
    [min, max].map((value) =>
      measure(
        format
          ? formatMeasureValue(value, format)
          : compactNumber.format(value),
      ),
    ),
  );
}

type SetAttribute = (name: string, value: unknown) => void;

function measureMarginCap(width: number) {
  return Math.max(40, Math.round(width * 0.3));
}

/** Left margin of a chart without a measure axis; its title still fits. */
export const AXIS_FREE_MARGIN = 16;

/** Size the left margin to the widest measure tick (all but barX). */
function estimateMeasureAxisMargin(
  instance: PlotSurface,
  type: VisualizationType,
  config: ChartConfig,
  measure: MeasureText,
): number {
  const width = Number(instance.getAttribute("width")) || 640;
  // barX has its categories on the left, and its measure axis at the bottom.
  if (instance.hidesMeasureAxis && type !== "barX") return AXIS_FREE_MARGIN;
  const yValues = type === "barX" ? undefined : instance.column("y");
  if (!yValues) return BASE_MARGIN_LEFT;
  const column = config.encoding.y;
  const stacked = type === "barY" && !!config.encoding.color;
  const widest = widestMeasureTick(
    yValues,
    measure,
    column ? config.measureFormats?.[column] : undefined,
    stacked ? instance.column("x") : undefined,
  );
  if (widest === 0) return BASE_MARGIN_LEFT;
  return Math.min(
    measureMarginCap(width),
    Math.max(32, Math.ceil(widest) + 12),
  );
}

/** Distinct category labels, or undefined for values Plot should format. */
function categoryValues(
  instance: PlotSurface,
  type: "barX" | "barY",
): Array<string | number> | undefined {
  const column = instance.column(type === "barX" ? "y" : "x");
  if (!column) return undefined;
  const values = [...new Set(column.filter((value) => value != null))];
  // Dates and other values keep Plot's own tick formatting.
  const plain = values.every(
    (value) => typeof value === "string" || typeof value === "number",
  );
  return plain ? (values as Array<string | number>) : undefined;
}

/** One rendered category tick: the text drawn and the label it stands for. */
interface CategoryTick {
  short: string;
  full: string;
}

/**
 * Fit a bar chart's category axis: margin, rotation and a truncating tick
 * format. Returns the ticks in the order Plot formats them; Plot draws one
 * text per non-empty tick in that order, so each drawn label is matched to
 * its own category by position, never by its (possibly shared) short text.
 */
function applyCategoryAxisLayout(
  instance: PlotSurface,
  type: "barX" | "barY",
  config: ChartConfig,
  marginLeft: number,
  measure: MeasureText,
  fontSize: number,
  set: SetAttribute,
): CategoryTick[] | undefined {
  const values = categoryValues(instance, type);
  if (!values) return undefined;
  const labels = values.map(formatCategory);
  const width = Number(instance.getAttribute("width")) || 640;

  let budget: number;
  if (type === "barX") {
    const height = Number(instance.getAttribute("height")) || 400;
    const marginTop = Number(instance.getAttribute("marginTop")) || 0;
    const marginBottom =
      Number(instance.getAttribute("marginBottom")) || BASE_MARGIN_BOTTOM;
    const layout = layoutHorizontalCategoryAxis(labels, width, measure, {
      values,
      innerHeight: Math.max(0, height - marginTop - marginBottom),
      fontSize,
    });
    set("marginLeft", layout.margin);
    set("yTicks", layout.ticks);
    budget = layout.labelBudget;
  } else {
    const marginRight = Number(instance.getAttribute("marginRight")) || 0;
    const title = axisTitlePolicy(type, config.encoding, config.title).x;
    const layout = layoutVerticalCategoryAxis(values, labels, {
      innerWidth: width - marginLeft - marginRight,
      height: Number(instance.getAttribute("height")) || 400,
      marginTop: Number(instance.getAttribute("marginTop")) || 0,
      fontSize,
      baseMargin: BASE_MARGIN_BOTTOM,
      titleHeight: title ? AXIS_TITLE_HEIGHT : 0,
      measure,
    });
    set("marginBottom", layout.margin);
    set("marginLeft", Math.max(marginLeft, layout.marginLeft ?? 0));
    set("xTickRotate", layout.rotate || undefined);
    set("xTicks", layout.ticks);
    // A title that does not fit under the ticks gives way to the marks; a
    // later render with room (new rows) shows it again.
    if (title) set("xLabel", layout.title ? config.encoding.xLabel : null);
    budget = layout.labelBudget;
  }

  const ticks: CategoryTick[] = [];
  set(
    `${type === "barX" ? "y" : "x"}TickFormat`,
    (value: unknown, index: number) => {
      if (typeof value !== "string" && typeof value !== "number") {
        const text = String(value ?? "");
        ticks[index] = { short: text, full: text };
        return text;
      }
      const label = formatCategory(value);
      const short = truncateToWidth(label, budget, measure);
      ticks[index] = { short, full: label };
      return short;
    },
  );
  return ticks;
}

/** True when every non-null value in the column is a Date. */
function isDateColumn(values: unknown[] | undefined): boolean {
  if (!values) return false;
  let seen = false;
  for (const value of values) {
    if (value == null) continue;
    if (!(value instanceof Date)) return false;
    seen = true;
  }
  return seen;
}

/** Narrowest space a month tick label ("Jan" over "2024") reads well in. */
const MONTH_TICK_WIDTH = 48;

/**
 * Ticks for a date axis that holds one point per month: the months themselves,
 * when each label has room. Plot picks ticks by width alone, so a short monthly
 * series would otherwise read as weeks it has no data for.
 */
export function monthTicks(
  values: unknown[] | undefined,
  width: number,
): Date[] | undefined {
  const months = new Set<number>();
  for (const value of values ?? []) {
    if (value == null) continue;
    if (!(value instanceof Date)) return undefined;
    if (value.getUTCDate() !== 1 || value.getTime() % 86_400_000 !== 0) {
      return undefined;
    }
    months.add(value.getTime());
  }
  if (months.size < 2) return undefined;
  const times = [...months].sort((a, b) => a - b);
  const pixelsPerMs = width / (times[times.length - 1]! - times[0]!);
  const hasRoom = times.every(
    (time, index) =>
      index === 0 ||
      (time - times[index - 1]!) * pixelsPerMs >= MONTH_TICK_WIDTH,
  );
  return hasRoom ? times.map((time) => new Date(time)) : undefined;
}

/** Narrowest space a date label reads well in along a vertical axis. */
const DATE_TICK_HEIGHT = 18;

/**
 * Ticks for bars along a date axis: evenly spaced bars, when there are more
 * than have room for a label. Each bar is its own band, so Plot would label
 * every one of them.
 */
export function barDateTicks(
  values: unknown[] | undefined,
  length: number,
  labelSize: number,
): Date[] | undefined {
  if (!values || !isDateColumn(values)) return undefined;
  const times = new Set(
    values.flatMap((value) => (value instanceof Date ? [value.getTime()] : [])),
  );
  const step = Math.ceil((times.size * labelSize) / Math.max(length, 1));
  if (step <= 1) return undefined;
  return [...times]
    .sort((a, b) => a - b)
    .filter((_, index) => index % step === 0)
    .map((time) => new Date(time));
}

/**
 * Set margins, tick rotation and a truncating tick format from the rows the
 * mark received. Returns the category ticks so the rendered labels that were
 * truncated can carry their full text as a tooltip.
 */
function applyDataAwareLayout(
  instance: PlotSurface,
  type: VisualizationType,
  config: ChartConfig,
  measure: MeasureText,
  fontSize: number,
  marginLeft = estimateMeasureAxisMargin(instance, type, config, measure),
): CategoryTick[] | undefined {
  const set: SetAttribute = (name, value) => instance.setAttribute(name, value);
  set("marginLeft", marginLeft);
  // A line over date values reads as time even without a declared xType.
  if (type === "line" || type === "areaY") {
    const dates = instance.column("x");
    if (isDateColumn(dates)) set("xLabel", null);
    const width = Number(instance.getAttribute("width")) || 640;
    const marginRight = Number(instance.getAttribute("marginRight")) || 0;
    set("xTicks", monthTicks(dates, width - marginLeft - marginRight));
  }
  if (type !== "barX" && type !== "barY") return undefined;
  const dates = instance.column(type === "barX" ? "y" : "x");
  if (isDateColumn(dates)) {
    if (type === "barX") {
      const height = Number(instance.getAttribute("height")) || 400;
      set("yTicks", barDateTicks(dates, height, DATE_TICK_HEIGHT));
    } else {
      const width = Number(instance.getAttribute("width")) || 640;
      set("xTicks", barDateTicks(dates, width - marginLeft, MONTH_TICK_WIDTH));
      // Plot puts the month or year on a second line under the first label.
      set("marginBottom", BASE_MARGIN_BOTTOM + DATE_TICK_HEIGHT);
    }
    return undefined;
  }
  return applyCategoryAxisLayout(
    instance,
    type,
    config,
    marginLeft,
    measure,
    fontSize,
    set,
  );
}

/** Give each truncated tick label its own category's full text as a tooltip. */
export function titleTruncatedTicks(
  root: Element,
  axis: "x" | "y",
  ticks: readonly CategoryTick[],
) {
  // Plot may emit an empty <text> node for a blank category or omit it; match
  // against the full formatted list first, then fall back to non-empty ticks.
  const allTicks = ticks.filter((tick): tick is CategoryTick => Boolean(tick));
  const nonEmptyTicks = allTicks.filter((tick) => tick.short !== "");
  const texts = root.querySelectorAll(
    `[aria-label="${axis}-axis tick label"] text`,
  );
  let matched: readonly CategoryTick[] | null = null;
  if (texts.length === allTicks.length) {
    matched = allTicks;
  } else if (texts.length === nonEmptyTicks.length) {
    matched = nonEmptyTicks;
  }
  if (!matched) return;
  texts.forEach((text, index) => {
    const tick = matched[index]!;
    text.querySelector("title")?.remove();
    if (tick.short === tick.full || text.textContent !== tick.short) return;
    const title = document.createElementNS(
      "http://www.w3.org/2000/svg",
      "title",
    );
    title.textContent = tick.full;
    text.appendChild(title);
  });
}

function fitLegend(
  plot: HTMLElement,
  config: ChartConfig,
  instance: PlotSurface,
): boolean {
  // Both swatches and labeled color ramps can exceed the initial reservation.
  const legend = plot.querySelector<HTMLElement>(":scope > .legend");
  if (legend && typeof config.height === "number" && legend.clientHeight) {
    legend.style.removeProperty("max-height");
    legend.removeAttribute("data-overflow");
    const natural = Math.max(COLOR_LEGEND_HEIGHT, legend.scrollHeight);
    const minimum = Math.min(160, Math.floor(config.height * 0.65));
    const reserved = Math.min(
      natural,
      Math.max(COLOR_LEGEND_HEIGHT, config.height - minimum),
    );
    // Base this on intrinsic content, not overflow after grid expansion,
    // so a resize cannot alternate between growing and shrinking.
    const swatches = legend.querySelector(":scope > div > span");
    config.onMinimumHeight?.(
      swatches && natural > COLOR_LEGEND_HEIGHT ? natural + 160 : 0,
    );
    legend.style.maxHeight = reserved + "px";
    legend.toggleAttribute("data-overflow", natural > reserved);
    if (natural > reserved) {
      legend.tabIndex = 0;
      legend.setAttribute("role", "region");
      legend.setAttribute("aria-label", "Legend");
    } else {
      legend.removeAttribute("tabindex");
      legend.removeAttribute("role");
      legend.removeAttribute("aria-label");
    }
    const height = Math.max(1, config.height - reserved);
    return instance.setAttribute("height", height);
  } else if (!legend) config.onMinimumHeight?.(0);
  return false;
}

/**
 * Wrap the plot's render so every render (initial data and later updates)
 * lays out its axes from the rows it is about to draw.
 */
export function installDataAwareLayout(
  instance: PlotSurface,
  type: VisualizationType,
  config: ChartConfig,
  container: HTMLElement,
) {
  const plot = instance.element;
  const fontSize = config.theme?.fontSize ?? 12;
  const family =
    config.theme?.fontFamily ??
    (getComputedStyle(container).fontFamily || "sans-serif");
  const measure = createTextMeasurer(`${fontSize}px ${family}`, fontSize);
  const render = instance.render.bind(instance);
  const renderWithLayout = async (marginLeft?: number) => {
    const ticks = applyDataAwareLayout(
      instance,
      type,
      config,
      measure,
      fontSize,
      marginLeft,
    );
    await render();
    return ticks;
  };
  instance.render = async () => {
    let ticks = await renderWithLayout();
    if (fitLegend(plot, config, instance)) ticks = await renderWithLayout();

    // Plot chooses tick precision and grouping after the domain is known.
    // Correct the estimate against the actual glyphs, including negative signs.
    const svg = plot.querySelector(":scope > svg");
    const left = svg?.getBoundingClientRect().left ?? 0;
    let extra = 0;
    if (type !== "barX" && svg?.clientWidth) {
      for (const tick of plot.querySelectorAll(
        '[aria-label="y-axis tick label"] text',
      )) {
        extra = Math.max(extra, left + 4 - tick.getBoundingClientRect().left);
      }
    }
    if (extra > 0 && svg) {
      const margin = Number(instance.getAttribute("marginLeft"));
      const corrected = Math.min(
        measureMarginCap(svg.clientWidth),
        margin + Math.ceil(extra),
      );
      if (corrected > margin) ticks = await renderWithLayout(corrected);
    }

    for (const item of plot.querySelectorAll<HTMLElement>(".legend span")) {
      item.title = item.textContent ?? "";
    }
    if (ticks) {
      titleTruncatedTicks(instance.element, type === "barX" ? "y" : "x", ticks);
    }
  };
}
