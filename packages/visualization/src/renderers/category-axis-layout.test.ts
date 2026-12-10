import { describe, expect, it } from "vite-plus/test";
import {
  layoutHorizontalCategoryAxis,
  layoutVerticalCategoryAxis,
  truncateToWidth,
} from "./category-axis-layout";

// A fixed 7px-per-character font keeps the layout arithmetic readable.
const measure = (text: string) => text.length * 7;

describe("truncateToWidth", () => {
  it.each([
    ["Marketplace", 77, "Marketplace"],
    ["Marketplace", 76, "Marketpla…"],
    ["Enterprise Plan", 49, "Enterp…"],
    ["Enterprise Plan", 3, "…"],
  ])("fits %s into %ipx as %s", (label, width, expected) => {
    const result = truncateToWidth(label, width, measure);
    expect(result).toBe(expected);
    if (result !== "…") expect(measure(result)).toBeLessThanOrEqual(width);
  });
});

describe("layoutHorizontalCategoryAxis", () => {
  it("sizes the margin to the longest label instead of clipping it", () => {
    const layout = layoutHorizontalCategoryAxis(
      ["Direct", "Marketplace"],
      640,
      measure,
    );
    expect(layout.labelBudget).toBeGreaterThanOrEqual(measure("Marketplace"));
    expect(layout.margin).toBe(measure("Marketplace") + 12);
  });

  it("caps the margin at 40% of the width and truncates past it", () => {
    const layout = layoutHorizontalCategoryAxis(["x".repeat(80)], 300, measure);
    expect(layout.margin).toBe(120);
    expect(layout.labelBudget).toBeLessThan(measure("x".repeat(80)));
  });

  it("thins dense horizontal bar labels when rows pack tighter than text height", () => {
    const values = Array.from({ length: 12 }, (_, i) => `Channel ${i}`);
    const layout = layoutHorizontalCategoryAxis(values, 420, measure, {
      values,
      innerHeight: 56,
      fontSize: 12,
    });
    expect(layout.ticks).toBeDefined();
    expect(layout.ticks!.length).toBeGreaterThan(0);
    expect(layout.ticks!.length).toBeLessThan(values.length);
  });
});

describe("layoutVerticalCategoryAxis", () => {
  const products = [
    "Analytics Add-on",
    "Enterprise Plan",
    "Starter Plan",
    "Support",
  ];
  const layout = (labels: string[], innerWidth: number) =>
    layoutVerticalCategoryAxis(labels, labels, {
      innerWidth,
      height: 320,
      fontSize: 12,
      baseMargin: 28,
      measure,
    });

  it("keeps labels level when every label fits its band", () => {
    const result = layout(products, 600);
    expect(result).toMatchObject({ rotate: 0, margin: 28 });
    expect(result.labelBudget).toBeGreaterThanOrEqual(
      measure("Analytics Add-on"),
    );
  });

  it("truncates labels to their band before neighbours can touch", () => {
    const result = layout(products, 380);
    const step = 380 / (products.length + 0.1);
    expect(result.rotate).toBe(0);
    expect(result.labelBudget).toBeLessThan(step);
  });

  it("rotates when truncation would leave too little text", () => {
    const labels = Array.from({ length: 12 }, (_, i) => `Product ${i}`);
    const result = layout(labels, 420);
    expect(result.rotate).toBe(-30);
    // Room below the axis for the rotated label's vertical extent.
    expect(result.margin).toBeGreaterThanOrEqual(result.labelBudget * 0.5);
    expect(result.ticks).toBeUndefined();
  });

  it("keeps the marks real height on a short chart instead of rotating", () => {
    // A 110px tile with a legend leaves a 74px SVG below a 24px top margin.
    const labels = Array.from({ length: 12 }, (_, i) => `Long product ${i}`);
    for (const titleHeight of [0, 16]) {
      const result = layoutVerticalCategoryAxis(labels, labels, {
        innerWidth: 420,
        height: 74,
        marginTop: 24,
        fontSize: 12,
        baseMargin: 28,
        titleHeight,
        measure,
      });
      expect(74 - 24 - result.margin).toBeGreaterThanOrEqual(24);
      expect(result.title).toBe(false);
      // Level labels thinned so each shown label keeps a readable prefix.
      expect(result.rotate).toBe(0);
      expect(result.labelBudget).toBeGreaterThanOrEqual(measure("Abcde…"));
    }
  });

  it("adds the title line under the ticks when the chart has room", () => {
    const result = layoutVerticalCategoryAxis(products, products, {
      innerWidth: 600,
      height: 320,
      marginTop: 24,
      fontSize: 12,
      baseMargin: 28,
      titleHeight: 16,
      measure,
    });
    expect(result).toMatchObject({ margin: 44, title: true });
  });

  it("reserves the title line before sizing rotated ticks on a compact vertical bar chart", () => {
    const labels = [
      "Analytics Add-on",
      "Enterprise Plan",
      "Professional Services",
      "Starter Plan",
      "Support Contract",
      "Team Seats",
    ];
    const result = layoutVerticalCategoryAxis(labels, labels, {
      innerWidth: 360,
      height: 160,
      marginTop: 24,
      fontSize: 12,
      baseMargin: 28,
      titleHeight: 16,
      measure,
    });
    expect(result.title).toBe(true);
    expect(result.rotate).toBe(-30);
    expect(160 - 24 - result.margin).toBeGreaterThanOrEqual(48);
  });

  it("labels every k-th band when even vertical labels would overlap", () => {
    const labels = Array.from({ length: 80 }, (_, i) => `Day ${i}`);
    const result = layout(labels, 400);
    expect(result.rotate).toBe(-90);
    const ticks = result.ticks ?? [];
    expect(ticks.length).toBeGreaterThan(0);
    // Each labelled band gets at least one line height of horizontal room.
    expect(
      (400 / labels.length) * (labels.length / ticks.length),
    ).toBeGreaterThanOrEqual(15);
  });
});
