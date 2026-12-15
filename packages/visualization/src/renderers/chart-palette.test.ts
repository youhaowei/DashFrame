// @vitest-environment node
import { seriesRange } from "./series-range";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";

// Surfaces a chart sits on, from the stdui tokens: light page `--neutral-bg`
// oklch(1 0 0) and report tile `--neutral-bg-subtle` oklch(0.98 0 0); dark
// page oklch(0.145 0 0) and tile oklch(0.18 0 0).
const SURFACES = {
  light: ["#ffffff", "#f8f8f8"],
  dark: ["#0a0a0a", "#121212"],
};

const css = readFileSync(
  new URL("./chart-styles.css", import.meta.url),
  "utf8",
);

function seriesColors(selector: string): string[] {
  const block = new RegExp(
    `${selector.replace(".", "\\.")} \\{([^}]*)\\}`,
  ).exec(css)?.[1];
  return [
    ...(block ?? "").matchAll(/--dashframe-series-\d+: (#[0-9a-f]{6});/g),
  ].map((match) => match[1]!);
}

function linearRGB(hex: string) {
  return [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
}
function lightness(hex: string) {
  const [r = 0, g = 0, b = 0] = linearRGB(hex);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
}
function luminance(hex: string) {
  const [r, g, b] = linearRGB(hex);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

describe("series palette", () => {
  it.each([
    [":root", SURFACES.light],
    [".dark", SURFACES.dark],
  ])("holds 3.1:1 against every %s surface", (selector, surfaces) => {
    const colors = seriesColors(selector);
    expect(colors).toHaveLength(8);
    expect(seriesRange(colors, undefined)).toBe(colors);
    expect(seriesRange(colors, [])).toBe(colors);
    const range = seriesRange(colors, [
      { value: "A", color: "solid-3" },
      { value: "C", color: "soft-3" },
      { value: "D", color: "neutral" },
    ]);
    if (typeof range !== "function") throw new Error("missing ordinal range");
    expect([...range]).toEqual(colors);
    expect(range(["A", "B", "C", "D", "E", "F", "G", "H", "I"])).toEqual([
      colors[2],
      colors[1],
      "var(--dashframe-soft-3)",
      "var(--dashframe-series-neutral)",
      ...colors.slice(4),
      colors[0],
    ]);
    for (const [i, edge] of colors.entries()) {
      const slot = i + 1;
      expect(css).toContain(
        `[fill="var(--dashframe-soft-${slot})"] {\n  stroke: var(--dashframe-series-${slot});`,
      );
      for (const surface of surfaces)
        expect(contrast(edge, surface)).toBeGreaterThanOrEqual(3);
    }
    for (const color of colors)
      for (const surface of surfaces)
        expect(
          contrast(color, surface),
          `${color} on ${surface}`,
        ).toBeGreaterThanOrEqual(3.1);
  });
  it.each([
    [":root", SURFACES.light],
    [".dark", SURFACES.dark],
  ])("keeps tones distinct and above 3:1 on %s", (selector, surfaces) => {
    const colors = seriesColors(selector);
    const theme = css.split(selector + " {")[1]!.split("}")[0]!;
    for (const slot of [1, 2, 3, 4, 5, 6, 7, 8] as const) {
      let previous = 0;
      for (const level of [1, 2, 3, 4] as const) {
        const color = `tone-${slot}-${level}` as const;
        const tones = seriesRange(colors, [{ value: "A", color }]);
        if (typeof tones !== "function") throw new Error("missing range");
        expect(tones(["A"])).toEqual([`var(--dashframe-${color})`]);
        const hex = theme.match(
          new RegExp(`--dashframe-${color}: (#[0-9a-f]{6});`),
        )![1]!;
        expect(lightness(hex) - previous).toBeGreaterThanOrEqual(0.09);
        previous = lightness(hex);
        for (const surface of surfaces)
          expect(contrast(hex, surface)).toBeGreaterThanOrEqual(3);
      }
    }
  });
});
