import { describe, expect, it } from "vite-plus/test";
import { formatNumeric } from "./format-numeric";

describe("formatNumeric", () => {
  it("strips IEEE-754 noise from SUM result (canonical bug case)", () => {
    // DuckDB SUM(amount) for 409.95 produces this raw float:
    expect(formatNumeric(409.95000000000005)).toBe("409.95");
  });

  it("leaves large integers exact (no toPrecision truncation)", () => {
    // COUNT(*) or financial IDs with > 10 significant digits must never be rounded
    expect(formatNumeric(12345678901)).toBe("12345678901");
    expect(formatNumeric(100000000011)).toBe("100000000011");
  });

  it.each([
    [42153.04999999998, "42153.05"],
    [0.1 + 0.2, "0.3"],
    [-0.30000000000000004, "-0.3"],
    [12.333333333333334, "12.3333333333333"],
  ])("strips binary-float noise from %s", (value, text) => {
    expect(formatNumeric(value)).toBe(text);
  });

  it.each([
    [0.123456789012345, "0.123456789012345"],
    [1.23456789e-7, "1.23456789e-7"],
    [1.23456789012345e-7, "1.23456789012345e-7"],
    [-0, "0"],
  ])("keeps every written digit of %s", (value, text) => {
    expect(formatNumeric(value)).toBe(text);
  });

  it("passes through non-finite values as strings", () => {
    expect(formatNumeric(Infinity)).toBe("Infinity");
    expect(formatNumeric(-Infinity)).toBe("-Infinity");
    expect(formatNumeric(NaN)).toBe("NaN");
  });
});
