import { describe, expect, it } from "vite-plus/test";
import {
  chartedRowCount,
  tileProvenance,
  tileSourceLabel,
} from "./tile-provenance";

describe("tileProvenance", () => {
  it.each([
    ["Revenue by channel", "Revenue by channel", "orders", null],
    ["Revenue by channel · 2025", "revenue by channel", "orders", null],
    ["Revenue by channel", "orders (2)", "orders", null],
    ["Revenue by channel", "orders", "orders", null],
    ["Revenue by channel", "Q3 pipeline", "orders", "Q3 pipeline"],
    ["Revenue by channel", "orders (2)", undefined, "orders (2)"],
    ["Revenue by channel", undefined, "orders", null],
    ["Revenue by product", "Revenue  by product", "orders", null],
    ["Customers", "US", "orders", "US"],
    ["Revenue (US)", "US", "orders", null],
  ])("titles %s from %s (source %s) → %s", (title, insight, source, shown) => {
    expect(tileProvenance(title, insight, source)).toBe(shown);
  });
});

describe("tileSourceLabel", () => {
  const tables = [
    { id: "t-orders", name: "orders" },
    { id: "t-users", name: "users" },
    { id: "t-regions", name: "regions" },
  ];
  const questions = [{ id: "q-base", name: "Paid orders" }];
  const table = { sourceType: "dataTable", sourceId: "t-orders" };
  const join = (rightTableId: string) => ({ rightTableId });

  it.each([
    ["a table", { source: table }, "orders"],
    ["one join", { source: table, joins: [join("t-users")] }, "orders + users"],
    [
      "several joins",
      { source: table, joins: [join("t-users"), join("t-regions")] },
      "orders + 2 joins",
    ],
    [
      "a composed question, not its hidden root table",
      { source: { sourceType: "insight", sourceId: "q-base" } },
      "Paid orders",
    ],
    [
      "an unknown source",
      { source: { ...table, sourceId: "gone" } },
      undefined,
    ],
  ])("names %s", (_, insight, label) => {
    expect(tileSourceLabel(insight, questions, tables)).toBe(label);
  });
});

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
