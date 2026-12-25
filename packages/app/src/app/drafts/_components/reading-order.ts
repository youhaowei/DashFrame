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
