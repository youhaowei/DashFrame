/**
 * How many marks a chart would draw from its result frame, and whether a
 * person could read them. The host answers agents with it and the app decides
 * with it whether to draw, so both apply one rule.
 */
import { CHART_MARK_LIMITS } from "@dashframe/types";
import type { TemporalAggregation, VisualizationType } from "@dashframe/types";

import { quoteIdentifier } from "./quoting";

/** Calendar grains from fine to coarse, with the date transform for each. */
export const DATE_GRAINS = [
  { grain: "day", aggregation: "yearMonthDay" },
  { grain: "week", aggregation: "yearWeek" },
  { grain: "month", aggregation: "yearMonth" },
  { grain: "year", aggregation: "year" },
] as const satisfies ReadonlyArray<{
  grain: string;
  aggregation: TemporalAggregation;
}>;

type DateGrain = (typeof DATE_GRAINS)[number]["grain"];

type AxisKind = "date" | "number" | "other";

export interface ChartDensity {
  mark: "bar" | "point";
  count: number;
  limit: number;
  tooDense: boolean;
  x: AxisKind;
  y: AxisKind;
  /** For too many bars along a date axis: its span, and the bars per grain. */
  dates?: { from: string; to: string; counts: Record<DateGrain, number> };
}

export interface ChartDensityInput {
  /** The result frame's table name. */
  table: string;
  visualizationType: VisualizationType;
  /** Trusted SQL expressions: a quoted column, or a date transform of one. */
  x: string;
  y: string;
  /** Skip a report's subtotal rows, as the chart does. */
  detailRowsOnly?: boolean;
}

type Row = Record<string, unknown>;

function axisKind(duckdbType: unknown): AxisKind {
  if (typeof duckdbType !== "string") return "other";
  if (/^(DATE|TIMESTAMP)/.test(duckdbType)) return "date";
  return /^(U?(TINY|SMALL|BIG|HUGE)?INT(EGER)?|FLOAT|DOUBLE|DECIMAL)/.test(
    duckdbType,
  )
    ? "number"
    : "other";
}

/** Undefined when the chart type has no limit. */
export async function measureChartDensity(
  input: ChartDensityInput,
  query: (sql: string) => Promise<Row[]>,
): Promise<ChartDensity | undefined> {
  const limits = CHART_MARK_LIMITS[input.visualizationType];
  if (!limits) return undefined;
  const { x, y } = input;
  const source = `FROM ${quoteIdentifier(input.table)}${
    input.detailRowsOnly ? ' WHERE "__report_grouping" = 0' : ""
  }`;
  const axis = input.visualizationType === "barX" ? y : x;
  const marks =
    limits.mark === "bar"
      ? `COUNT(DISTINCT ${axis})`
      : `COUNT(*) FILTER (WHERE (${x}) IS NOT NULL AND (${y}) IS NOT NULL)`;
  const [row = {}] = await query(
    `SELECT ${marks} AS marks, ANY_VALUE(typeof(${x})) AS x_type, ANY_VALUE(typeof(${y})) AS y_type ${source}`,
  );
  const count = Number(row.marks ?? 0);
  const density: ChartDensity = {
    ...limits,
    count,
    tooDense: count > limits.limit,
    x: axisKind(row.x_type),
    y: axisKind(row.y_type),
  };
  const axisIsDate =
    density[input.visualizationType === "barX" ? "y" : "x"] === "date";
  if (!density.tooDense || limits.mark !== "bar" || !axisIsDate) return density;

  const grains = DATE_GRAINS.map(
    ({ grain }) =>
      `COUNT(DISTINCT date_trunc('${grain}', ${axis})) AS "${grain}"`,
  ).join(", ");
  const [span = {}] = await query(
    `SELECT CAST(MIN(${axis}) AS VARCHAR) AS "from", CAST(MAX(${axis}) AS VARCHAR) AS "to", ${grains} ${source}`,
  );
  return {
    ...density,
    dates: {
      from: String(span.from).slice(0, 10),
      to: String(span.to).slice(0, 10),
      counts: Object.fromEntries(
        DATE_GRAINS.map(({ grain }) => [grain, Number(span[grain])]),
      ) as Record<DateGrain, number>,
    },
  };
}
