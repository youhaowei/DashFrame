/** Input readers shared by the tools. Messages name the field, not its value. */
import {
  AGGREGATIONS,
  type AggregationType,
  type Field,
  type InsightFilter,
  type InsightMetric,
  type InsightSort,
  type UUID,
} from "@dashframe/types";

export function inputRecord(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Tool input must be an object.");
  return input as Record<string, unknown>;
}

export function stringValue(
  input: Record<string, unknown>,
  key: string,
): string {
  const value = input[key];
  if (typeof value !== "string" || value.length === 0)
    throw new Error(`${key} must be a non-empty string.`);
  return value;
}

export function optionalString(
  input: Record<string, unknown>,
  key: string,
  maxLength: number,
): string | undefined {
  if (input[key] === undefined) return undefined;
  const value = stringValue(input, key).trim();
  if (!value || value.length > maxLength)
    throw new Error(`${key} must contain 1 to ${maxLength} characters.`);
  return value;
}

export function optionalStringArray(
  input: Record<string, unknown>,
  key: string,
): string[] {
  const value = input[key];
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string"))
    throw new Error(`${key} must be an array of strings.`);
  return value;
}

export function requiredStringArray(
  input: Record<string, unknown>,
  key: string,
): string[] {
  const value = input[key];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string"))
    throw new Error(`${key} must be an array of strings.`);
  return value;
}

export function boundedInteger(
  value: unknown,
  fallback: number,
  minimum: number,
  maximum: number,
  name: string,
): number {
  if (value === undefined) return fallback;
  if (
    !Number.isInteger(value) ||
    Number(value) < minimum ||
    Number(value) > maximum
  )
    throw new Error(
      `${name} must be an integer from ${minimum} to ${maximum}.`,
    );
  return Number(value);
}

function assertFilterValue(operator: string, value: unknown): void {
  if (
    operator === "between" &&
    (value === null ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      !("low" in value) ||
      !("high" in value) ||
      value.low === undefined ||
      value.high === undefined)
  )
    throw new Error(
      "between filter value must be an object with both low and high bounds, for example { low: 1, high: 10 }.",
    );
  if (operator === "contains" && typeof value !== "string")
    throw new Error("contains filter value must be a string.");
}

export function parseFilters(value: unknown): InsightFilter[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 20)
    throw new Error("filters must be an array of at most 20 filters.");
  const operators = new Set([
    "eq",
    "ne",
    "gt",
    "gte",
    "lt",
    "lte",
    "contains",
    "in",
    "between",
  ]);
  return value.map((candidate) => {
    const filter = inputRecord(candidate);
    if (
      typeof filter.field !== "string" ||
      !operators.has(String(filter.operator)) ||
      !("value" in filter)
    )
      throw new Error("Each filter needs field, operator, and value.");
    assertFilterValue(String(filter.operator), filter.value);
    return {
      id: typeof filter.id === "string" ? filter.id : crypto.randomUUID(),
      field: filter.field,
      operator: String(filter.operator) as InsightFilter["operator"],
      value: filter.value,
    };
  });
}

export function parseSorts(value: unknown): InsightSort[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 3)
    throw new Error("sort must be an array of at most 3 sort keys.");
  return value.map((candidate) => {
    const sort = inputRecord(candidate);
    if (
      typeof sort.field !== "string" ||
      (sort.direction !== "asc" && sort.direction !== "desc")
    )
      throw new Error("Each sort needs a field and asc or desc direction.");
    return { field: sort.field, direction: sort.direction };
  });
}

export function parseMetrics(
  value: unknown,
  sourceId: UUID,
  fields: readonly Field[],
): InsightMetric[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 20)
    throw new Error("metrics must be an array of at most 20 metrics.");
  return value.map((candidate) => {
    const metric = inputRecord(candidate);
    const name = stringValue(metric, "name").trim();
    if (!name || name.length > 120)
      throw new Error("Metric name must contain 1 to 120 characters.");
    if (!AGGREGATIONS.includes(metric.aggregation as AggregationType))
      throw new Error(
        `Metric aggregation must be one of: ${AGGREGATIONS.join(", ")}.`,
      );
    const aggregation = metric.aggregation as AggregationType;
    const fieldId =
      metric.fieldId === undefined ? undefined : stringValue(metric, "fieldId");
    const field = fields.find((candidate) => candidate.id === fieldId);
    if (fieldId !== undefined && !field)
      throw new Error("Metric fieldId is outside this source.");
    if (aggregation === "count" && fieldId !== undefined)
      throw new Error(
        "count counts rows; omit fieldId. Use count_distinct to count distinct values.",
      );
    if (aggregation !== "count" && !field)
      throw new Error("Metric fieldId is required for this aggregation.");
    if (
      (aggregation === "sum" || aggregation === "avg") &&
      field?.type !== "number"
    )
      throw new Error(`${aggregation} requires a numeric source field.`);
    const columnName = field ? (field.columnName ?? field.name) : undefined;
    // A metric finds its column by table and name, so a table joined twice
    // would silently aggregate the first copy.
    if (
      field &&
      fields.find(
        (other) =>
          other.tableId === field.tableId &&
          (other.columnName ?? other.name) === columnName,
      ) !== field
    )
      throw new Error(
        `“${field.name}” comes from a table that is joined more than once, and a metric can only use its first copy.`,
      );
    return {
      id: crypto.randomUUID() as UUID,
      name,
      // A joined column belongs to its own table, not the Insight's source.
      sourceTable: field?.tableId ?? sourceId,
      aggregation,
      ...(columnName ? { columnName } : {}),
    };
  });
}

export function optionalDraftId(
  input: Record<string, unknown>,
): string | undefined {
  return input.draftId === undefined
    ? undefined
    : stringValue(input, "draftId");
}
