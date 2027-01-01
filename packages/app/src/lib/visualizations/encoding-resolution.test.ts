/**
 * Unit tests for encoding resolution helpers
 */
import { resolveEncodingToSql } from "@dashframe/engine";
import type { Field, InsightMetric, UUID } from "@dashframe/types";
import { fieldEncoding, metricEncoding } from "@dashframe/types";
import { describe, expect, it } from "vite-plus/test";

describe("encoding-resolution", () => {
  // Test fixtures
  const tableId = "table-1" as UUID;
  const mockFields: Field[] = [
    {
      id: "field-1" as UUID,
      tableId,
      name: "Category",
      columnName: "category",
      type: "string",
    },
    {
      id: "field-2" as UUID,
      tableId,
      name: "Revenue",
      columnName: "revenue",
      type: "number",
    },
    {
      id: "field-3" as UUID,
      tableId,
      name: "Created Date",
      columnName: "created_at",
      type: "date",
    },
  ];

  const mockMetrics: InsightMetric[] = [
    {
      id: "metric-1" as UUID,
      name: "Total Revenue",
      sourceTable: "table-1" as UUID,
      columnName: "revenue",
      aggregation: "sum",
    },
    {
      id: "metric-2" as UUID,
      name: "Order Count",
      sourceTable: "table-1" as UUID,
      columnName: undefined, // count(*)
      aggregation: "count",
    },
    {
      id: "metric-3" as UUID,
      name: "Unique Categories",
      sourceTable: "table-1" as UUID,
      columnName: "category",
      aggregation: "count_distinct",
    },
  ];

  const context = {
    fields: mockFields,
    metrics: mockMetrics,
  };

  describe("resolveEncodingToSql", () => {
    it("should resolve all encoding channels to UUID-based aliases", () => {
      const encoding = {
        x: fieldEncoding("field-1" as UUID),
        y: metricEncoding("metric-1" as UUID),
        color: fieldEncoding("field-3" as UUID),
      };

      const result = resolveEncodingToSql(encoding, context);

      expect(result.x).toBe("field_field_1");
      expect(result.y).toBeUndefined();
      expect(result.color).toBe("field_field_3");
    });
  });
});
