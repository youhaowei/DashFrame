import type { Field, InsightMetric } from "@dashframe/types";

import { fieldIdToColumnAlias } from "./sql";

function formatAggregationLabel(aggregation: InsightMetric["aggregation"]) {
  switch (aggregation) {
    case "avg":
      return "Average";
    case "count":
      return "Count";
    case "count_distinct":
      return "Distinct count";
    case "max":
      return "Maximum";
    case "min":
      return "Minimum";
    case "sum":
      return "Sum";
  }
}

export function isGeneratedColumnLabel(label: string | undefined) {
  return Boolean(
    label && /^(?:field|metric)_[0-9a-f_]+(?:_j\d+)?$/i.test(label),
  );
}

/**
 * A metric's own name, the one the query pane and tables show, so a chart
 * never calls it something else. An unnamed metric is described by what it
 * aggregates.
 */
export function getMetricDisplayLabel(
  metric: InsightMetric,
  fields: Field[] = [],
  columnDisplayNames: Readonly<Record<string, string>> = {},
) {
  if (metric.name) return metric.name;
  if (metric.aggregation === "count" && !metric.columnName) {
    return "Count of rows";
  }

  const matches = fields.filter(
    (field) =>
      field.columnName === metric.columnName ||
      field.name === metric.columnName ||
      fieldIdToColumnAlias(field.id) === metric.columnName,
  );
  // Joined tables can share a column name; the metric says which it reads.
  const sourceField =
    matches.find((field) => field.tableId === metric.sourceTable) ?? matches[0];
  const mappedSourceLabel = metric.columnName
    ? columnDisplayNames[metric.columnName]
    : undefined;
  const sourceLabel =
    mappedSourceLabel ?? sourceField?.name ?? metric.columnName;

  if (!sourceLabel || isGeneratedColumnLabel(sourceLabel)) {
    return formatAggregationLabel(metric.aggregation);
  }

  return `${formatAggregationLabel(metric.aggregation)} of ${sourceLabel}`;
}
