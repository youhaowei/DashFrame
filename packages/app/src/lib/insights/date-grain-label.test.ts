import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { formatDateGrainLabel } from "./date-grain-label";

// A zone ahead of UTC shifts a zoneless midnight into the previous year if
// it is read as local time. Restore the zone for the other test files.
const originalTz = process.env.TZ;
beforeAll(() => {
  process.env.TZ = "Asia/Taipei";
});
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

describe("formatDateGrainLabel", () => {
  it.each([
    ["2025-01-01T00:00:00", "month", "Jan 2025"],
    ["2025-01-01 00:00:00", "year", "2025"],
    ["2025-01-01T00:00:00.000", "quarter", "2025 Q1"],
    ["2025-01-01", "month", "Jan 2025"],
    ["2025-01-01T00:00:00+08:00", "day", "Dec 31, 2024"],
  ] as const)("labels %s at %s grain as %s", (value, grain, label) => {
    expect(formatDateGrainLabel(value, grain)).toBe(label);
  });
});
