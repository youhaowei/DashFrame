import { describe, expect, it } from "vite-plus/test";
import {
  columnDecimalFormatter,
  formatCellValue,
  formatMetricValue,
} from "./cell-formatter";

describe("formatCellValue", () => {
  // ── date type ─────────────────────────────────────────────────────────────

  it("formats an epoch-millisecond number for date columns", () => {
    // 2024-01-18T00:00:00.000Z in epoch ms
    expect(formatCellValue(1705536000000, "date")).toBe("Jan 18, 2024");
  });

  it("returns — for null in a date column", () => {
    expect(formatCellValue(null, "date")).toBe("—");
  });

  it("returns — for an unparseable value in a date column", () => {
    expect(formatCellValue("not-a-date", "date")).toBe("—");
  });

  // ── non-date types (the critical guard: keys off type, not value) ──────────

  it("does NOT format a large number as a date when the column type is number", () => {
    // 1705536000000 looks like a date epoch, but the column type is number
    const result = formatCellValue(1705536000000, "number");
    expect(result).toBe("1705536000000");
    // Ensure it was NOT treated as a date
    expect(result).not.toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it.each([
    [42153.04999999998, "42153.05"],
    [1418.0600000000002, "1418.06"],
    [2025, "2025"],
    [-0.30000000000000004, "-0.3"],
  ])(
    "strips float noise from %s without regrouping integers",
    (value, text) => {
      expect(formatCellValue(value, "number")).toBe(text);
    },
  );

  it("serialises objects as JSON for unknown columns", () => {
    expect(formatCellValue({ a: 1 }, "unknown")).toBe('{"a":1}');
  });
});

describe("columnDecimalFormatter", () => {
  it("pads a column to its widest decimals, ignoring float noise", () => {
    const format = columnDecimalFormatter([12.5, 3.25, 100, null, 0.1 + 0.2]);
    expect([12.5, 3.25, 100, 0.30000000000000004].map(format!)).toEqual([
      "12.50",
      "3.25",
      "100.00",
      "0.30",
    ]);
    expect(format!(null)).toBe("—");
  });

  it("caps the decimals and leaves whole-number columns alone", () => {
    expect(columnDecimalFormatter([1.234567])!(2)).toBe("2.0000");
    expect(columnDecimalFormatter([1, 2025, null])).toBeUndefined();
  });

  it("keeps small nonzero magnitudes instead of padding them to zero", () => {
    const format = columnDecimalFormatter([1.2345, 1e-7, -1e-7, 0.00001]);
    expect(format!(1e-7)).toBe("1e-7");
    expect(format!(-1e-7)).toBe("-1e-7");
    expect(format!(0.00001)).toBe("0.00001");
    expect(format!(0)).toBe("0.0000");
    expect(format!(-0)).toBe("0.0000");
    // Float noise around a midpoint rounds from the normalized decimal value.
    expect(format!(1.2344499999999998)).toBe("1.2345");
  });
});

describe("formatMetricValue", () => {
  it.each([
    [28800, "number", "28,800"],
    [42153.04999999998, "number", "42,153.05"],
    [0.0012, "number", "0.0012"],
    [1e-7, "number", "1e-7"],
    [null, "number", "—"],
    [1705536000000, "date", "Jan 18, 2024"],
  ])("formats %s as a %s metric", (value, type, text) => {
    expect(formatMetricValue(value, type)).toBe(text);
  });
});
