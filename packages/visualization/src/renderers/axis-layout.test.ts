import { describe, expect, it } from "vite-plus/test";
import { barDateTicks, monthTicks, widestMeasureTick } from "./axis-layout";

describe("widestMeasureTick", () => {
  it("sizes the axis from 150,000 values without overflowing the stack", () => {
    const values = Array.from({ length: 150_000 }, (_, i) => i - 1000);
    const measure = (text: string) => text.length;
    // Compact labels for the extremes: "-1K" and "149K".
    expect(widestMeasureTick(values, measure, undefined)).toBe(4);
  });
});

describe("monthTicks", () => {
  const month = (m: number) => new Date(Date.UTC(2024, m, 1));

  it("labels a short monthly series by its own months, in order", () => {
    expect(monthTicks([month(2), month(0), month(0), null], 600)).toEqual([
      month(0),
      month(2),
    ]);
  });

  it("leaves daily dates and months without room to Plot", () => {
    expect(
      monthTicks([month(0), new Date(Date.UTC(2024, 0, 8))], 600),
    ).toBeUndefined();
    expect(monthTicks([month(0), month(1), month(2)], 90)).toBeUndefined();
    // Two neighbours crowd once a distant month stretches the axis.
    expect(monthTicks([month(0), month(1), month(24)], 600)).toBeUndefined();
  });
});

describe("barDateTicks", () => {
  const week = (n: number) => new Date(Date.UTC(2024, 0, 1 + 7 * n));

  it("labels evenly spaced bars, and leaves the rest to Plot when all fit", () => {
    const weeks = Array.from({ length: 40 }, (_, n) => week(n));
    expect(barDateTicks(weeks, 480, 48)).toEqual(
      Array.from({ length: 10 }, (_, n) => week(n * 4)),
    );
    expect(barDateTicks(weeks.slice(0, 8), 480, 48)).toBeUndefined();
    expect(barDateTicks(["East", "West"], 10, 48)).toBeUndefined();
  });
});
