import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { Plot } from "@observablehq/plot";
import type { ChartConfig } from "../chart-renderers";
import { MAX_BAR_THICKNESS } from "./bar-marks";
import { createPlotRenderer } from "./plot-renderer";

type Row = {
  category: string | Date;
  value: number | null;
  series?: string | null;
};
type ChartType = "barY" | "barX" | "line" | "areaY" | "dot";
const cleanups: Array<() => void> = [];

afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

async function renderChart(
  rows: Row[],
  type: ChartType,
  config: Partial<ChartConfig> = {},
) {
  // The SQL is covered against DuckDB; here the rows are already fetched.
  const renderer = createPlotRenderer(async ({ encoding }) => ({
    length: rows.length,
    columns: Object.fromEntries(
      (["x", "y", "color"] as const)
        .filter((channel) => encoding[channel])
        .map((channel) => [
          channel,
          rows.map((row) => row[encoding[channel] as keyof Row]),
        ]),
    ),
  }));
  const container = document.createElement("div");
  document.body.appendChild(container);
  cleanups.push(
    renderer.render(container, type, {
      tableName: "fixture",
      width: 640,
      height: 360,
      encoding:
        type === "barX"
          ? { x: "value", y: "category" }
          : { x: "category", y: "value" },
      ...config,
    }),
  );
  await vi.waitFor(() => expect(container.querySelector("svg")).not.toBeNull());
  return container.querySelector("svg") as SVGSVGElement & Plot;
}

// Plot emits either rectangles or rounded paths. Read their actual extents;
// jsdom has no SVG getBBox implementation.
function bounds(node: Element) {
  if (node.tagName === "rect") {
    const x = Number(node.getAttribute("x"));
    const y = Number(node.getAttribute("y"));
    return {
      x,
      y,
      width: Number(node.getAttribute("width")),
      height: Number(node.getAttribute("height")),
    };
  }
  const xs: number[] = [];
  const ys: number[] = [];
  for (const match of (node.getAttribute("d") ?? "").matchAll(
    /([MLHVA])([^MLHVAZ]+)/g,
  )) {
    const coordinates = match[2]!.trim().split(/[ ,]+/).map(Number);
    if (match[1] === "H") xs.push(coordinates[0]!);
    else if (match[1] === "V") ys.push(coordinates[0]!);
    else {
      xs.push(coordinates.at(-2)!);
      ys.push(coordinates.at(-1)!);
    }
  }
  const x = Math.min(...xs),
    y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

const bars = (svg: SVGSVGElement) => [
  ...svg.querySelectorAll(
    '[aria-label="bar"] > path, [aria-label="bar"] > rect',
  ),
];

function expectStack(
  svg: SVGSVGElement & Plot,
  type: ChartType,
  stack: (string | null)[],
) {
  const horizontal = type === "barX";
  const scale = svg.scale("color")!;
  const metric = svg.scale(horizontal ? "x" : "y")!;
  const shapes =
    type === "areaY"
      ? [...svg.querySelectorAll('[aria-label="area"] path')]
      : bars(svg);

  for (const [index, series] of stack.entries()) {
    const segments = shapes.filter(
      (shape) => shape.getAttribute("fill") === scale.apply!(series),
    );
    expect(segments).toHaveLength(type === "areaY" ? 1 : 2);
    for (const segment of segments) {
      const box = bounds(segment);
      expect(horizontal ? box.x : box.y + box.height).toBeCloseTo(
        Number(metric.apply!(index)),
      );
      expect(horizontal ? box.x + box.width : box.y).toBeCloseTo(
        Number(metric.apply!(index + 1)),
      );
    }
  }
}

// jsdom has no canvas. Return the RGB pixel for the test palette.
function usePalette(palette: string[]) {
  const root = document.documentElement.style;
  palette.forEach((color, i) => {
    root.setProperty(`--chart-${i + 1}`, color);
    cleanups.push(() => root.removeProperty(`--chart-${i + 1}`));
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () =>
      ({
        fillStyle: "#000000",
        fillRect: () => {},
        getImageData(this: { fillStyle: string }) {
          return {
            data: this.fillStyle
              .slice(1)
              .match(/../g)!
              .map((hex) => parseInt(hex, 16)),
          };
        },
      }) as unknown as CanvasRenderingContext2D,
  );
}

it.each(["barY", "barX", "areaY"] as const)(
  "orders the %s legend and stacks from the baseline independently of row order",
  async (type) => {
    const input = ["B", null, "D", "A", "C"];
    const ascending = ["A", "B", "C", "D", null];
    const palette = ["#257de0", "#c14e03", "#008787", "#ab7300", "#da3472"];
    usePalette(palette);
    const rows = ["One", "Two"].flatMap((category) =>
      input.map((series) => ({ category, series, value: 1 })),
    );
    const horizontal = type === "barX";
    const axes = horizontal
      ? { x: "value", y: "category" }
      : { x: "category", y: "value" };
    for (const seriesOrder of [undefined, ["C", "missing", "D"]]) {
      const svg = await renderChart(rows, type, {
        encoding: { ...axes, color: "series", seriesOrder },
      });
      const scale = svg.scale("color")!;
      const expected = seriesOrder ? ["C", "D", "A", "B", null] : ascending;
      expect(scale.domain).toEqual(expected);
      expect(ascending.map((value) => scale.apply!(value))).toEqual(palette);
      expectStack(svg, type, expected);
    }
  },
);

describe.each(["barY", "barX"] as const)("%s chart defaults", (type) => {
  it("keeps ordinary zero-only bars available to Plot", async () => {
    const svg = await renderChart(
      [
        { category: "A", value: 0 },
        { category: "B", value: 0 },
      ],
      type,
    );
    const rectangles = bars(svg).map(bounds);
    expect(rectangles).toHaveLength(2);
    for (const rect of rectangles) {
      const length = type === "barX" ? rect.width : rect.height;
      expect(length).toBeLessThan(0.001);
    }
  });

  it("does not expand an all-NULL series into full-height bars", async () => {
    const svg = await renderChart(
      [
        { category: "A", value: null },
        { category: "B", value: null },
      ],
      type,
    );
    expect(bars(svg)).toHaveLength(0);
  });

  it("does not expand a zero bar beside a valid value", async () => {
    const svg = await renderChart(
      [
        { category: "Zero", value: 0 },
        { category: "Valid", value: 10 },
      ],
      type,
    );
    const lengths = bars(svg)
      .map(bounds)
      .map((rect) => (type === "barX" ? rect.width : rect.height))
      .sort((a, b) => a - b);
    expect(lengths).toHaveLength(2);
    expect(lengths[0]).toBeLessThan(0.001);
    expect(lengths[1]).toBeGreaterThan(0);
  });

  it.each([
    {
      name: "metric-descending results",
      rows: [
        { category: "Laptop", value: 420 },
        { category: "Keyboard", value: 150 },
        { category: "Mouse", value: 60 },
      ],
    },
    {
      name: "dimension-descending results",
      rows: [
        { category: "Mouse", value: 60 },
        { category: "Laptop", value: 420 },
        { category: "Keyboard", value: 150 },
      ],
    },
  ])("preserves $name on the category axis", async ({ rows }) => {
    const svg = await renderChart(rows, type);

    expect(svg.scale(type === "barX" ? "y" : "x")?.domain).toEqual(
      rows.map(({ category }) => category),
    );
  });

  it("keeps temporal categories in chronological order", async () => {
    const rows = [
      { category: "2026-03-01", value: 60 },
      { category: "2026-01-01", value: 420 },
      { category: "2026-02-01", value: 150 },
    ];
    const categoryAxis = type === "barX" ? "y" : "x";
    const svg = await renderChart(rows, type, {
      encoding:
        type === "barX"
          ? {
              x: "value",
              y: "category",
              yTransform: {
                type: "date",
                transform: { kind: "temporal", aggregation: "yearMonth" },
              },
            }
          : {
              x: "category",
              y: "value",
              xTransform: {
                type: "date",
                transform: { kind: "temporal", aggregation: "yearMonth" },
              },
            },
    });

    expect(svg.scale(categoryAxis)?.domain).toEqual([
      "2026-01-01",
      "2026-02-01",
      "2026-03-01",
    ]);
  });

  it("preserves result order for categorical date transforms", async () => {
    const rows = [
      { category: "March", value: 60 },
      { category: "January", value: 420 },
      { category: "February", value: 150 },
    ];
    const transform = {
      type: "date" as const,
      transform: {
        kind: "categorical" as const,
        groupBy: "monthName" as const,
      },
    };
    const svg = await renderChart(rows, type, {
      encoding:
        type === "barX"
          ? { x: "value", y: "category", yTransform: transform }
          : { x: "category", y: "value", xTransform: transform },
    });

    expect(svg.scale(type === "barX" ? "y" : "x")?.domain).toEqual(
      rows.map(({ category }) => category),
    );
  });

  it.each([1, 32])(
    "bounds %i categories at both card and full widths",
    async (count) => {
      const rows = Array.from({ length: count }, (_, i) => ({
        category: `Category ${i}`,
        value: 10,
      }));
      for (const width of [280, 900]) {
        const svg = await renderChart(rows, type, { width });
        const rectangles = bars(svg).map(bounds);
        expect(rectangles).toHaveLength(count);
        for (const rect of rectangles) {
          const thickness = type === "barX" ? rect.height : rect.width;
          expect(thickness).toBeGreaterThan(0);
          expect(thickness).toBeLessThanOrEqual(MAX_BAR_THICKNESS + 0.001);
          if (count <= 2) expect(thickness).toBeCloseTo(MAX_BAR_THICKNESS);
          expect(rect.x).toBeGreaterThanOrEqual(0);
          expect(rect.x + rect.width).toBeLessThanOrEqual(width);
        }
        const positions = rectangles
          .map((rect) => (type === "barX" ? rect.y : rect.x))
          .sort((a, b) => a - b);
        expect(new Set(positions).size).toBe(count);
      }
    },
  );

  it("preserves zero baselines and negative lengths, rounding only the outer end", async () => {
    const svg = await renderChart(
      [
        { category: "Loss", value: -10 },
        { category: "Gain", value: 20 },
      ],
      type,
    );
    const metric = svg.scale(type === "barX" ? "x" : "y")!;
    const zero = metric.apply!(0);
    const shapes = bars(svg);
    const rectangles = shapes.map(bounds);
    const lengths = rectangles
      .map((rect) => (type === "barX" ? rect.width : rect.height))
      .sort((a, b) => a - b);
    expect(lengths[1]! / lengths[0]!).toBeCloseTo(2);
    for (const rect of rectangles) {
      const start = type === "barX" ? rect.x : rect.y;
      const end = start + (type === "barX" ? rect.width : rect.height);
      expect(
        Math.min(Math.abs(start - zero), Math.abs(end - zero)),
      ).toBeLessThan(0.001);
    }
    // Each outer end has two curved corners; the two baseline corners are square.
    for (const shape of shapes) {
      expect(shape.getAttribute("d")?.match(/A3,3/g)).toHaveLength(2);
      expect(shape.getAttribute("d")?.match(/A0,0/g)).toHaveLength(2);
    }
  });

  it("keeps default slots and uses the same soft and custom paints on segments and swatches", async () => {
    usePalette(["#257de0", "#c14e03"]);
    const rows = [
      { category: "A", value: 10, series: "First" },
      { category: "A", value: 20, series: "Second" },
      { category: "A", value: 30, series: "Third" },
    ];
    const encoding =
      type === "barX"
        ? { x: "value", y: "category", color: "series" }
        : { x: "category", y: "value", color: "series" };
    const before = await renderChart(rows, type, { encoding });
    const after = await renderChart(rows, type, {
      encoding: {
        ...encoding,
        seriesColors: [
          { value: "First", color: "soft-2" },
          { value: "Third", color: "#ff6600" },
        ],
      },
    });

    expect(after.scale("color")!.apply!("Second")).toBe(
      before.scale("color")!.apply!("Second"),
    );
    for (const paint of ["var(--dashframe-soft-2)", "#ff6600"]) {
      expect(bars(after).map((node) => node.getAttribute("fill"))).toContain(
        paint,
      );
      expect(
        after
          .closest(".dashframe-chart")
          ?.querySelector(`.legend [fill="${paint}"]`),
      ).toBeTruthy();
    }
  });

  it("preserves stacked segment totals and color encoding", async () => {
    const svg = await renderChart(
      [
        { category: "A", value: 10, series: "First" },
        { category: "A", value: 20, series: "Second" },
      ],
      type,
      {
        encoding:
          type === "barX"
            ? { x: "value", y: "category", color: "series" }
            : { x: "category", y: "value", color: "series" },
      },
    );
    const shapes = bars(svg);
    expect(shapes).toHaveLength(2);
    expect(new Set(shapes.map((node) => node.getAttribute("fill"))).size).toBe(
      2,
    );
    const rectangles = shapes.map(bounds);
    const total = rectangles.reduce(
      (sum, rect) => sum + (type === "barX" ? rect.width : rect.height),
      0,
    );
    const metric = svg.scale(type === "barX" ? "x" : "y")!;
    expect(total).toBeCloseTo(Math.abs(metric.apply!(30) - metric.apply!(0)));
    expect(shapes.every((node) => node.tagName === "rect")).toBe(true);
  });
});

// Where Plot draws axis text: translate(x,y) on the text and its group.
function position(node: Element | null) {
  let x = 0;
  let y = 0;
  for (let el = node; el && el.tagName !== "svg"; el = el.parentElement) {
    const match = /translate\(([-\d.]+),\s*([-\d.]+)\)/.exec(
      el.getAttribute("transform") ?? "",
    );
    if (match) {
      x += Number(match[1]);
      y += Number(match[2]);
    }
    x += length(el.getAttribute("x"));
    y += length(el.getAttribute("y"));
  }
  return { x, y };
}

// Plot offsets tick text by "0.71em"; the charts here use a 12px font.
function length(value: string | null) {
  if (!value) return 0;
  return parseFloat(value) * (value.endsWith("em") ? 12 : 1);
}

const tickTexts = (svg: SVGSVGElement, axis: "x" | "y") => [
  ...svg.querySelectorAll(`[aria-label="${axis}-axis tick label"] text`),
];

it("formats measure axes as report tables do, and leaves categories alone", async () => {
  const dot = await renderChart(
    [
      { category: 1000 as unknown as string, value: 0.25 },
      { category: 2000 as unknown as string, value: 0.5 },
    ],
    "dot",
    {
      measureFormats: {
        category: { style: "currency", currency: "EUR", decimals: 2 },
        value: { style: "percent", decimals: 1 },
      },
    },
  );
  const text = (svg: SVGSVGElement, axis: "x" | "y") =>
    tickTexts(svg, axis).map((tick) => tick.textContent);
  expect(text(dot, "x")).toContain("€2,000.00");
  expect(text(dot, "y")).toContain("50.0%");

  const bar = await renderChart([{ category: "Chile", value: 4000 }], "barX", {
    encoding: { x: "value", y: "category", valueLabels: "hide" },
    measureFormats: {
      value: { style: "currency", currency: "USD", decimals: 0 },
    },
  });
  expect(text(bar, "x")).toContain("$4,000");
  expect(text(bar, "y")).toEqual(["Chile"]);
});

it.each([
  ["barY", "x", false],
  ["barY", "x", true],
  ["barX", "y", false],
  ["barX", "y", true],
] as const)(
  "gives each date its own %s band on %s (preview: %s)",
  async (type, axis, preview) => {
    const svg = await renderChart(
      [
        { category: new Date("2026-01-01"), value: 1 },
        { category: new Date("2026-02-01"), value: 2 },
      ],
      type,
      { preview },
    );
    expect(svg.scale(axis)!.type).toBe("band");
  },
);

it("fits horizontal-bar category labels and keeps each full label", async () => {
  const rows = [
    { category: "Marketplace", value: 40 },
    { category: "Direct", value: 30 },
    {
      category: "A partner channel name far longer than any axis can hold",
      value: 10,
    },
  ];
  const svg = await renderChart(rows, "barX", {
    width: 480,
    title: "Revenue by channel",
    encoding: {
      x: "value",
      y: "category",
      xLabel: "Revenue",
      yLabel: "channel",
    },
  });
  const ticks = tickTexts(svg, "y");
  const labels = ticks.map((text) => text.firstChild?.textContent);
  expect(labels.slice(0, 2)).toEqual(["Marketplace", "Direct"]);
  // The long label is shortened to the 40% cap and keeps its full text.
  expect(labels[2]).toMatch(/…$/);
  expect(ticks[2]!.querySelector("title")?.textContent).toBe(rows[2]!.category);
  const marginLeft = Math.min(...bars(svg).map((rect) => bounds(rect).x));
  expect(marginLeft).toBeLessThanOrEqual(480 * 0.4 + 0.001);
  expect(marginLeft).toBeGreaterThan(12 + "Marketplace".length * 12 * 0.6);
  // "Revenue by channel" already names the category field.
  expect(svg.querySelector('[aria-label="y-axis label"]')).toBeNull();
  expect(svg.querySelector('[aria-label="x-axis label"]')?.textContent).toBe(
    "Revenue",
  );
});

it("titles each truncated tick with its own category when prefixes collide, even alongside a blank category", async () => {
  const rows = [
    { category: "", value: 10 },
    { category: "Enterprise Plan Alpha Annual", value: 40 },
    { category: "Enterprise Plan Beta Annual", value: 30 },
  ];
  for (const type of ["barX", "barY"] as const) {
    const svg = await renderChart(rows, type, { width: 200 });
    const ticks = tickTexts(svg, type === "barX" ? "y" : "x");
    const nonBlank = ticks.filter((text) => text.firstChild?.textContent);
    expect(nonBlank).toHaveLength(2);
    expect(nonBlank[0]!.firstChild?.textContent).toMatch(/…$/);
    expect(
      nonBlank.map((text) => text.querySelector("title")?.textContent),
    ).toEqual(["Enterprise Plan Alpha Annual", "Enterprise Plan Beta Annual"]);
  }
});

describe("category axis titles", () => {
  const rows = [
    { category: "Laptop", value: 420 },
    { category: "Keyboard", value: 150 },
  ];

  it("keeps the horizontal-bar category title level above the ticks", async () => {
    const svg = await renderChart(rows, "barX", {
      title: "Q4 review",
      encoding: { x: "value", y: "category", yLabel: "Product" },
    });
    const label = svg.querySelector('[aria-label="y-axis label"] text');
    expect(label?.textContent).toBe("Product");
    // Level, not rotated into the tick column, and clear of the first tick.
    expect(label?.closest("[transform*=rotate]")).toBeNull();
    const labelY = position(label).y;
    const firstTickY = Math.min(
      ...tickTexts(svg, "y").map((text) => position(text).y),
    );
    expect(labelY + 12).toBeLessThan(firstTickY);
  });

  it.each([
    ["Q4 review", "Product"],
    ["Revenue by product", null],
  ])("titles a vertical-bar category axis for %s", async (title, expected) => {
    const svg = await renderChart(rows, "barY", {
      title,
      encoding: { x: "category", y: "value", xLabel: "Product" },
    });
    const label = svg.querySelector('[aria-label="x-axis label"] text');
    expect(label?.textContent ?? null).toBe(expected);
    if (label) {
      const labelY = position(label).y;
      for (const tick of tickTexts(svg, "x")) {
        expect(position(tick).y + 12).toBeLessThan(labelY);
      }
      expect(labelY).toBeLessThanOrEqual(360);
    }
  });

  it.each([
    [undefined, "Units"],
    ["quantitative" as const, "Units"],
    ["temporal" as const, null],
  ])("titles a line x axis of type %s", async (xType, expected) => {
    const svg = await renderChart(
      [
        { category: 1 as unknown as string, value: 10 },
        { category: 2 as unknown as string, value: 20 },
      ],
      "line",
      {
        title: "Units vs revenue",
        encoding: { x: "category", y: "value", xLabel: "Units", xType },
      },
    );
    expect(
      svg.querySelector('[aria-label="x-axis label"]')?.textContent ?? null,
    ).toBe(expected);
  });
});

it("keeps marks tall when rotated labels meet a short chart with a legend", async () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({
    category: `Long product name ${i}`,
    value: 10 + i,
    series: i % 2 ? "Direct" : "Partner",
  }));
  const svg = await renderChart(rows, "barY", {
    height: 110,
    title: "Q4 review",
    encoding: { x: "category", y: "value", color: "series", xLabel: "Product" },
  });
  expect(Number(svg.getAttribute("height"))).toBe(74);
  const [bottom, top] = svg.scale("y")!.range as [number, number];
  expect(bottom - top).toBeGreaterThanOrEqual(24);
  expect(bars(svg).some((bar) => bounds(bar).height > 0)).toBe(true);
});

it("keeps previews axis-free and honors typography theme overrides", async () => {
  const rows = [
    { category: "A", value: 10 },
    { category: "B", value: 20 },
  ];
  const full = await renderChart(rows, "barY", {
    theme: {
      fontFamily: "serif",
      fontSize: 15,
      textColor: "navy",
      borderColor: "silver",
    },
  });
  expect(full.style.fontFamily).toBe("serif");
  expect(full.style.fontSize).toBe("15px");
  expect(full.style.color).toBe("navy");
  expect(
    full.parentElement!.style.getPropertyValue("--dashframe-chart-grid"),
  ).toBe("silver");
  expect(full.textContent).not.toMatch(/[↑→]/);
  const preview = await renderChart(rows, "barY", { preview: true });
  expect(
    preview.querySelector('[aria-label*="axis"], [aria-label*="grid"]'),
  ).toBeNull();
  expect(preview.style.fontSize).toBe("12px");
});

it.each(["line", "areaY", "dot"] as const)(
  "renders exact custom %s paint and legend swatch",
  async (type) => {
    usePalette(["#257de0", "#c14e03", "#008787"]);
    const svg = await renderChart(
      ["First", "Second", null].flatMap((series) =>
        ["A", "B"].map((category, i) => ({ category, value: i + 1, series })),
      ),
      type,
      {
        encoding: {
          x: "category",
          y: "value",
          color: "series",
          seriesColors: [{ value: "First", color: "#ff6600" }],
          seriesOrder: ["Second", "Missing"],
        },
      },
    );
    expect(svg.scale("color")!.domain).toEqual(["Second", "First", null]);
    const attribute = type === "line" ? "stroke" : "fill";
    for (const paint of ["#ff6600", "#c14e03", "#008787"]) {
      expect(svg.querySelector(`[${attribute}="${paint}"]`)).not.toBeNull();
      expect(
        svg.parentElement!.querySelector(`.legend [fill="${paint}"]`),
      ).not.toBeNull();
    }
  },
);

it("fits grouped stacked ticks and reserves the full wrapped legend", async () => {
  // jsdom does not measure text or perform flex layout. Supply the glyph
  // width and wrapped height, leaving positions and sizing to Plot.
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(320);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(72);
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(72);
  vi.spyOn(SVGElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: SVGElement) {
      return this.tagName === "text"
        ? new DOMRect(position(this).x - 52, 0, 52, 12)
        : new DOMRect(0, 0, 320, 360);
    },
  );
  const svg = await renderChart(
    ["First", "Second", "Third", "Fourth"].map((series) => ({
      category: "A",
      value: 550,
      series,
    })),
    "barY",
    {
      width: 320,
      measureFormats: { value: { style: "number", decimals: 0 } },
      encoding: { x: "category", y: "value", color: "series" },
    },
  );
  const tick = tickTexts(svg, "y").find((node) => node.textContent === "2,000");
  expect(tick?.getBoundingClientRect().left).toBeGreaterThanOrEqual(0);
  expect(svg.getAttribute("height")).toBe("288");
});

it("thins horizontal categories to fit the space left by a scrolling legend", async () => {
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(220);
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(220);
  const rows = Array.from({ length: 16 }, (_, i) => ({
    category: "Product " + i,
    value: i + 1,
    series: "Series " + i,
  }));
  const svg = await renderChart(rows, "barX", {
    encoding: { x: "value", y: "category", color: "series" },
  });
  expect(svg.getAttribute("height")).toBe("160");
  const ticks = tickTexts(svg, "y");
  expect(ticks.length).toBeGreaterThan(1);
  expect(
    Math.abs(position(ticks[1]!).y - position(ticks[0]!).y),
  ).toBeGreaterThanOrEqual(12);
  const legend = svg.parentElement!.querySelector<HTMLElement>(".legend")!;
  expect(legend.tabIndex).toBe(0);
  expect(legend.getAttribute("aria-label")).toBe("Legend");
});

it("reserves the full labeled numeric color ramp without growing the embed", async () => {
  function rampHeight(this: Element) {
    return Number(this.querySelector("svg")?.getAttribute("height"));
  }
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(
    rampHeight,
  );
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(
    rampHeight,
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () => ({ fillRect() {} }) as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:,");
  const onMinimumHeight = vi.fn();
  const svg = await renderChart(
    [
      { category: "A", value: 1 },
      { category: "B", value: 10 },
    ],
    "dot",
    {
      encoding: {
        x: "category",
        y: "value",
        color: "value",
        colorLabel: "Sales",
        seriesOrder: ["10"],
      },
      onMinimumHeight,
    },
  );
  expect(svg.scale("color")!.domain).toEqual([1, 10]);
  const ramp = svg.parentElement!.querySelector(".legend > svg")!;
  expect(
    Number(svg.getAttribute("height")) + Number(ramp.getAttribute("height")),
  ).toBe(360);
  expect(onMinimumHeight).toHaveBeenLastCalledWith(0);
});

it("refits categories at the 30% measure margin cap and resets it on empty data", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(320);
  vi.spyOn(SVGElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: SVGElement) {
      return this.tagName === "text"
        ? new DOMRect(-200, 0, 240, 12)
        : new DOMRect(0, 0, 320, 360);
    },
  );
  const svg = await renderChart(
    ["Product1", "Product2", "Product3", "Product4"].map((category) => ({
      category,
      value: 10,
    })),
    "barY",
    {
      width: 320,
      encoding: { x: "category", y: "value", valueLabels: "hide" },
    },
  );
  expect(svg.scale("x")!.range![0]).toBe(96);
  expect(tickTexts(svg, "x")[0]!.querySelector("title")?.textContent).toBe(
    "Product1",
  );

  const empty = await renderChart([], "barY", { width: 320 });
  expect(empty.scale("x")!.range![0]).toBe(56);
});

it("labels both line series with their rendered colors and omits preview legends", async () => {
  const rows = [
    { category: "A", value: 10, series: "claude-opus-5-5" },
    { category: "B", value: 20, series: "claude-opus-5-5" },
    { category: "A", value: 5, series: "gpt-6.3-astra" },
    { category: "B", value: 15, series: "gpt-6.3-astra" },
  ];
  const encoding = { x: "category", y: "value", color: "series" };
  const svg = await renderChart(rows, "line", { encoding });
  const legend = svg.parentElement!.querySelector(".legend")!;
  expect(legend).not.toBeNull();
  const items = [...legend.querySelectorAll("span")];
  expect(items.map((item) => item.textContent)).toEqual([
    "claude-opus-5-5",
    "gpt-6.3-astra",
  ]);
  for (const item of items) {
    expect(item.title).toBe(item.textContent);
    expect(item.querySelector("svg")?.getAttribute("fill")).toBe(
      svg.scale("color")!.apply!(item.textContent),
    );
  }
  expect(svg.querySelectorAll('[aria-label="line"] path')).toHaveLength(2);
  expect(Number(svg.getAttribute("height")) + 36).toBe(360);
  expect(
    svg.querySelector('[aria-label="line"]')?.getAttribute("stroke-width"),
  ).toBe("2");
  const preview = await renderChart(rows, "line", { encoding, preview: true });
  expect(preview.parentElement!.querySelector(".legend")).toBeNull();
  expect(Number(preview.getAttribute("height"))).toBe(360);
});

it("renders an explicitly black accent without replacing it with gray", async () => {
  // jsdom has no canvas. Supply the black pixel that a real canvas returns;
  // the chart still goes through the installed Plot renderer.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () =>
      ({
        fillStyle: "#000000",
        fillRect: () => {},
        getImageData: () => ({ data: new Uint8ClampedArray([0, 0, 0, 255]) }),
      }) as unknown as CanvasRenderingContext2D,
  );
  const svg = await renderChart([{ category: "A", value: 10 }], "barY", {
    theme: { accentColor: "#000000" },
  });
  expect(svg.querySelector('[aria-label="bar"]')?.getAttribute("fill")).toBe(
    "#000000",
  );
});

it("preserves the left margin when a non-barX chart has nominal y values", async () => {
  const svg = await renderChart(
    [
      {
        category: 10 as unknown as string,
        value: "Enterprise" as unknown as number,
      },
      {
        category: 20 as unknown as string,
        value: "Starter" as unknown as number,
      },
    ],
    "dot",
  );
  const xRange = svg.scale("x")?.range as [number, number] | undefined;
  expect(xRange?.[0]).toBeGreaterThanOrEqual(56);
});

const markTexts = (svg: SVGSVGElement) =>
  [...svg.querySelectorAll('[aria-label="text"] text')].map(
    (node) => node.textContent,
  );

describe.each(["barY", "barX"] as const)("%s value labels", (type) => {
  const axis = type === "barX" ? "x" : "y";
  const encoding =
    type === "barX"
      ? { x: "value", y: "category" }
      : { x: "category", y: "value" };
  const measureFormats = {
    value: { style: "currency", currency: "USD", decimals: 0 },
  } as const;
  const rows = [
    { category: "A", value: 48_210 },
    { category: "B", value: -900 },
  ];

  it("replace the measure axis while every bar has room, unless hidden", async () => {
    const auto = await renderChart(rows, type, { encoding, measureFormats });
    expect(markTexts(auto)).toEqual(["$48.2K", "-$900"]);
    expect(tickTexts(auto, axis)).toHaveLength(0);

    const hidden = await renderChart(rows, type, {
      encoding: { ...encoding, valueLabels: "hide" },
    });
    expect(markTexts(hidden)).toEqual([]);
    expect(tickTexts(hidden, axis).length).toBeGreaterThan(0);
  });

  it("thin out and keep the axis when asked for on crowded bars", async () => {
    const many = Array.from({ length: 60 }, (_, i) => ({
      category: `Item ${i}`,
      value: 1000 + i,
    }));
    expect(markTexts(await renderChart(many, type, { encoding }))).toEqual([]);
    const shown = await renderChart(many, type, {
      encoding: { ...encoding, valueLabels: "show" },
    });
    expect(markTexts(shown).length).toBeGreaterThan(5);
    expect(markTexts(shown).length).toBeLessThan(60);
    expect(tickTexts(shown, axis).length).toBeGreaterThan(0);
  });

  it("label the bar of a missing category", async () => {
    const svg = await renderChart(
      [
        { category: "A", value: 1 },
        { category: null, value: 2 },
        { category: "C", value: 3 },
      ],
      type,
      { encoding },
    );
    expect(markTexts(svg)).toEqual(["1", "2", "3"]);
  });

  it("count the places without a bar when checking for room", async () => {
    const sparse = Array.from({ length: 40 }, (_, i) => ({
      category: `Item ${i}`,
      value: i < 6 ? 123_000 + i : null,
    }));
    const svg = await renderChart(sparse, type, { encoding });
    expect(markTexts(svg)).toEqual([]);
    expect(tickTexts(svg, axis).length).toBeGreaterThan(0);
  });

  it("show a stack's total only when asked", async () => {
    const stacked = [
      { category: "A", value: 10, series: "First" },
      { category: "A", value: 20, series: "Second" },
    ];
    const color = { ...encoding, color: "series" };
    expect(
      markTexts(await renderChart(stacked, type, { encoding: color })),
    ).toEqual([]);
    expect(
      markTexts(
        await renderChart(stacked, type, {
          encoding: { ...color, valueLabels: "show" },
        }),
      ),
    ).toEqual(["30"]);
  });
});

it("keeps the left margin for dates beside labelled bars", async () => {
  const rows = [
    { category: new Date("2026-01-01"), value: 1 },
    { category: new Date("2026-02-01"), value: 2 },
  ];
  const svg = await renderChart(rows, "barX", {
    encoding: { x: "value", y: "category" },
  });
  expect(markTexts(svg)).toEqual(["1", "2"]);
  expect(bounds(bars(svg)[0]!).x).toBeGreaterThan(50);
});

it("leaves room for the legend when thinning labels beside bars", async () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({
    category: `Item ${i}`,
    value: i + 1,
    series: "Only",
  }));
  const svg = await renderChart(rows, "barX", {
    height: 220,
    encoding: {
      x: "value",
      y: "category",
      color: "series",
      valueLabels: "show",
    },
  });
  expect(markTexts(svg)).toHaveLength(6);
});

describe("line names", () => {
  const encoding = { x: "category", y: "value", color: "series" };
  const lines = (ends: number[]) =>
    ends.flatMap((value, i) => [
      { category: new Date("2026-01-01"), value: i * 10, series: `S${i}` },
      { category: new Date("2026-02-01"), value, series: `S${i}` },
    ]);
  const legendOf = (svg: SVGSVGElement) =>
    svg.parentElement!.querySelector(".legend");

  it("replace the legend when each fits beside its line", async () => {
    const svg = await renderChart(lines([100, 0, 50]), "line", { encoding });
    expect(markTexts(svg)).toEqual(["S0", "S1", "S2"]);
    expect(legendOf(svg)).toBeNull();
  });

  it.each([
    ["the ends crowd together", lines([100, 100.1, 100.2, 100.3, 0]), {}],
    ["a line stops early", lines([100, 0]).slice(0, 3), {}],
    [
      "the last date has no values",
      [
        ...lines([100, 0]),
        ...["S0", "S1"].map((series) => ({
          category: new Date("2026-03-01"),
          value: null,
          series,
        })),
      ],
      {},
    ],
    ["the legend is asked for", lines([100, 0]), { legend: "show" as const }],
  ])("leave the legend when %s", async (_, rows, setting) => {
    const svg = await renderChart(rows, "line", {
      encoding: { ...encoding, ...setting },
    });
    expect(markTexts(svg)).toEqual([]);
    expect(legendOf(svg)).not.toBeNull();
  });
});

it("draws an area as a light fill with an edge, or solid when asked", async () => {
  const rows = [
    { category: "A", value: 1 },
    { category: "B", value: 2 },
  ];
  const encoding = { x: "category", y: "value" };
  const paths = (svg: SVGSVGElement, mark: string) =>
    svg.querySelectorAll(`[aria-label="${mark}"] path`).length;
  const soft = await renderChart(rows, "areaY", { encoding });
  expect([paths(soft, "area"), paths(soft, "line")]).toEqual([1, 1]);
  const solid = await renderChart(rows, "areaY", {
    encoding: { ...encoding, areaFill: "solid" },
  });
  expect([paths(solid, "area"), paths(solid, "line")]).toEqual([1, 0]);
});
