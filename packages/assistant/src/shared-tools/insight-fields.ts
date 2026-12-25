/** Which fields an Insight exposes, and which references a query accepts. */
import {
  buildInsightAvailableFields,
  fieldIdToColumnAlias,
  metricIdToColumnAlias,
} from "@dashframe/engine";
import type {
  DataTable,
  Field,
  Insight,
  InsightFilter,
  InsightMetric,
  InsightSort,
  VisualizationType,
} from "@dashframe/types";

export function executableFieldReferences(
  fields: readonly Field[],
): Set<string> {
  return new Set(
    fields.flatMap((field) => [
      field.columnName ?? field.name,
      fieldIdToColumnAlias(field.id),
    ]),
  );
}

export function insightOutputFields(
  insight: Insight,
  tables: readonly DataTable[],
  insights: readonly Insight[],
  seen = new Set<string>(),
): Field[] {
  if (seen.has(insight.id)) return [];
  const nextSeen = new Set(seen).add(insight.id);
  const upstream =
    insight.source.sourceType === "insight"
      ? insights.find((candidate) => candidate.id === insight.source.sourceId)
      : undefined;
  let sourceFields: readonly Field[];
  if (insight.source.sourceType === "dataTable") {
    sourceFields =
      tables.find((table) => table.id === insight.source.sourceId)?.fields ??
      [];
  } else {
    sourceFields = upstream
      ? insightOutputFields(upstream, tables, insights, nextSeen)
      : [];
  }
  const syntheticBase: DataTable = {
    id: insight.source.sourceId,
    name: insight.name,
    dataSourceId: insight.source.sourceId,
    table: insight.name,
    fields: [...sourceFields],
    metrics: [],
    dataFrameId: insight.source.sourceId,
    createdAt: insight.createdAt,
  };
  const joinedFields =
    buildInsightAvailableFields(
      syntheticBase,
      new Map(tables.map((table) => [table.id, table])),
      insight,
    ) ?? [];
  const selected = insight.selectedFields ?? [];
  const metrics = insight.metrics ?? [];
  return [
    ...joinedFields
      .filter((field) =>
        selected.length ? selected.includes(field.id) : metrics.length === 0,
      )
      .map((field) => ({
        ...field,
        tableId: insight.id,
        columnName: fieldIdToColumnAlias(field.id),
      })),
    ...metrics.map((metric): Field => ({
      id: metric.id,
      name: metric.name,
      tableId: insight.id,
      columnName: metricIdToColumnAlias(metric.id),
      type: metricType(metric, joinedFields),
    })),
  ];
}

/** `min` and `max` return a value of their column; the rest return numbers. */
function metricType(
  metric: InsightMetric,
  fields: readonly Field[],
): Field["type"] {
  if (metric.aggregation !== "min" && metric.aggregation !== "max")
    return "number";
  const source = fields.find(
    (field) =>
      field.tableId === metric.sourceTable &&
      (field.columnName ?? field.name) === metric.columnName,
  );
  return source?.type ?? "number";
}

export function assertInsightFields(
  selectedFieldIds: readonly string[],
  filters: readonly InsightFilter[],
  sorts: readonly InsightSort[],
  references: ReadonlySet<string>,
): void {
  if (selectedFieldIds.some((field) => !references.has(field)))
    throw new Error("selectedFieldIds contains a field outside this source.");
  if (filters.some((filter) => !references.has(filter.field)))
    throw new Error("filters contains a field outside this source.");
  if (sorts.some((sort) => !references.has(sort.field)))
    throw new Error("sort contains a field outside this source.");
}

/** The axis that shows the aggregated value, for charts that need one. */
const METRIC_AXIS: Partial<Record<VisualizationType, "x" | "y">> = {
  barX: "x",
  barY: "y",
  line: "y",
  areaY: "y",
};

export function assertChartOutput(
  encoding: Record<string, unknown>,
  chartType: VisualizationType,
  insight: Insight,
  tables: readonly DataTable[],
  insights: readonly Insight[],
): void {
  const metrics = insight.metrics ?? [];
  const metricIds = new Set(metrics.map((metric) => metric.id));
  const dimensions = insightOutputFields(insight, tables, insights).filter(
    (field) => !metricIds.has(field.id),
  );
  const references = new Set([
    ...dimensions.map((field) => `field:${field.id}`),
    ...metrics.map((metric) => `metric:${metric.id}`),
  ]);
  for (const channel of ["x", "y", "color", "size"]) {
    const value = encoding[channel];
    if (typeof value === "string" && value && !references.has(value))
      throw new Error(
        `encoding.${channel} references a field or metric outside this Insight's output.`,
      );
  }
  // Needs only metric identity, not a DuckDB profile. Other semantic axis
  // checks remain the runtime renderer's responsibility.
  const metricAxis = METRIC_AXIS[chartType];
  if (!metricAxis) return;
  const value = encoding[metricAxis];
  if (typeof value !== "string" || !value.startsWith("metric:"))
    throw new Error(
      `A ${chartType} chart needs a metric on ${metricAxis}. Add an aggregation to the Insight and use its metric:<id> reference.`,
    );
}
