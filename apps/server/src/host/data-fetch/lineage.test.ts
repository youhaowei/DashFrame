import type { DataTable, Field, InsightMetric, UUID } from "@dashframe/types";
import { describe, expect, it } from "vite-plus/test";

import { computeFrameLineage, UNKNOWN_SOURCE } from "./lineage";
import type { EffectiveInsightDefinition } from "./materializer";

const orders = "orders" as UUID;
const people = "people" as UUID;
const field = (tableId: UUID, id: string, columnName: string) => ({
  id: id as UUID,
  tableId,
  name: `Renamed ${columnName}`,
  columnName,
  type: "string" as const,
});
const table = (id: UUID, fields: Partial<Field>[]) =>
  ({ id, name: id, fields }) as unknown as DataTable;
const tables = new Map([
  [
    orders,
    table(orders, [
      field(orders, "o-city", "city"),
      field(orders, "o-pay", "pay"),
      field(orders, "o-note", "note"),
      { ...field(orders, "o-owner", "owner"), scope: "user" as const },
    ]),
  ],
  [
    people,
    table(people, [
      field(people, "p-key", "person"),
      field(people, "p-mail", "mail"),
      field(people, "p-note", "note"),
    ]),
  ],
]);
const metric = (id: string, extra: Partial<InsightMetric> = {}) =>
  ({
    id,
    name: id,
    sourceTable: orders,
    aggregation: "count",
    ...extra,
  }) as InsightMetric;
const insight = (
  extra: Partial<EffectiveInsightDefinition> = {},
): EffectiveInsightDefinition => ({
  baseTableId: orders,
  source: { sourceType: "dataTable", sourceId: orders },
  selectedFields: [],
  metrics: [],
  ...extra,
});
const ids = (refs: ReadonlyArray<{ fieldId: string }>) =>
  refs.map(({ fieldId }) => fieldId).sort();

describe("computeFrameLineage", () => {
  it("traces dimensions, repeated joins, metrics and expressions to source fields", () => {
    const { columns } = computeFrameLineage({
      tables,
      insight: insight({
        metrics: [
          metric("top", { aggregation: "max", columnName: "pay" }),
          metric("rows"),
          metric("per_owner", {
            contract: { kind: "additive", additiveOver: ["time"] },
          }),
          metric("some", {
            filters: [{ field: "city", operator: "eq", value: "x" }],
          }),
          metric("ratio", {
            expression: {
              kind: "binary",
              operator: "divide",
              left: { kind: "measure", measureId: "top" as UUID },
              right: { kind: "measure", measureId: "some" as UUID },
            },
          }),
        ],
      }),
      columnIds: [
        "field_o_city",
        "field_p_mail_j1",
        "metric_top",
        "metric_top_change_percent",
        "metric_rows",
        "metric_per_owner",
        "metric_some",
        "metric_ratio",
        "metric_missing",
      ],
    });
    expect(
      Object.fromEntries(columns.map(({ id, sources }) => [id, ids(sources)])),
    ).toEqual({
      field_o_city: ["o-city"],
      field_p_mail_j1: ["p-mail"],
      metric_top: ["o-pay"],
      metric_top_change_percent: ["o-pay"],
      metric_rows: [],
      metric_per_owner: ["o-owner"],
      metric_some: ["o-city"],
      metric_ratio: ["o-city", "o-pay"],
      metric_missing: [UNKNOWN_SOURCE.fieldId],
    });
  });

  it.each<[string, Partial<EffectiveInsightDefinition>, string[]]>([
    ["nothing", {}, []],
    [
      "grouping, including a repeated join's field",
      { selectedFields: ["o-city", "p-mail_j1"] as UUID[] },
      ["o-city", "p-mail"],
    ],
    [
      "a filter by column name",
      { filters: [{ field: "pay", operator: "gt", value: 1 }] },
      ["o-pay"],
    ],
    [
      "a filter by alias",
      { filters: [{ field: "field_o_pay", operator: "gt", value: 1 }] },
      ["o-pay"],
    ],
    [
      "a filter nothing matches",
      { filters: [{ field: "gone", operator: "gt", value: 1 }] },
      [UNKNOWN_SOURCE.fieldId],
    ],
    [
      "a sort on a metric",
      {
        metrics: [metric("top", { aggregation: "max", columnName: "pay" })],
        sorts: [{ field: "metric_top", direction: "desc" }],
      },
      ["o-pay"],
    ],
    [
      "a sort on a metric whose column name a joined table shares",
      {
        metrics: [metric("top", { aggregation: "max", columnName: "note" })],
        joins: [
          {
            type: "inner",
            rightTableId: people,
            leftKey: "owner",
            rightKey: "person",
          },
        ],
        sorts: [{ field: "metric_top", direction: "desc" }],
      },
      ["o-note", "o-owner", "p-key"],
    ],
    [
      "join keys",
      {
        joins: [
          {
            type: "inner",
            rightTableId: people,
            leftKey: "owner",
            rightKey: "person",
          },
        ],
      },
      ["o-owner", "p-key"],
    ],
    [
      "a top-N ranking",
      {
        metrics: [metric("top", { aggregation: "max", columnName: "pay" })],
        reporting: {
          topN: {
            fieldId: "o-city" as UUID,
            measureId: "top" as UUID,
            count: 3,
            direction: "desc",
          },
        },
      },
      ["o-city", "o-pay"],
    ],
    [
      "a date range",
      {
        reporting: {
          dateRange: {
            fieldId: "o-city" as UUID,
            range: { type: "month_to_date" },
          },
        },
      },
      ["o-city"],
    ],
  ])("names the fields that chose the rows: %s", (_name, extra, expected) => {
    expect(
      ids(
        computeFrameLineage({ tables, insight: insight(extra), columnIds: [] })
          .rows,
      ),
    ).toEqual(expected);
  });

  it("carries lineage through an Insight built on another Insight", () => {
    const base = "upstream" as UUID;
    const args = {
      tables: new Map([
        [base, table(base, [field(base, "top", "metric_top")])],
      ]),
      insight: insight({
        baseTableId: base,
        source: { sourceType: "insight", sourceId: base },
      }),
      columnIds: ["field_top"],
    };
    const pay = { tableId: orders, fieldId: "o-pay" };
    const city = { tableId: orders, fieldId: "o-city" };
    expect(
      computeFrameLineage({
        ...args,
        upstream: {
          columns: [{ id: "metric_top", sources: [pay] }],
          rows: [city],
        },
      }),
    ).toEqual({ columns: [{ id: "field_top", sources: [pay] }], rows: [city] });
    // An upstream count of all rows has no source fields, and that is known.
    expect(
      computeFrameLineage({
        ...args,
        insight: { ...args.insight, selectedFields: ["top" as UUID] },
        upstream: { columns: [{ id: "metric_top", sources: [] }], rows: [] },
      }),
    ).toEqual({ columns: [{ id: "field_top", sources: [] }], rows: [] });
    expect(computeFrameLineage(args)).toEqual({
      columns: [{ id: "field_top", sources: [UNKNOWN_SOURCE] }],
      rows: [UNKNOWN_SOURCE],
    });
  });
});
