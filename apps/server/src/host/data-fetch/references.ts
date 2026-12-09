/**
 * Caller-supplied reference checks for ephemeral `fetchData` definitions.
 *
 * The SQL builder skips a `selectedFields` entry it cannot find and ignores a
 * sort column outside the result, which turns a caller's typo into a silently
 * different result. A preview definition comes straight from its caller, so
 * those references fail here, by name, before compilation.
 */
import { fieldIdToColumnAlias, metricIdToColumnAlias } from "@dashframe/engine";
import type { Field } from "@dashframe/types";

import type { EffectiveInsightDefinition } from "./materializer";

/** Bounds caller-echoed text and the lists of valid ids in one message. */
const MAX_REFERENCE_LENGTH = 80;
const MAX_LISTED = 40;

/**
 * Host-authored failure whose message only echoes caller references and
 * schema identifiers, never rows, SQL, or provider text. `toFetchFailure`
 * trusts the message only from this class, so a provider error cannot spoof it.
 */
export class InvalidInsightReferenceError extends Error {
  readonly #detail: string;

  constructor(detail: string) {
    super("FETCH_INVALID_REFERENCE");
    this.#detail = detail;
  }

  detail(): string {
    return this.#detail;
  }
}

function truncate(value: string): string {
  return value.length > MAX_REFERENCE_LENGTH
    ? `${value.slice(0, MAX_REFERENCE_LENGTH)}…`
    : value;
}

function quoted(reference: string): string {
  return JSON.stringify(truncate(reference));
}

function listed(entries: string[]): string {
  if (!entries.length) return "none";
  const shown = entries.slice(0, MAX_LISTED).join(", ");
  return entries.length > MAX_LISTED
    ? `${shown}, and ${entries.length - MAX_LISTED} more`
    : shown;
}

function columnName(field: Field): string {
  return field.columnName ?? field.name;
}

function unknownSelectedFields(
  insight: EffectiveInsightDefinition,
  fields: readonly Field[],
): string | undefined {
  const ids = new Set(fields.map((field) => field.id));
  const unknown = insight.selectedFields.filter((id) => !ids.has(id));
  if (!unknown.length) return undefined;
  const described = [...new Set(unknown)].map((reference) => {
    const field = fields.find(
      (candidate) =>
        columnName(candidate) === reference ||
        fieldIdToColumnAlias(candidate.id) === reference,
    );
    return field
      ? `${quoted(reference)} (use field id ${quoted(field.id)})`
      : quoted(reference);
  });
  return (
    `Unknown selectedFields: ${listed(described)}. ` +
    `selectedFields takes field ids. Valid field ids: ${listed(
      fields.map(
        (field) => `${truncate(field.id)} (${quoted(columnName(field))})`,
      ),
    )}.`
  );
}

/**
 * Result columns a sort may name: the selected dimensions and metrics of an
 * aggregate, or every field of a raw (unconfigured) read. This is the rule the
 * draft engine already enforces on saved and draft Insights.
 */
function sortableColumns(
  insight: EffectiveInsightDefinition,
  fields: readonly Field[],
): Map<string, string> {
  const aggregated =
    insight.selectedFields.length > 0 || insight.metrics.length > 0;
  const columns = new Map<string, string>();
  for (const field of fields) {
    if (!aggregated || insight.selectedFields.includes(field.id))
      columns.set(fieldIdToColumnAlias(field.id), columnName(field));
  }
  for (const metric of insight.metrics)
    columns.set(metricIdToColumnAlias(metric.id), metric.name);
  return columns;
}

/** Same lookup the SQL builder uses: column name first, then field alias. */
function sortColumn(reference: string, fields: readonly Field[]): string {
  const field = fields.find(
    (candidate) =>
      columnName(candidate) === reference ||
      fieldIdToColumnAlias(candidate.id) === reference,
  );
  return field ? fieldIdToColumnAlias(field.id) : reference;
}

function sortHint(
  reference: string,
  isPivot: boolean,
  insight: EffectiveInsightDefinition,
  fields: readonly Field[],
  columns: Map<string, string>,
): string {
  if (insight.metrics.some((metric) => metric.id === reference))
    return ` (metric sorts use ${quoted(metricIdToColumnAlias(reference))})`;
  const field = fields.find(
    (candidate) =>
      candidate.id === reference ||
      columnName(candidate) === reference ||
      fieldIdToColumnAlias(candidate.id) === reference,
  );
  if (!field) return "";
  if (isPivot)
    return " (pivot sorts require a metric column id like metric_<metric id>)";
  const alias = fieldIdToColumnAlias(field.id);
  return columns.has(alias)
    ? ` (use ${quoted(alias)})`
    : " (that field is not in the result; select it or sort by a result column)";
}

function unknownSorts(
  insight: EffectiveInsightDefinition,
  fields: readonly Field[],
): string | undefined {
  const columns = sortableColumns(insight, fields);
  const metricColumns = new Set(
    insight.metrics.map((metric) => metricIdToColumnAlias(metric.id)),
  );
  const invalid: Array<{ reference: string; isPivot: boolean }> = [];
  const seen = new Set<string>();
  for (const sort of insight.sorts ?? []) {
    const isPivot = sort.pivotValues !== undefined;
    const valid = isPivot
      ? metricColumns.has(sort.field)
      : columns.has(sortColumn(sort.field, fields));
    if (valid) continue;
    const key = `${isPivot ? "pivot:" : ""}${sort.field}`;
    if (seen.has(key)) continue;
    seen.add(key);
    invalid.push({ reference: sort.field, isPivot });
  }
  if (!invalid.length) return undefined;
  const described = invalid.map(
    ({ reference, isPivot }) =>
      `${quoted(reference)}${sortHint(reference, isPivot, insight, fields, columns)}`,
  );
  return (
    `Unknown sort fields: ${listed(described)}. ` +
    `Sort by a result column id: field_<field id> for a field or ` +
    `metric_<metric id> for a metric, with "-" written as "_". ` +
    `Valid sort fields: ${listed(
      [...columns].map(([id, name]) => `${truncate(id)} (${quoted(name)})`),
    )}.`
  );
}

/**
 * Fails a caller-supplied definition whose `selectedFields` or `sorts` name
 * something the compiled query cannot produce. `fields` are the available
 * fields of the base and joined tables (or the base Insight's outputs).
 */
export function assertInsightReferences(
  insight: EffectiveInsightDefinition,
  fields: readonly Field[],
): void {
  const problems = [
    unknownSelectedFields(insight, fields),
    unknownSorts(insight, fields),
  ].filter((problem): problem is string => problem !== undefined);
  if (problems.length)
    throw new InvalidInsightReferenceError(problems.join(" "));
}
