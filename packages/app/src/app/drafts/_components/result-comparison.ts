/** One loaded result: its columns, and its rows keyed by column id. */
export interface ResultData {
  columns: readonly ResultColumn[];
  rows: readonly Record<string, unknown>[];
  /** False when only the first rows were loaded. */
  complete: boolean;
}

export interface ResultColumn {
  id: string;
  metric: boolean;
  /** How dates are grouped; "Jan 1" is a year in one and a month in another. */
  grain?: string;
}

export type RowChange = "same" | "changed" | "added" | "removed";

export interface ComparedRow {
  key: string;
  change: RowChange;
  before: Record<string, unknown> | undefined;
  after: Record<string, unknown> | undefined;
}

/** Sums of fractions over the same rows can differ in the last digits between two runs. */
const RELATIVE_TOLERANCE = 1e-9;

export function sameValue(before: unknown, after: unknown): boolean {
  if (
    typeof before === "number" &&
    typeof after === "number" &&
    !(Number.isInteger(before) && Number.isInteger(after))
  )
    return (
      Object.is(before, after) ||
      Math.abs(before - after) <=
        RELATIVE_TOLERANCE * Math.max(Math.abs(before), Math.abs(after))
    );
  return (before ?? null) === (after ?? null);
}

/**
 * Two results matched row by row on their dimensions, in the new result's
 * order with the rows it lost at the end. Null when rows can't be matched:
 * the results are grouped differently, share no metric, repeat a group, or
 * are too long to load whole, where a missing row could just be further down.
 */
export function compareResults(
  before: ResultData,
  after: ResultData,
): ComparedRow[] | null {
  if (!before.complete || !after.complete) return null;
  const ids = (result: ResultData, metric: boolean) =>
    result.columns
      .filter((column) => column.metric === metric)
      .map(({ id }) => id);
  const grouping = ({ columns }: ResultData) =>
    columns
      .filter(({ metric }) => !metric)
      .map(({ id, grain }) => `${id}:${grain ?? ""}`)
      .toSorted()
      .join();
  if (grouping(before) !== grouping(after)) return null;
  const dimensions = ids(after, false);
  const metrics = ids(after, true);
  const priorMetrics = ids(before, true);
  if (!metrics.some((id) => priorMetrics.includes(id))) return null;

  const keyOf = (row: Record<string, unknown>) =>
    JSON.stringify(dimensions.map((id) => row[id] ?? null));
  const beforeByKey = new Map(before.rows.map((row) => [keyOf(row), row]));
  const afterKeys = new Set(after.rows.map(keyOf));
  if (
    beforeByKey.size !== before.rows.length ||
    afterKeys.size !== after.rows.length
  )
    return null;

  const allMetrics = new Set([...metrics, ...priorMetrics]);
  const compared = after.rows.map((row): ComparedRow => {
    const key = keyOf(row);
    const prior = beforeByKey.get(key);
    if (!prior) return { key, change: "added", before: undefined, after: row };
    const same = [...allMetrics].every((id) => sameValue(prior[id], row[id]));
    return {
      key,
      change: same ? "same" : "changed",
      before: prior,
      after: row,
    };
  });
  for (const [key, row] of beforeByKey)
    if (!afterKeys.has(key))
      compared.push({ key, change: "removed", before: row, after: undefined });
  return compared;
}

const CHANGE_WORDS: ReadonlyArray<[RowChange, string]> = [
  ["changed", "changed"],
  ["added", "new"],
  ["removed", "gone"],
  ["same", "unchanged"],
];

/** The comparison at a glance: "1 gone, 4 unchanged". */
export function comparisonSummary(rows: readonly ComparedRow[]): string {
  if (rows.every(({ change }) => change === "same"))
    return "The numbers stay the same.";
  return CHANGE_WORDS.flatMap(([change, word]) => {
    const count = rows.filter((row) => row.change === change).length;
    return count > 0 ? [`${count} ${word}`] : [];
  }).join(", ");
}
