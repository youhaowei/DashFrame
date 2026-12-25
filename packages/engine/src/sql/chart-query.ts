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

/** The order series stack in: the chosen order first, then by name. */
function stackOrder({ seriesOrder }: ChartEncoding): string {
  if (!seriesOrder?.length) return `"color" NULLS LAST`;
  const names = seriesOrder.map((name) => `'${name.replaceAll("'", "''")}'`);
  return `list_position([${names.join(", ")}], "color"::VARCHAR) NULLS LAST, "color" NULLS LAST`;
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
  const drawn = `FROM (${sql}) WHERE "x" IS NOT NULL`;
  const series = hasColor ? `, "color"` : "";

  // An area has no gaps: a missing value has no height.
  const isArea = type === "areaY";
  const points = isArea
    ? `SELECT "x", coalesce(sum("y"), 0)::DOUBLE AS "y"${series} ${drawn} GROUP BY ALL`
    : `SELECT * ${drawn}`;
  // What shows in a stack is each series' upper edge, not its own value.
  // Values below zero stack downwards on their own.
  const isStack = isArea && hasColor;
  const order = isStack ? stackOrder(encoding) : "";
  const outline = isStack
    ? `SELECT "x", "color", sum("y") OVER (PARTITION BY "x", "y" < 0 ORDER BY ${order}) AS "y" FROM points`
    : "SELECT * FROM points";
  // An empty point before the first or after the last value of a pixel column
  // stays, because it breaks the line there.
  const present = `FILTER ("y" IS NOT NULL)`;
  const empty = (end: "min" | "max") =>
    `{'x': CASE WHEN ${end}("x") IS DISTINCT FROM ${end}("x") ${present} THEN ${end}("x") END, 'y': NULL}`;
  const picked = `WITH points AS (${points}), outline AS (${outline}),
span AS (SELECT min(${position}) AS lo, max(${position}) AS hi FROM outline),
picked AS (
  SELECT unnest([
    {'x': min("x") ${present}, 'y': arg_min("y", "x")},
    {'x': max("x") ${present}, 'y': arg_max("y", "x")},
    {'x': arg_min("x", "y"), 'y': min("y")},
    {'x': arg_max("x", "y"), 'y': max("y")},
    ${empty("min")},
    ${empty("max")}
  ]) AS point${series}
  FROM (
    SELECT outline.*, floor((${position} - lo) / nullif(hi - lo, 0) * ${pixels}) AS pixel
    FROM outline, span
  )
  GROUP BY pixel${series}
)`;
  // Every series in a stack keeps the same x values, or the edges won't meet.
  return isStack
    ? `${picked}
SELECT * FROM points WHERE "x" IN (SELECT point.x FROM picked) ORDER BY "x", ${order}`
    : `${picked}
SELECT DISTINCT point.x AS "x", point.y AS "y"${series} FROM picked WHERE point.x IS NOT NULL ORDER BY 1`;
}
