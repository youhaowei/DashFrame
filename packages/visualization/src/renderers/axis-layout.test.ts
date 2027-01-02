import { describe, expect, it } from "vite-plus/test";
import { widestMeasureTick } from "./axis-layout";

describe("widestMeasureTick", () => {
  it("sizes the axis from 150,000 values without overflowing the stack", () => {
    const values = Array.from({ length: 150_000 }, (_, i) => i - 1000);
    const measure = (text: string) => text.length;
    // Compact labels for the extremes: "-1K" and "149K".
    expect(widestMeasureTick(values, measure, undefined)).toBe(4);
  });
});
