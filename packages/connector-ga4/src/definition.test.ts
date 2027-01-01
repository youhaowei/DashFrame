import { describe, expect, it } from "vite-plus/test";

import { resolveDateRange, validateDefinition } from "./definition";

describe("GA4 table definitions", () => {
  it("resolves relative month starts in the site's reporting time zone", () => {
    const now = Date.parse("2026-03-01T00:30:00Z");
    expect(
      resolveDateRange({ kind: "relative", months: 1 }, now, "Asia/Tokyo"),
    ).toEqual({ startDate: "2026-02-01", endDate: "yesterday" });
    expect(
      resolveDateRange(
        { kind: "relative", months: 1 },
        now,
        "America/Los_Angeles",
      ),
    ).toEqual({ startDate: "2026-01-01", endDate: "yesterday" });
    expect(
      resolveDateRange({ kind: "relative", months: 13 }, now, "Asia/Tokyo"),
    ).toEqual({ startDate: "2025-02-01", endDate: "yesterday" });
  });

  it("rejects operators that contradict selected field kinds", () => {
    const definition = {
      dimensions: ["date", "eventName"],
      metrics: ["eventCount"],
      grain: "day" as const,
      dateRange: { kind: "relative" as const, months: 13 },
    };
    expect(
      validateDefinition({
        ...definition,
        filters: [
          {
            kind: "metric",
            field: "eventName",
            operator: "greaterThan",
            value: 0,
          },
          {
            kind: "dimension",
            field: "eventCount",
            operator: "exact",
            values: ["1"],
          },
        ],
      }).errors,
    ).toEqual([
      "Dimension eventName cannot use a metric filter",
      "Metric eventCount cannot use a dimension filter",
    ]);
    expect(
      validateDefinition({
        ...definition,
        filters: [
          {
            kind: "metric",
            field: "eventCount",
            operator: "greaterThan",
            value: Infinity,
          },
        ],
      }).errors,
    ).toEqual(["greaterThan filter eventCount must have a finite value"]);
  });

  it("requires ratio dependencies and blocks event revenue by item", () => {
    expect(
      validateDefinition({
        dimensions: ["date"],
        metrics: ["engagementRate"],
        grain: "day",
        dateRange: { kind: "relative", months: 1 },
      }).errors,
    ).toEqual([
      "Ratio metric engagementRate requires metrics: engagedSessions, sessions",
    ]);
    expect(
      validateDefinition({
        dimensions: ["date", "itemBrand"],
        metrics: ["totalRevenue"],
        grain: "day",
        dateRange: { kind: "relative", months: 1 },
      }).errors,
    ).toEqual([
      "Event-level revenue metrics totalRevenue cannot be combined with item-scoped dimensions itemBrand",
    ]);
  });
});
