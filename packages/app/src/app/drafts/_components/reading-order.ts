import { fieldIdToColumnAlias } from "@dashframe/engine";
import type { Insight } from "@dashframe/types";

/**
 * The insight with its groups in order when it asks for none. The host returns
 * an unsorted result in any order, so the first rows would be a random pick
 * that changes on every load. An insight with a limit is left alone: there the
 * order decides which groups are kept, not only how they read.
 */
export function inReadingOrder(insight: Insight): Insight {
  if (insight.sorts?.length || insight.reporting?.limit !== undefined)
    return insight;
  const pivoted = new Set(insight.reporting?.pivotFields);
  const groups = insight.selectedFields.filter((id) => !pivoted.has(id));
  if (groups.length === 0) return insight;
  return {
    ...insight,
    sorts: groups.map((id) => ({
      field: fieldIdToColumnAlias(id),
      direction: "asc",
    })),
  };
}

type Row = Record<string, unknown>;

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
  return rows.toSorted((a, b) => {
    for (const column of columns) {
      const order = compare(a[column], b[column]);
      if (order !== 0) return order;
    }
    return 0;
  });
}
