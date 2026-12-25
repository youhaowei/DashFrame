/**
 * Caller-supplied reference checks for ephemeral `fetchData` definitions.
 *
 * The SQL builder skips a `selectedFields` entry it cannot find and ignores a
 * sort column outside the result, which turns a caller's typo into a silently
 * different result. A filter it cannot find fails, but without the valid
 * names. A preview definition comes straight from its caller, so those
 * references fail here, by name, before compilation.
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

/**
 * Resolves a sort field reference against available fields. Exact `field_<id>`
 * aliases always win; a bare column name shared by more than one field across
 * joined tables is ambiguous and rejected so the caller picks the field alias.
 */
function resolveSortField(
  reference: string,
  fields: readonly Field[],
):
  | { kind: "resolved"; column: string }
  | { kind: "ambiguous"; matches: Field[] } {
  const byAlias = fields.find(
    (candidate) => fieldIdToColumnAlias(candidate.id) === reference,
  );
  if (byAlias)
    return { kind: "resolved", column: fieldIdToColumnAlias(byAlias.id) };
  const byName = fields.filter(
    (candidate) => columnName(candidate) === reference,
  );
  if (byName.length > 1) return { kind: "ambiguous", matches: byName };
  if (byName.length === 1)
    return { kind: "resolved", column: fieldIdToColumnAlias(byName[0]!.id) };
  return { kind: "resolved", column: reference };
}

function sortHint(
  reference: string,
  isPivot: boolean,
  ambiguousMatches: readonly Field[] | undefined,
  insight: EffectiveInsightDefinition,
  fields: readonly Field[],
  columns: Map<string, string>,
): string {
  if (ambiguousMatches?.length) {
    const selectedAliases = ambiguousMatches
      .map((field) => fieldIdToColumnAlias(field.id))
      .filter((alias) => columns.has(alias));
    const candidates = selectedAliases.length
      ? selectedAliases
      : ambiguousMatches.map((field) => fieldIdToColumnAlias(field.id));
    return ` (ambiguous column name; use ${listed(candidates.map(quoted))})`;
  }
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
  const invalid: Array<{
    reference: string;
    isPivot: boolean;
    ambiguousMatches?: Field[];
  }> = [];
  const seen = new Set<string>();
  for (const sort of insight.sorts ?? []) {
    const isPivot = sort.pivotValues !== undefined;
    let valid: boolean;
    let ambiguousMatches: Field[] | undefined;
    if (isPivot) {
      valid = metricColumns.has(sort.field);
    } else {
      const resolved = resolveSortField(sort.field, fields);
      if (resolved.kind === "ambiguous") {
        valid = false;
        ambiguousMatches = resolved.matches;
      } else {
        valid = columns.has(resolved.column);
      }
    }
    if (valid) continue;
    const key = `${isPivot ? "pivot:" : ""}${sort.field}`;
    if (seen.has(key)) continue;
    seen.add(key);
    invalid.push({ reference: sort.field, isPivot, ambiguousMatches });
  }
  if (!invalid.length) return undefined;
  const described = invalid.map(
    ({ reference, isPivot, ambiguousMatches }) =>
      `${quoted(reference)}${sortHint(reference, isPivot, ambiguousMatches, insight, fields, columns)}`,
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

function filterProblem(
  reference: string,
  insight: EffectiveInsightDefinition,
  fields: readonly Field[],
): string | undefined {
  if (
    fields.some(
      ({ id }) => id === reference || fieldIdToColumnAlias(id) === reference,
    )
  )
    return undefined;
  const named = fields.filter((field) => columnName(field) === reference);
  if (named.length > 1)
    return `${quoted(reference)} (ambiguous column name; use ${listed(
      named.map(({ id }) => quoted(id)),
    )})`;
  if (named.length) return undefined;
  if (
    insight.metrics.some(
      (metric) =>
        metric.columnName === reference ||
        metricIdToColumnAlias(metric.id) === reference,
    )
  )
    return undefined;
  return insight.metrics.some(({ id }) => id === reference)
    ? `${quoted(reference)} (metric filters use ${quoted(metricIdToColumnAlias(reference))})`
    : quoted(reference);
}

function unknownFilters(
  insight: EffectiveInsightDefinition,
  fields: readonly Field[],
): string | undefined {
  const references = new Set(insight.filters?.map(({ field }) => field));
  const described = [...references].flatMap(
    (reference) => filterProblem(reference, insight, fields) ?? [],
  );
  if (!described.length) return undefined;
  return (
    `Unknown filter fields: ${listed(described)}. ` +
    `Filter by a field id or column name, or by metric_<metric id> for a ` +
    `metric's total. Valid fields: ${listed(
      fields.map(
        (field) => `${truncate(field.id)} (${quoted(columnName(field))})`,
      ),
    )}.`
  );
}

/**
 * Fails a caller-supplied definition whose `selectedFields`, `filters` or
 * `sorts` name something the compiled query cannot produce. `fields` are the available
 * fields of the base and joined tables (or the base Insight's outputs).
 */
export function assertInsightReferences(
  insight: EffectiveInsightDefinition,
  fields: readonly Field[],
): void {
  const problems = [
    unknownSelectedFields(insight, fields),
    unknownFilters(insight, fields),
    unknownSorts(insight, fields),
  ].filter((problem): problem is string => problem !== undefined);
  if (problems.length)
    throw new InvalidInsightReferenceError(problems.join(" "));
}
