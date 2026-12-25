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
  InsightMetric,
  VisualizationType,
} from "@dashframe/types";

/** Every field an Insight can select: its source's, and its joins'. */
export function insightAvailableFields(
  insight: Insight,
  tables: readonly DataTable[],
  insights: readonly Insight[],
  seen = new Set<string>(),
): Field[] {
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
  return (
    buildInsightAvailableFields(
      syntheticBase,
      new Map(tables.map((table) => [table.id, table])),
      insight,
    ) ?? []
  );
}

export function insightOutputFields(
  insight: Insight,
  tables: readonly DataTable[],
  insights: readonly Insight[],
  seen = new Set<string>(),
): Field[] {
  if (seen.has(insight.id)) return [];
  const joinedFields = insightAvailableFields(insight, tables, insights, seen);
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

export function assertSelectable(
  selectedFieldIds: readonly string[],
  fields: readonly Field[],
): void {
  if (selectedFieldIds.some((id) => !fields.some((field) => field.id === id)))
    throw new Error("selectedFieldIds contains a field outside this source.");
}

/**
 * Turns the columns a filter or sort names into the references a query
 * accepts. An agent may name one by id, as everywhere else, or by column name.
 */
export function resolveColumns<T extends { field: string }>(
  part: "filters" | "sort",
  items: readonly T[],
  columns: readonly Field[],
): T[] {
  const references = new Map<string, string>();
  for (const column of columns) {
    const name = column.columnName ?? column.name;
    const alias = fieldIdToColumnAlias(column.id);
    // A joined table can repeat a name; only the alias tells the two apart.
    references.set(column.id, references.has(name) ? alias : name);
    references.set(alias, alias);
    if (!references.has(name)) references.set(name, name);
  }
  return items.map((item) => {
    const field = references.get(item.field);
    if (field === undefined)
      throw new Error(
        `${part} contains a field outside this source: “${item.field}”. Give the id of a field${part === "sort" ? " the result shows" : ""}, or the id of a metric the Insight already has.`,
      );
    return { ...item, field };
  });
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
