import { describe, expect, it } from "vite-plus/test";
import { chartedRowCount } from "./tile-provenance";

describe("chartedRowCount", () => {
  const frame = {
    isReady: true,
    error: null,
    totalCount: 4,
    detailRowsOnly: false,
    hasRequiredEncoding: true,
  };
  it("counts the rows of the frame the chart draws, unknown otherwise", () => {
    // The chart frame (a regrouped presentation: 4 rows), not the question's
    // 120-row result, is what the pill counts.
    expect(chartedRowCount(frame)).toBe(4);
    expect(chartedRowCount({ ...frame, isReady: false })).toBeUndefined();
    expect(
      chartedRowCount({ ...frame, error: new Error("x") }),
    ).toBeUndefined();
    // Totals are dropped from the drawn rows, so the frame count overstates it.
    expect(chartedRowCount({ ...frame, detailRowsOnly: true })).toBeUndefined();
    // Missing axes leave the chart on a setup prompt with no marks drawn.
    expect(
      chartedRowCount({ ...frame, hasRequiredEncoding: false }),
    ).toBeUndefined();
  });
});
