import { isSeriesCategory, orderSeries } from "@dashframe/types";

/**
 * Convert any CSS color to hex format using Canvas API.
 * This works for lab, oklch, rgb, hsl, named colors, etc.
 *
 * @param color - CSS color string (e.g., "lab(57 64 89)", "oklch(0.6 0.2 41)", "steelblue")
 * @returns Hex color string (e.g., "#e97838") or fallback color
 */
export function colorToHex(color: string): string {
  // Create a canvas to use browser's color parsing
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d");

  if (!ctx) return "#6b7280"; // Fallback to gray-500

  // Set the color and draw a pixel
  ctx.fillStyle = color;

  ctx.fillRect(0, 0, 1, 1);

  // Get the pixel data (RGBA)
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;

  // Convert to hex
  return `#${[r, g, b].map((x) => (x ?? 0).toString(16).padStart(2, "0")).join("")}`;
}

const SERIES_COUNT = 8;

/**
 * Get the categorical series colors and convert them to hex.
 *
 * `chart-styles.css` defines one ordered palette (`--dashframe-series-*`) whose
 * hues keep the same order in light and dark themes, so a series keeps its
 * color when the theme changes. The shared `--chart-*` tokens are the fallback
 * when that stylesheet is absent.
 */
export function getChartColors(container: HTMLElement): string[] {
  const swatch = document.createElement("span");
  swatch.className = "dashframe-chart";
  swatch.hidden = true;
  container.appendChild(swatch);
  try {
    const computed = getComputedStyle(swatch);
    const series = Array.from({ length: SERIES_COUNT }, (_, i) =>
      computed.getPropertyValue(`--dashframe-series-${i + 1}`).trim(),
    ).filter(Boolean);
    if (series.length > 0) return series.map(colorToHex);
    const root = getComputedStyle(document.documentElement);
    return [1, 2, 3, 4, 5]
      .map((i) => root.getPropertyValue(`--chart-${i}`).trim())
      .filter(Boolean)
      .map(colorToHex);
  } finally {
    swatch.remove();
  }
}

export function orderedCategories(
  domain: unknown[] | undefined,
  order: string[],
) {
  const present = domain?.filter((value) => value != null);
  if (!present?.length || !present.every(isSeriesCategory)) return;
  const ordered = orderSeries(present, order, String);
  return domain?.some((value) => value == null) ? [...ordered, null] : ordered;
}

/** Distinct values from low to high, with a missing value last. */
export function ascendingDomain(values: unknown[]): unknown[] {
  const distinct = new Map<unknown, unknown>();
  for (const value of values)
    distinct.set(value instanceof Date ? value.getTime() : value, value);
  const present = [...distinct.values()].filter((value) => value != null);
  present.sort((a, b) => {
    if (a < b) return -1;
    return a > b ? 1 : 0;
  });
  return present.length < distinct.size ? [...present, null] : present;
}
