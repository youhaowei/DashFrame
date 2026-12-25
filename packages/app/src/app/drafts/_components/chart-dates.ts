import { buildChartPresentation } from "@dashframe/engine";
import type {
  DateGrain,
  DateTransform,
  Insight,
  InsightPresentation,
  Visualization,
} from "@dashframe/types";

/** How an insight's charts group its dates, by field id. */
export type DateGroups = Readonly<Record<string, DateTransform>>;

function chartPresentation(insight: Insight, chart: Visualization) {
  try {
    return buildChartPresentation(
      insight,
      chart.encoding,
      chart.visualizationType,
    );
  } catch {
    // The chart itself can't be drawn, and its own card says so.
    return undefined;
  }
}

/**
 * The date grouping an insight's charts share. A chart adds days up per month
 * without changing its insight, so the insight's own rows would be days that
 * nobody can check against the chart. Charts that disagree on a date, or show
 * it ungrouped, leave it as the insight has it.
 */
export function chartDateGroups(
  insight: Insight,
  charts: Iterable<Visualization>,
): DateGroups {
  const groups = new Map<string, DateTransform | null>();
  for (const chart of charts) {
    if (chart.insightId !== insight.id) continue;
    const shown = chartPresentation(insight, chart);
    for (const id of shown?.dimensions ?? []) {
      const group = shown?.transforms?.[id] ?? null;
      const known = groups.get(id);
      const agreed =
        known === undefined || JSON.stringify(known) === JSON.stringify(group);
      groups.set(id, agreed ? group : null);
    }
  }
  return Object.fromEntries(
    [...groups].flatMap(([id, group]) => (group ? [[id, group]] : [])),
  );
}

/** Asks the host for every group of the insight, with its dates grouped. */
export function groupedPresentation(
  insight: Insight,
  groups: DateGroups,
): InsightPresentation | undefined {
  // Only a metric can be added up again per period.
  if (insight.metrics.length === 0) return undefined;
  const transforms = Object.fromEntries(
    Object.entries(groups).filter(([id]) =>
      insight.selectedFields.includes(id),
    ),
  );
  if (Object.keys(transforms).length === 0) return undefined;
  return { dimensions: insight.selectedFields, transforms };
}

const GRAINS: Readonly<Record<string, DateGrain>> = {
  year: "year",
  yearMonth: "month",
  yearWeek: "week",
  yearMonthDay: "day",
};

/** The calendar period a grouping keeps; undefined when it combines years. */
export function groupGrain(group: DateTransform): DateGrain | undefined {
  return group.kind === "temporal" ? GRAINS[group.aggregation] : undefined;
}

const PERIOD_NAMES = {
  monthName: "month of the year",
  dayOfWeek: "day of the week",
  quarter: "quarter of the year",
} as const;

/** "month", or "month and year" when two dates are grouped differently. */
export function periodNames(presentation: InsightPresentation): string {
  const names = Object.values(presentation.transforms ?? {}).map((group) =>
    group.kind === "categorical"
      ? PERIOD_NAMES[group.groupBy]
      : (groupGrain(group) ?? "date"),
  );
  return [...new Set(names)].join(" and ");
}
