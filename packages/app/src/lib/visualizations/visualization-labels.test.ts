import { getMetricDisplayLabel } from "@dashframe/engine";
import type { Field, InsightMetric } from "@dashframe/types";
import { describe, expect, test } from "vite-plus/test";

const field = (id: string, name: string, columnName: string): Field =>
  ({ id, name, columnName, type: "string" }) as unknown as Field;

const metric = (
  aggregation: InsightMetric["aggregation"],
  columnName: string | undefined,
  name = "",
): InsightMetric =>
  ({ id: "m1", aggregation, columnName, name }) as unknown as InsightMetric;

describe("getMetricDisplayLabel", () => {
  test("names the source column from the source table, not from a result frame", () => {
    // A result frame's fields carry their alias as the column, and only the
    // fields the chart draws, so they cannot name a metric's source column.
    const resultFields = [field("f2", "Region", "field_f2")];
    const revenue = metric("sum", "revenue_usd");
    expect(getMetricDisplayLabel(revenue, resultFields)).toBe(
      "Sum of revenue_usd",
    );
    expect(
      getMetricDisplayLabel(revenue, [
        field("f1", "Revenue", "revenue_usd"),
        ...resultFields,
      ]),
    ).toBe("Sum of Revenue");
  });

  test("names the column of the table the metric reads when joined tables share it", () => {
    const tableField = (tableId: string, name: string): Field =>
      ({ ...field(tableId, name, "amount"), tableId }) as Field;
    const fields = [
      tableField("orders", "Order amount"),
      tableField("refunds", "Refund amount"),
    ];
    const refunds = {
      ...metric("sum", "amount"),
      sourceTable: "refunds",
    } as InsightMetric;
    expect(getMetricDisplayLabel(refunds, fields)).toBe("Sum of Refund amount");
    // A field list that leaves the metric's table out still names the column.
    expect(getMetricDisplayLabel(refunds, fields.slice(0, 1))).toBe(
      "Sum of Order amount",
    );
  });

  test("resolves source label via generated SQL alias", () => {
    // fieldIdToColumnAlias turns "abc-123" into "field_abc_123"
    const fields = [field("abc-123", "Revenue", "revenue_usd")];
    expect(getMetricDisplayLabel(metric("sum", "field_abc_123"), fields)).toBe(
      "Sum of Revenue",
    );
  });

  test("uses the metric's own name over a description of it", () => {
    expect(
      getMetricDisplayLabel(metric("sum", "revenue_usd", "Total Revenue"), [
        field("f1", "Revenue", "revenue_usd"),
      ]),
    ).toBe("Total Revenue");
  });
});
