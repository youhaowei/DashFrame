import { fieldIdToColumnAlias } from "@dashframe/engine";
import type { Insight } from "@dashframe/types";

/**
 * The insight with its groups in order when it asks for none. The host returns
 * an unsorted result in any order, so the first rows would be a random pick
 * that changes on every load. An insight with a limit is left alone: there the
 * order decides which groups are kept, not only how they read. With its dates
 * `grouped` for a chart, its own order would be that of single dates, so it is
 * replaced by the timeline the chart shows.
 */
export function inReadingOrder(insight: Insight, grouped = false): Insight {
  if (
    (insight.sorts?.length && !grouped) ||
    insight.reporting?.limit !== undefined
  )
    return insight;
  const columns = readingColumns(insight);
  if (columns.length === 0) return insight;
  return {
    ...insight,
    sorts: columns.map((field) => ({ field, direction: "asc" })),
  };
}

/** The columns that name a row; pivoted groups run across, not down. */
export function readingColumns(insight: Insight): string[] {
  const pivoted = new Set(insight.reporting?.pivotFields);
  return insight.selectedFields
    .filter((id) => !pivoted.has(id))
    .map(fieldIdToColumnAlias);
}

/** Names that read in calendar order, as the host spells them. */
const CALENDAR = [
  "January February March April May June July August September October November December",
  "Monday Tuesday Wednesday Thursday Friday Saturday Sunday",
].map((names) => names.split(" "));

type Row = Record<string, unknown>;

/**
 * What a column's values are ordered by: their place in the calendar when all
 * of them are month or weekday names, else the values themselves. One rule per
 * column, because mixing the two gives no order at all.
 */
function orderKey(rows: readonly Row[], column: string) {
  const names = CALENDAR.find((calendar) =>
    rows.every(
      ({ [column]: value }) =>
        value === null ||
        value === undefined ||
        calendar.includes(String(value)),
    ),
  );
  return (row: Row): unknown => {
    const value = row[column];
    return names && value !== null && value !== undefined
      ? names.indexOf(String(value))
      : value;
  };
}

function compare(a: unknown, b: unknown): number {
  const [left, right] = [a ?? null, b ?? null];
  if (left === right) return 0;
  // An empty group reads last, as the host returns it.
  if (left === null) return 1;
  if (right === null) return -1;
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

/**
 * Rows by every column in turn. The host sorts by the first key only, which
 * leaves the regions of one day in any order.
 */
export function orderRows(
  rows: readonly Row[],
  columns: readonly string[],
): Row[] {
  const keys = columns.map((column) => orderKey(rows, column));
  return rows.toSorted((a, b) => {
    for (const key of keys) {
      const order = compare(key(a), key(b));
      if (order !== 0) return order;
    }
    return 0;
  });
}
