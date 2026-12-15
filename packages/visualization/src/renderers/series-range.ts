import { isSeriesHex, type VisualizationEncoding } from "@dashframe/types";

// Plot calls the range with its actual ordinal domain. Quantitative scales
// consume the range as an iterable instead, so retain the original palette.
export function seriesRange(
  palette: string[],
  entries: VisualizationEncoding["seriesColors"],
  ascendingDomain?: unknown[],
) {
  if (!entries?.length && !ascendingDomain) return palette;
  // A reordered legend changes Plot's domain, but not each category's palette slot.
  const slots = new Map(ascendingDomain?.map((value, index) => [value, index]));
  const colors = new Map(entries?.map(({ value, color }) => [value, color]));
  const ordinal = (domain: unknown[]) =>
    domain.map((value, index) => {
      const fallback = palette[(slots.get(value) ?? index) % palette.length]!;
      if (value == null) return fallback;
      const color = colors.get(
        String(value instanceof Date ? value.getTime() : value),
      );
      if (!color) return fallback;
      if (isSeriesHex(color)) return color;
      if (color === "neutral") return "var(--dashframe-series-neutral)";
      const slot = Number(color.at(-1));
      return color.startsWith("soft")
        ? `var(--dashframe-soft-${slot})`
        : (palette[slot - 1] ?? fallback);
    });
  return Object.assign(ordinal, { [Symbol.iterator]: () => palette.values() });
}
