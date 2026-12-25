/**
 * The SQL that reads a chart's rows. It depends on what the chart shows, not
 * on what draws it, so any renderer can use the result.
 */
import { chartTypeDraws } from "@dashframe/types";
import type { ChartEncoding, VisualizationType } from "@dashframe/types";

import { quoteIdentifier } from "./quoting";

export type ChartChannel = "x" | "y" | "color" | "size";

export interface ChartQueryInput {
  /** The result frame's table name. */
  table: string;
  visualizationType: VisualizationType;
  /** Needs both x and y. */
  encoding: ChartEncoding;
  /** Skip a report's subtotal rows. */
  detailRowsOnly?: boolean;
}

interface ChartExpression {
  sql: string;
  kind: "column" | "date" | "aggregate";
}

const AGGREGATE = /^(sum|avg|count|min|max|median|mode|first|last)\((.+)\)$/i;
const COUNT_DISTINCT = /^count_distinct\((.+)\)$/i;
const DATE_TRANSFORM = /^(date_trunc|monthname|dayname|quarter)\([^)]+\)$/i;

function argumentSql(name: string): string {
  return name === "*" || /^".*"$/.test(name) ? name : quoteIdentifier(name);
}

/** Reads a resolved encoding value: a column, date transform or aggregate. */
export function chartExpression(value: string): ChartExpression {
  if (DATE_TRANSFORM.test(value)) return { sql: value, kind: "date" };
  const distinct = COUNT_DISTINCT.exec(value);
  if (distinct)
    return {
      sql: `count(DISTINCT ${argumentSql(distinct[1]!)})::DOUBLE`,
      kind: "aggregate",
    };
  const call = AGGREGATE.exec(value);
  if (!call) return { sql: quoteIdentifier(value), kind: "column" };
  const sql = `${call[1]}(${argumentSql(call[2]!)})`;
  // DuckDB widens these past what a JavaScript number holds.
  const widens = /^(sum|count)$/i.test(call[1]!);
  return { sql: widens ? `${sql}::DOUBLE` : sql, kind: "aggregate" };
}

const connectsPoints = (type: VisualizationType) =>
  type === "line" || type === "areaY";

/** One row per mark, each column named after its channel. */
export function buildChartQuery(input: ChartQueryInput): {
  sql: string;
  channels: ChartChannel[];
} {
  const { encoding, visualizationType: type } = input;
  const channels = (["x", "y", "color", "size"] as const).filter(
    (channel) =>
      encoding[channel] && (channel !== "size" || chartTypeDraws(type, "size")),
  );
  const parts = channels.map((channel) => ({
    channel,
    ...chartExpression(encoding[channel]!),
  }));
  const selected = parts.map((part) => `${part.sql} AS "${part.channel}"`);
  const groups = parts.filter((part) => part.kind !== "aggregate");
  const sql = [
    `SELECT ${selected.join(", ")}`,
    `FROM ${quoteIdentifier(input.table)}`,
    input.detailRowsOnly && `WHERE "__report_grouping" = 0`,
    groups.length > 0 &&
      groups.length < parts.length &&
      `GROUP BY ${groups.map((part) => part.sql).join(", ")}`,
    // By position, because the table may have its own column named "x".
    connectsPoints(type) && "ORDER BY 1",
  ]
    .filter(Boolean)
    .join(" ");
  return { sql, channels };
}

/**
 * The same line or area from far fewer points: per pixel column, the first,
 * last, lowest and highest one (the M4 method). Undefined when the chart
 * can't be thinned without changing its shape.
 */
export function buildThinnedChartQuery(
  input: ChartQueryInput,
  xKind: "date" | "number",
  pixels: number,
): string | undefined {
  const { encoding, visualizationType: type } = input;
  if (!connectsPoints(type)) return undefined;
  const hasColor = !!encoding.color;
  if (hasColor && chartExpression(encoding.color!).kind === "aggregate")
    return undefined;
  const { sql } = buildChartQuery(input);
  const position = xKind === "date" ? `epoch("x")` : `"x"::DOUBLE`;
  const drawn = `FROM (${sql}) WHERE "x" IS NOT NULL AND "y" IS NOT NULL`;

  // Areas stack, so what shows is the total at each x. Points are picked from
  // that outline, and every series keeps the same x values.
  const stacked = type === "areaY";
  const series = hasColor ? `, "color"` : "";
  const points = stacked
    ? `SELECT "x", sum("y")::DOUBLE AS "y"${series} ${drawn} GROUP BY ALL`
    : `SELECT * ${drawn}`;
  const outline =
    stacked && hasColor
      ? `SELECT "x", sum("y") AS "y" FROM points GROUP BY "x"`
      : "SELECT * FROM points";
  const split = stacked ? "" : series;
  const picked = `WITH points AS (${points}), outline AS (${outline}),
span AS (SELECT min(${position}) AS lo, max(${position}) AS hi FROM outline),
picked AS (
  SELECT unnest([
    {'x': min("x"), 'y': arg_min("y", "x")},
    {'x': max("x"), 'y': arg_max("y", "x")},
    {'x': arg_min("x", "y"), 'y': min("y")},
    {'x': arg_max("x", "y"), 'y': max("y")}
  ]) AS point${split}
  FROM (
    SELECT outline.*, floor((${position} - lo) / nullif(hi - lo, 0) * ${pixels}) AS pixel
    FROM outline, span
  )
  GROUP BY pixel${split}
)`;
  return stacked && hasColor
    ? `${picked}
SELECT * FROM points WHERE "x" IN (SELECT point.x FROM picked) ORDER BY "x"`
    : `${picked}
SELECT DISTINCT point.x AS "x", point.y AS "y"${split} FROM picked ORDER BY 1`;
}
