/**
 * Profiles the columns of a stored table over every row: empty and distinct
 * counts, the range, and what a text column's values look like.
 */
import { looksLikeIdentifier } from "@dashframe/types";
import type {
  ColumnAnalysis,
  ColumnType,
  StringSemantic,
} from "@dashframe/types";

import { quoteIdentifier } from "./quoting";

export interface ColumnProfileInput {
  fieldId: string;
  /** The column's name in the table. */
  name: string;
  type: ColumnType;
}

type Row = Record<string, unknown>;
type Query = (sql: string) => Promise<Row[]>;

/** Columns per statement, so a very wide table stays within engine limits. */
const COLUMNS_PER_QUERY = 50;
/**
 * Column expressions per statement, in bytes. The hosted sandbox rejects a
 * statement over 32 KiB; the rest is room for aliases and the table name.
 */
const MAX_EXPRESSION_BYTES = 24 * 1024;
/** Leading rows searched for sample values. */
const SAMPLE_ROWS = 200;
const MAX_SAMPLES = 10;
const MAX_SAMPLE_LENGTH = 200;
/** Share of values that must have a shape for the column to have it. */
const SHAPE_THRESHOLD = 0.8;
const MAX_CATEGORIES = 50;

/** RE2 patterns, checked in this order. */
const TEXT_SHAPES = [
  ["email", "[^@\\s]+@[^@\\s]+\\.[^@\\s]+"],
  ["url", "https?://\\S+"],
  ["uuid", "[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}"],
] as const satisfies ReadonlyArray<readonly [StringSemantic, string]>;

/** Aggregates per column type; each is aliased `c<index>_<key>`. */
function aggregates({ name, type }: ColumnProfileInput) {
  const column = quoteIdentifier(name);
  const common = {
    present: `COUNT(${column})`,
    distinct: `COUNT(DISTINCT ${column})`,
  };
  switch (type) {
    case "number": {
      const value = `TRY_CAST(${column} AS DOUBLE)`;
      const finite = `FILTER (WHERE isfinite(${value}))`;
      return {
        ...common,
        min: `MIN(${value}) ${finite}`,
        max: `MAX(${value}) ${finite}`,
        zeros: `COUNT(*) FILTER (WHERE ${value} = 0)`,
      };
    }
    case "date": {
      const value = `TRY_CAST(${column} AS TIMESTAMP)`;
      const finite = `FILTER (WHERE isfinite(${value}))`;
      return {
        ...common,
        min: `epoch_ms(MIN(${value}) ${finite})`,
        max: `epoch_ms(MAX(${value}) ${finite})`,
      };
    }
    case "boolean": {
      const value = `TRY_CAST(${column} AS BOOLEAN)`;
      return {
        ...common,
        trues: `COUNT(*) FILTER (WHERE ${value})`,
        falses: `COUNT(*) FILTER (WHERE NOT ${value})`,
      };
    }
    case "string": {
      const value = `CAST(${column} AS VARCHAR)`;
      return {
        ...common,
        min: `MIN(length(${value}))`,
        max: `MAX(length(${value}))`,
        avg: `AVG(length(${value}))`,
        ...Object.fromEntries(
          TEXT_SHAPES.map(([shape, pattern]) => [
            shape,
            `COUNT(*) FILTER (WHERE regexp_full_match(trim(${value}), '${pattern}'))`,
          ]),
        ),
      };
    }
    default:
      return common;
  }
}

function textSemantic(
  name: string,
  present: number,
  cardinality: number,
  count: (key: string) => number,
): StringSemantic {
  const shape = TEXT_SHAPES.find(
    ([key]) => present > 0 && count(key) >= present * SHAPE_THRESHOLD,
  );
  if (shape) return shape[0];
  if (looksLikeIdentifier(name)) return "identifier";
  return cardinality <= MAX_CATEGORIES ? "categorical" : "text";
}

function toAnalysis(
  column: ColumnProfileInput,
  rowCount: number,
  value: (key: string) => unknown,
  sampleValues: unknown[],
): ColumnAnalysis {
  const count = (key: string) => Number(value(key) ?? 0);
  const present = count("present");
  const cardinality = count("distinct");
  const base = {
    columnName: column.name,
    fieldId: column.fieldId,
    cardinality,
    uniqueness: present === 0 ? 0 : cardinality / present,
    nullCount: rowCount - present,
    sampleValues,
  };
  const min = value("min");
  const max = value("max");
  const hasRange = typeof min === "number" && typeof max === "number";
  if (column.type === "string")
    return {
      ...base,
      dataType: "string",
      semantic: textSemantic(column.name, present, cardinality, count),
      ...(hasRange
        ? { minLength: min, maxLength: max, avgLength: count("avg") }
        : {}),
    };
  if (column.type === "boolean")
    return {
      ...base,
      dataType: "boolean",
      semantic: "boolean",
      trueCount: count("trues"),
      falseCount: count("falses"),
    };
  if (column.type === "number" && hasRange)
    return {
      ...base,
      dataType: "number",
      semantic: looksLikeIdentifier(column.name) ? "identifier" : "numerical",
      min,
      max,
      zeroCount: count("zeros"),
    };
  if (column.type === "date" && hasRange)
    return {
      ...base,
      dataType: "date",
      semantic: "temporal",
      minDate: min,
      maxDate: max,
    };
  // An all-empty number or date column has no range; a zero would be made up.
  return { ...base, dataType: "unknown", semantic: "unknown" };
}

function distinctSamples(rows: Row[], alias: string): unknown[] {
  const seen = new Set<unknown>();
  for (const row of rows) {
    const value = row[alias];
    if (value !== null && value !== undefined) seen.add(value);
    if (seen.size === MAX_SAMPLES) break;
  }
  return [...seen];
}

/** Splits columns so each chunk's statement stays within both limits. */
function chunkColumns(
  columns: readonly ColumnProfileInput[],
): ColumnProfileInput[][] {
  const encoder = new TextEncoder();
  const chunks: ColumnProfileInput[][] = [];
  let bytes = 0;
  for (const column of columns) {
    const size = encoder.encode(
      Object.values(aggregates(column)).join(""),
    ).byteLength;
    const chunk = chunks.at(-1);
    if (
      chunk &&
      chunk.length < COLUMNS_PER_QUERY &&
      bytes + size <= MAX_EXPRESSION_BYTES
    ) {
      chunk.push(column);
      bytes += size;
    } else {
      chunks.push([column]);
      bytes = size;
    }
  }
  return chunks;
}

async function profileChunk(
  source: string,
  columns: readonly ColumnProfileInput[],
  query: Query,
): Promise<ColumnAnalysis[]> {
  const selections = columns.flatMap((column, index) =>
    Object.entries(aggregates(column)).map(
      ([key, sql]) => `${sql} AS c${index}_${key}`,
    ),
  );
  const [totals = {}] = await query(
    `SELECT ${["COUNT(*) AS total", ...selections].join(", ")} FROM ${source}`,
  );
  // Only text samples feed a decision (does this look like a phone number?).
  const samples = columns.flatMap(({ name, type }, index) =>
    type === "string"
      ? [
          `left(CAST(${quoteIdentifier(name)} AS VARCHAR), ${MAX_SAMPLE_LENGTH}) AS c${index}`,
        ]
      : [],
  );
  const sampleRows = samples.length
    ? await query(
        `SELECT ${samples.join(", ")} FROM ${source} LIMIT ${SAMPLE_ROWS}`,
      )
    : [];
  const rowCount = Number(totals.total ?? 0);
  return columns.map((column, index) =>
    toAnalysis(
      column,
      rowCount,
      (key) => totals[`c${index}_${key}`],
      distinctSamples(sampleRows, `c${index}`),
    ),
  );
}

/** Exact statistics for each column, in the order given. */
export async function profileColumns(
  input: { table: string; columns: readonly ColumnProfileInput[] },
  query: Query,
): Promise<ColumnAnalysis[]> {
  const source = quoteIdentifier(input.table);
  const profiles: ColumnAnalysis[] = [];
  for (const chunk of chunkColumns(input.columns)) {
    profiles.push(...(await profileChunk(source, chunk, query)));
  }
  return profiles;
}
