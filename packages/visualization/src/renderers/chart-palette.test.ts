// @vitest-environment node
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

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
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
    for (const color of colors)
      for (const surface of surfaces)
        expect(
          contrast(color, surface),
          `${color} on ${surface}`,
        ).toBeGreaterThanOrEqual(3.1);
  });
});
