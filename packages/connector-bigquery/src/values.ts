/** BigQuery REST cells (`{ f: [{ v }] }`) to DashFrame columns and Arrow. */
import {
  createFieldsFromColumns,
  type ConnectorQueryResult,
  type UUID,
} from "@dashframe/engine";
import type { ColumnType, Field } from "@dashframe/types";
import {
  Bool,
  Float64,
  Field as ArrowField,
  Int64,
  RecordBatch,
  Schema,
  Struct,
  Table,
  TimestampMillisecond,
  Utf8,
  makeData,
  tableToIPC,
  vectorFromArray,
  type DataType,
} from "apache-arrow";

export interface BigQueryField {
  name: string;
  type: string;
  mode?: string;
  fields?: BigQueryField[];
}

export interface BigQueryRow {
  f: { v: unknown }[];
}

/** One DashFrame column and how its cells are stored. */
export interface Column {
  name: string;
  /** BigQuery type, or REPEATED/RECORD for values kept as JSON text. */
  kind: string;
  type: ColumnType;
  source: BigQueryField;
}

/** Names that silently drop sibling columns from an Arrow table. */
const DANGEROUS_COLUMN_NAMES = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/** The API reports either the legacy or the GoogleSQL name of a type. */
const TYPE_ALIASES: Readonly<Record<string, string>> = {
  INT64: "INTEGER",
  FLOAT64: "FLOAT",
  BOOL: "BOOLEAN",
  STRUCT: "RECORD",
};

/**
 * NUMERIC and BIGNUMERIC are absent on purpose: like PostgreSQL's NUMERIC they
 * stay text, because a Float64 would round them.
 */
const COLUMN_TYPES: Readonly<Record<string, ColumnType>> = {
  INTEGER: "number",
  FLOAT: "number",
  BOOLEAN: "boolean",
  TIMESTAMP: "date",
  DATE: "date",
  DATETIME: "date",
};

const kindOf = (field: BigQueryField) =>
  field.mode === "REPEATED"
    ? "REPEATED"
    : (TYPE_ALIASES[field.type] ?? field.type);

export function columnsFrom(schema: readonly BigQueryField[]): Column[] {
  return schema
    .filter(({ name }) => !DANGEROUS_COLUMN_NAMES.has(name))
    .map((field) => {
      const kind = kindOf(field);
      return {
        name: field.name,
        kind,
        type: COLUMN_TYPES[kind] ?? "string",
        source: field,
      };
    });
}

/**
 * Whether two daily tables hold the same type under one name, including inside
 * arrays and records. Record fields may come and go, as columns may.
 */
function sameType(a: BigQueryField, b: BigQueryField): boolean {
  if (kindOf(a) !== kindOf(b)) return false;
  const element = (field: BigQueryField) =>
    kindOf({ ...field, mode: "NULLABLE" });
  if (element(a) !== element(b)) return false;
  return (a.fields ?? []).every((child) => {
    const other = b.fields?.find(({ name }) => name === child.name);
    return !other || sameType(child, other);
  });
}

export function fieldsFrom(columns: readonly Column[], tableId: UUID): Field[] {
  return createFieldsFromColumns(
    columns.map(({ name, type }) => ({ name, type })),
    tableId,
  );
}

function epochMillis(value: unknown, kind: string): number {
  const text = String(value);
  let millis: number;
  // Requested as whole microseconds (`useInt64Timestamp`).
  if (kind === "TIMESTAMP") millis = Math.floor(Number(text) / 1000);
  else if (kind === "DATE") millis = Date.parse(`${text}T00:00:00Z`);
  // A DATETIME has no zone; read it as UTC, as the rest of DashFrame does.
  else millis = Date.parse(`${text}Z`);
  if (Number.isNaN(millis)) throw new Error("SOURCE_VALUE_UNSUPPORTED");
  return millis;
}

/** Plain JSON for a nested value, so a RECORD reads by its field names. */
function nestedValue(field: BigQueryField, value: unknown): unknown {
  if (value === null || value === undefined) return null;
  const kind = kindOf(field);
  switch (kind) {
    case "REPEATED":
      return (value as { v: unknown }[]).map(({ v }) =>
        nestedValue({ ...field, mode: "NULLABLE" }, v),
      );
    case "RECORD":
      return Object.fromEntries(
        (field.fields ?? []).map((child, index) => [
          child.name,
          nestedValue(child, (value as BigQueryRow).f[index]?.v),
        ]),
      );
    case "INTEGER":
      return Number.isSafeInteger(Number(value)) ? Number(value) : value;
    case "FLOAT":
      return Number.isFinite(Number(value)) ? Number(value) : value;
    case "BOOLEAN":
      return String(value) === "true";
    case "TIMESTAMP":
      return new Date(epochMillis(value, kind)).toISOString();
    default:
      return value;
  }
}

function columnValue(field: BigQueryField, value: unknown): unknown {
  if (value === null || value === undefined) return null;
  const kind = kindOf(field);
  switch (kind) {
    case "INTEGER":
      return BigInt(String(value));
    case "FLOAT":
      return Number(value);
    case "BOOLEAN":
      return String(value) === "true";
    case "TIMESTAMP":
    case "DATE":
    case "DATETIME":
      return epochMillis(value, kind);
    case "REPEATED":
    case "RECORD":
      return JSON.stringify(nestedValue(field, value));
    default:
      return String(value);
  }
}

/**
 * Reads rows of one table into the order of `columns`. A daily table that
 * lacks a column yields nulls; one that changed its type is refused.
 */
export function rowReader(
  schema: readonly BigQueryField[],
  columns: readonly Column[],
): (row: BigQueryRow) => unknown[] {
  const positions = columns.map(({ name, source }) => {
    const index = schema.findIndex((field) => field.name === name);
    if (index >= 0 && !sameType(schema[index]!, source))
      throw new Error("SOURCE_SCHEMA_CHANGED");
    return index;
  });
  return (row) =>
    positions.map((index) =>
      index < 0 ? null : columnValue(schema[index]!, row.f[index]?.v),
    );
}

function arrowType({ kind, type }: Column): DataType {
  // Int64 keeps identifiers beyond 2^53 exact; DuckDB stores them as BIGINT.
  if (kind === "INTEGER") return new Int64();
  if (type === "number") return new Float64();
  if (type === "boolean") return new Bool();
  if (type === "date") return new TimestampMillisecond();
  return new Utf8();
}

export function toResult(
  rows: readonly unknown[][],
  columns: readonly Column[],
  fields: Field[],
): ConnectorQueryResult {
  // Not `new Table({ name: vector })`: an object moves names like "2026" first.
  const schema = new Schema(
    columns.map(
      (column) => new ArrowField(column.name, arrowType(column), true),
    ),
  );
  const data = makeData({
    type: new Struct(schema.fields),
    length: rows.length,
    nullCount: 0,
    children: schema.fields.map(
      ({ type }, index) =>
        vectorFromArray(
          rows.map((row) => row[index]),
          type,
        ).data[0]!,
    ),
  });
  const arrow = new Table(schema, new RecordBatch(schema, data));
  return {
    arrowBuffer: Buffer.from(tableToIPC(arrow)).toString("base64"),
    fieldIds: fields.map(({ id }) => id),
    fields,
    rowCount: rows.length,
  };
}
