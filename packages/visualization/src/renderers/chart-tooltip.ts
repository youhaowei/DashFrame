/** Shows the values under the pointer. */
import type * as Plot from "@observablehq/plot";
import type { ChartData } from "../chart-data";
import type { ChartConfig } from "../chart-renderers";
import { ascendingDomain, orderedCategories } from "./chart-colors";
import { columnText, valueText } from "./value-text";

type PlotType = "barY" | "barX" | "line" | "areaY" | "dot";
type DrawnPlot = ReturnType<typeof Plot.plot>;

const MAX_LINES = 10;
/** How close the pointer must be to a scatter point, in pixels. */
const POINT_REACH = 24;
const POINTER_GAP = 12;

interface TipLine {
  /** The series value; undefined on a chart without a color. */
  series?: unknown;
  label: string;
  value: number;
  text: string;
}

interface TipGroup {
  x: unknown;
  y: unknown;
  title: string;
  lines: TipLine[];
}

const keyOf = (value: unknown) =>
  value instanceof Date ? value.getTime() : value;

/** Adds up rows that draw into one bar or area segment. */
function addLine(lines: TipLine[], line: TipLine, stacks: boolean) {
  const same =
    stacks && lines.find(({ series }) => keyOf(series) === keyOf(line.series));
  if (same) same.value += line.value;
  else lines.push(line);
}

function axisOf({ encoding, measureFormats }: ChartConfig, axis: "x" | "y") {
  const column = encoding[axis];
  return {
    label: encoding[`${axis}Label`] ?? "",
    transform: encoding[`${axis}Transform`],
    format: column ? measureFormats?.[column] : undefined,
  };
}

/** What one row adds to the tip for its position. */
function lineWriter(
  { columns }: ChartData,
  config: ChartConfig,
  label: string,
) {
  const { color, size } = columns;
  const { encoding, measureFormats } = config;
  const writeSeries = columnText(color ?? []);
  const sizeFormat = encoding.size
    ? measureFormats?.[encoding.size]
    : undefined;
  return {
    value(index: number, raw: unknown): TipLine {
      const series = color?.[index];
      return {
        ...(color && { series }),
        label: color ? writeSeries(series) : label,
        value: Number(raw),
        // Numbers are written once the rows are added up.
        text: typeof raw === "number" ? "" : columnText([raw])(raw),
      };
    },
    size(index: number): TipLine[] {
      if (!size) return [];
      const value = Number(size[index]);
      return [
        {
          label: encoding.sizeLabel ?? "",
          value,
          text: valueText(value, sizeFormat),
        },
      ];
    },
  };
}

/** Lines read from high to low, a stack in the order it is built. */
function sortLines(
  groups: Iterable<TipGroup>,
  stacks: boolean,
  series: unknown[],
  seriesOrder: string[] | undefined,
) {
  const domain = ascendingDomain(series);
  const order = orderedCategories(domain, seriesOrder ?? []) ?? domain;
  const rank = new Map(order.map((value, i) => [keyOf(value), i]));
  const place = (line: TipLine) => rank.get(keyOf(line.series ?? null)) ?? 0;
  for (const { lines } of groups)
    if (!stacks || lines.length > MAX_LINES)
      lines.sort((a, b) => b.value - a.value);
    else lines.sort((a, b) => place(a) - place(b));
}

/** What each position along the chart, or each point, says on hover. */
export function tipGroups(
  type: PlotType,
  data: ChartData,
  config: ChartConfig,
): TipGroup[] {
  const { columns, length } = data;
  const [baseAxis, valueAxis] =
    type === "barX" ? (["y", "x"] as const) : (["x", "y"] as const);
  const isDot = type === "dot";
  const isBar = type === "barX" || type === "barY";
  const stacks = isBar || type === "areaY";
  const base = axisOf(config, baseAxis);
  const value = axisOf(config, valueAxis);
  const bases = columns[baseAxis] ?? [];
  const values = columns[valueAxis] ?? [];
  const writeBase = columnText(bases, base.transform, base.format);
  const write = lineWriter(data, config, value.label);

  const groups = new Map<unknown, TipGroup>();
  for (let index = 0; index < length; index++) {
    const at = bases[index];
    const raw = values[index];
    // A bar chart draws a bar for the missing category; no other mark does.
    if (at === undefined || (at === null && !isBar) || raw == null) continue;
    const key = isDot ? index : keyOf(at);
    let group = groups.get(key);
    if (!group) {
      const title = writeBase(at);
      group = {
        x: columns.x?.[index],
        y: columns.y?.[index],
        title: isDot ? `${base.label} ${title}`.trim() : title,
        lines: [],
      };
      groups.set(key, group);
    }
    addLine(group.lines, write.value(index, raw), stacks);
    group.lines.push(...write.size(index));
  }
  const result = [...groups.values()];
  for (const line of result.flatMap(({ lines }) => lines))
    line.text ||= valueText(line.value, value.format);
  if (!isDot)
    sortLines(result, stacks, columns.color ?? [], config.encoding.seriesOrder);
  return result;
}

function element(tag: string, className: string, text = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function fillTip(tip: HTMLElement, group: TipGroup, svg: DrawnPlot) {
  const color = svg.scale("color");
  tip.replaceChildren(element("div", "dashframe-chart-tip-title", group.title));
  for (const line of group.lines.slice(0, MAX_LINES)) {
    const row = element("div", "dashframe-chart-tip-row");
    if ("series" in line && color?.apply) {
      const swatch = element("span", "dashframe-chart-tip-swatch");
      swatch.style.background = String(color.apply(line.series));
      row.append(swatch);
    }
    row.append(
      element("span", "dashframe-chart-tip-label", line.label),
      element("span", "dashframe-chart-tip-value", line.text),
    );
    tip.append(row);
  }
  const more = group.lines.length - MAX_LINES;
  if (more > 0)
    tip.append(element("div", "dashframe-chart-tip-title", `and ${more} more`));
}

/** The middle of a value on a scale, in the plot's own pixels. */
function positionOn(svg: DrawnPlot, axis: "x" | "y") {
  const scale = svg.scale(axis);
  const half = (scale?.bandwidth ?? 0) / 2;
  return (value: unknown) => Number(scale?.apply?.(value)) + half;
}

/** A line down the plot at the position the tip describes. */
function showCursor(svg: DrawnPlot, x: number | undefined) {
  svg.querySelector(".dashframe-chart-cursor")?.remove();
  const range = Array.from(svg.scale("y")?.range ?? [], Number);
  if (x === undefined || range.length === 0) return;
  const cursor = document.createElementNS("http://www.w3.org/2000/svg", "line");
  cursor.setAttribute("class", "dashframe-chart-cursor");
  for (const [name, value] of [
    ["x1", x],
    ["x2", x],
    ["y1", Math.min(...range)],
    ["y2", Math.max(...range)],
  ] as const)
    cursor.setAttribute(name, String(value));
  svg.append(cursor);
}

function isDrawnPlot(node: Element | null): node is SVGSVGElement & DrawnPlot {
  return node instanceof SVGSVGElement && "scale" in node;
}

/** Returns a function that removes the tip. */
export function installTooltip(
  host: HTMLElement,
  type: PlotType,
  data: ChartData,
  config: ChartConfig,
): () => void {
  // On the page itself, so a small chart card can't cut it off.
  const tip = element("div", "dashframe-chart-tip");
  tip.hidden = true;
  let groups: TipGroup[] | undefined;
  let drawn: { svg: DrawnPlot; at: { x: number; y: number }[] } | undefined;
  const hasCursor = type === "line" || type === "areaY";

  const hide = () => {
    tip.hidden = true;
    if (drawn && hasCursor) showCursor(drawn.svg, undefined);
  };

  function nearest(svg: DrawnPlot, pointer: { x: number; y: number }) {
    groups ??= tipGroups(type, data, config);
    if (drawn?.svg !== svg) {
      const x = positionOn(svg, "x");
      const y = positionOn(svg, "y");
      drawn = {
        svg,
        at: groups.map((group) => ({ x: x(group.x), y: y(group.y) })),
      };
    }
    let best = -1;
    let distance = type === "dot" ? POINT_REACH : Infinity;
    drawn.at.forEach((at, index) => {
      const dx = Math.abs(at.x - pointer.x);
      const dy = Math.abs(at.y - pointer.y);
      let own = type === "barX" ? dy : dx;
      if (type === "dot") own = Math.hypot(dx, dy);
      if (own < distance) {
        distance = own;
        best = index;
      }
    });
    return best < 0 ? undefined : { group: groups[best]!, at: drawn.at[best]! };
  }

  function show(event: PointerEvent) {
    const svg = host.querySelector(":scope > svg");
    if (!isDrawnPlot(svg)) return hide();
    const box = svg.getBoundingClientRect();
    const isInside = event.target instanceof Node && svg.contains(event.target);
    if (!box.width || !isInside) return hide();
    const zoom = box.width / Number(svg.getAttribute("width"));
    const hit = nearest(svg, {
      x: (event.clientX - box.left) / zoom,
      y: (event.clientY - box.top) / zoom,
    });
    if (!hit) return hide();
    fillTip(tip, hit.group, svg);
    if (!tip.isConnected) document.body.append(tip);
    tip.hidden = false;
    if (hasCursor) showCursor(svg, hit.at.x);
    const anchor = hasCursor ? box.left + hit.at.x * zoom : event.clientX;
    const right = anchor + POINTER_GAP;
    const left =
      right + tip.offsetWidth > window.innerWidth
        ? anchor - POINTER_GAP - tip.offsetWidth
        : right;
    const top = Math.min(
      event.clientY + POINTER_GAP,
      window.innerHeight - tip.offsetHeight - 4,
    );
    tip.style.transform = `translate(${Math.max(4, left)}px, ${Math.max(4, top)}px)`;
  }

  host.addEventListener("pointermove", show, { passive: true });
  host.addEventListener("pointerdown", show, { passive: true });
  host.addEventListener("pointerleave", hide, { passive: true });
  // The tip stays where it was, so it would point at nothing after a scroll.
  window.addEventListener("scroll", hide, { passive: true, capture: true });
  return () => {
    window.removeEventListener("scroll", hide, { capture: true });
    tip.remove();
  };
}
