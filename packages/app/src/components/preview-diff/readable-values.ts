/**
 * Definition values in the reviewer's words: field names in place of ids,
 * "Channel is not beta" in place of a filter object. Nothing here returns
 * JSON or a raw id, so a reviewer never has to decode one.
 */

import {
  literalOperand,
  parseEncoding,
  type InsightFilter,
} from "@dashframe/types";

/** Names the review can resolve beyond the node itself, e.g. a tile's chart. */
export interface ChangeNames {
  visualization?: (id: string) => string | undefined;
  field?: (id: string) => string | undefined;
  metric?: (id: string) => string | undefined;
  /** A filter or sort names a field by its column rather than its id. */
  column?: (column: string) => string | undefined;
  /** A table, or an insight used as one. */
  source?: (id: string) => string | undefined;
}

const UUID_PATTERN = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";
/** A repeat join suffixes the field's id with its instance ("…_j1"). */
const ID = new RegExp(`^(${UUID_PATTERN})(?:_j\\d+)?$`, "i");
const RESULT_COLUMN =
  /^(field|metric)_([0-9a-f]{8}(?:_[0-9a-f]{4}){3}_[0-9a-f]{12})(?:_j\d+)?$/i;
const MAX_LENGTH = 160;
const MAX_DEPTH = 4;

export const FILTER_OPERATOR_LABELS: Record<InsightFilter["operator"], string> =
  {
    eq: "equals",
    ne: "is not",
    gt: "is greater than",
    gte: "is at least",
    lt: "is less than",
    lte: "is at most",
    contains: "contains",
    between: "is between",
    in: "is one of",
  };

const JOIN_LABELS: Record<string, string> = {
  inner: "Matching rows from",
  left: "All rows, plus matches from",
  right: "Matches, plus all rows from",
  full: "All rows from both, joined with",
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** "sourceType" → "Source type". */
export function sentenceCase(key: string): string {
  const words = key.replaceAll(/([A-Z])/g, " $1").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function fieldName(id: string, names: ChangeNames): string {
  const bare = ID.exec(id)?.[1] ?? id;
  return names.field?.(id) ?? names.field?.(bare) ?? "an unnamed field";
}

function metricName(id: string, names: ChangeNames): string {
  return names.metric?.(id) ?? "an unnamed metric";
}

/** A result column's alias ("metric_<id>") or a table's column, by name. */
function columnName(column: string, names: ChangeNames): string {
  const alias = RESULT_COLUMN.exec(column);
  if (alias) {
    const id = alias[2]!.replaceAll("_", "-");
    return alias[1]!.toLowerCase() === "metric"
      ? metricName(id, names)
      : fieldName(id, names);
  }
  return names.column?.(column) ?? column;
}

function readableText(value: string, names: ChangeNames): string {
  const id = ID.exec(value)?.[1];
  if (id)
    return (
      names.field?.(value) ??
      names.field?.(id) ??
      names.metric?.(value) ??
      names.source?.(value) ??
      names.visualization?.(value) ??
      "an unnamed item"
    );
  if (RESULT_COLUMN.test(value)) return columnName(value, names);
  const encoded = parseEncoding(value);
  if (encoded?.type === "field") return fieldName(encoded.id, names);
  if (encoded?.type === "metric") return metricName(encoded.id, names);
  return value;
}

function readableFilter(
  filter: Record<string, unknown>,
  names: ChangeNames,
): string | null {
  const { field, operator } = filter;
  if (typeof field !== "string" || typeof operator !== "string") return null;
  const label =
    FILTER_OPERATOR_LABELS[operator as InsightFilter["operator"]] ??
    sentenceCase(operator).toLowerCase();
  const value = literalOperand(filter.value);
  const operand =
    operator === "between" && isRecord(value)
      ? `${generic(value.low, names)} and ${generic(value.high, names)}`
      : operandText(value, names);
  return `${columnName(field, names)} ${label} ${operand}`;
}

function operandText(value: unknown, names: ChangeNames): string {
  if (value === null || value === undefined) return "empty";
  if (value === "") return "blank";
  if (isRecord(value) && value.kind === "lateBound")
    return "a value to fill in";
  // The value a filter matches is data, so it is shown as it is stored.
  if (typeof value === "string") return value;
  if (Array.isArray(value))
    return value.map((entry) => operandText(entry, names)).join(", ");
  return generic(value, names);
}

function readableSort(
  sort: Record<string, unknown>,
  names: ChangeNames,
): string | null {
  if (typeof sort.field !== "string") return null;
  return `${columnName(sort.field, names)}, ${
    sort.direction === "desc" ? "descending" : "ascending"
  }`;
}

function readableJoin(
  join: Record<string, unknown>,
  names: ChangeNames,
): string | null {
  if (typeof join.rightTableId !== "string") return null;
  const table = names.source?.(join.rightTableId) ?? "another table";
  return `${JOIN_LABELS[String(join.type)] ?? "Joined with"} ${table}`;
}

/** An ISO time at midnight reads as its day. */
function readableDay(value: unknown): string {
  return String(value).replace(/T00:00:00(?:\.000)?Z$/, "");
}

/** "Order date: last 7 complete days"; the end of a fixed range is excluded. */
function readableDateRange(
  value: Record<string, unknown>,
  names: ChangeNames,
): string | null {
  const { fieldId, range } = value;
  if (!isRecord(range) || typeof range.type !== "string") return null;
  const period =
    range.type === "absolute"
      ? `from ${readableDay(range.start)} up to, not including, ${readableDay(range.end)}`
      : range.type
          .replaceAll("_", " ")
          .replace(/^last complete/, `last ${String(range.count)} complete`);
  return `${fieldName(String(fieldId), names)}: ${period}`;
}

/** "Highest 10 of Region by Sales". */
function readableTopN(
  value: Record<string, unknown>,
  names: ChangeNames,
): string {
  const end = value.direction === "asc" ? "Lowest" : "Highest";
  return `${end} ${String(value.count)} of ${fieldName(String(value.fieldId), names)} by ${metricName(String(value.measureId), names)}`;
}

/** The rows a metric counts, e.g. "Status is not refunded". */
export function readableFilters(
  filters: unknown,
  names: ChangeNames = {},
): string | null {
  return Array.isArray(filters) && filters.length > 0
    ? readableValue("filters", filters, names)
    : null;
}

type ItemReader = (
  item: Record<string, unknown>,
  names: ChangeNames,
) => string | null;

/** Lists whose items read as a phrase, and what joins the phrases. */
const LISTS: Record<string, { read: ItemReader; separator: string }> = {
  filters: { read: readableFilter, separator: "; " },
  sorts: { read: readableSort, separator: ", then " },
  joins: { read: readableJoin, separator: "; " },
};

const FIELD_LISTS = new Set(["selectedFields", "pivotFields"]);

/** Any other value: named references, and "key value" pairs for an object. */
function generic(value: unknown, names: ChangeNames, depth = 0): string {
  if (value === undefined) return "—";
  if (value === null) return "None";
  if (typeof value === "boolean") return value ? "On" : "Off";
  if (typeof value === "string") return readableText(value, names) || "Blank";
  if (depth >= MAX_DEPTH) return "…";
  if (Array.isArray(value))
    return value.length === 0
      ? "None"
      : value.map((entry) => generic(entry, names, depth + 1)).join(", ");
  return isRecord(value) ? pairs(value, names, depth) : String(value);
}

function pairs(
  value: Record<string, unknown>,
  names: ChangeNames,
  depth: number,
): string {
  const literal = literalOperand(value);
  if (literal !== value) return operandText(literal, names);
  if (typeof value.name === "string" && value.name) return value.name;
  const text = Object.entries(value)
    .filter(
      ([key, entry]) => key !== "id" && entry !== undefined && entry !== null,
    )
    .map(
      ([key, entry]) =>
        `${readableKey(key, names).toLowerCase()} ${generic(entry, names, depth + 1)}`,
    )
    .join(", ");
  if (!text) return "None";
  return depth === 0 ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/** An object keyed by id (a date grouping per field) reads by name. */
function readableKey(key: string, names: ChangeNames): string {
  return ID.test(key) ? readableText(key, names) : sentenceCase(key);
}

function shortened(text: string): string {
  return text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH)}…` : text;
}

/** One value of a definition, as a reviewer would say it. */
export function readableValue(
  key: string,
  value: unknown,
  names: ChangeNames = {},
): string {
  const list = LISTS[key];
  let text: string;
  if (list && Array.isArray(value) && value.length > 0)
    // Shortened one by one, so a long filter never hides the ones after it.
    return value
      .map((item) =>
        shortened(
          (isRecord(item) ? list.read(item, names) : null) ??
            generic(item, names),
        ),
      )
      .join(list.separator);
  else if (key === "dateRange" && isRecord(value))
    text = readableDateRange(value, names) ?? generic(value, names);
  else if (key === "topN" && isRecord(value)) text = readableTopN(value, names);
  else if (key === "source" && isRecord(value))
    text = names.source?.(String(value.sourceId)) ?? "another table";
  else if (FIELD_LISTS.has(key) && Array.isArray(value) && value.length > 0)
    text = value.map((id) => fieldName(String(id), names)).join(", ");
  else text = generic(value, names);
  return shortened(text);
}
