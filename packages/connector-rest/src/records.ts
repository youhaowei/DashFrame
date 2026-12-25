/** Finds lists of records in a JSON response and shapes them into a table. */
import {
  isDateString,
  isIsoMonth,
  parsePrimitiveValueByType,
  type ColumnType,
} from "@dashframe/engine";
import {
  Bool,
  Field,
  Float64,
  RecordBatch,
  Schema,
  Struct,
  Table,
  TimestampMillisecond,
  Utf8,
  makeData,
  vectorFromArray,
  type DataType,
} from "apache-arrow";
import { restFailure } from "./failures.js";

type JsonObject = Record<string, unknown>;
type Primitive = string | number | boolean | null;

const MAX_LIST_DEPTH = 4;
const MAX_LISTS = 50;
const MAX_COLUMNS = 1024;
/** Missing keys become nulls, so bound the dense table before building it. */
const MAX_CELLS = 2_000_000;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRecordList(value: unknown): value is JsonObject[] {
  return Array.isArray(value) && value.length > 0 && value.every(isObject);
}

/** A list's place in the response: `$` for the root, `$/data/items` below it. */
export function listId(path: readonly string[]): string {
  return ["$", ...path]
    .map((key) => key.replaceAll("~", "~0").replaceAll("/", "~1"))
    .join("/");
}

export function parseListId(id: string): string[] {
  const [root, ...keys] = id.split("/");
  if (root !== "$") throw restFailure("REST_NO_RECORDS");
  return keys.map((key) => key.replaceAll("~1", "/").replaceAll("~0", "~"));
}

export function valueAt(data: unknown, path: readonly string[]): unknown {
  let current = data;
  for (const key of path) {
    if (!isObject(current) || !Object.hasOwn(current, key)) return undefined;
    current = current[key];
  }
  return current;
}

interface Node {
  path: string[];
  value: unknown;
}

function childrenOf({ path, value }: Node): Node[] {
  if (!isObject(value)) return [];
  return Object.entries(value).map(([key, child]) => ({
    path: [...path, key],
    value: child,
  }));
}

/** Every list of records in a response, nearest the root first. */
export function findRecordLists(
  data: unknown,
): { path: string[]; records: JsonObject[] }[] {
  const found: { path: string[]; records: JsonObject[] }[] = [];
  let level: Node[] = [{ path: [], value: data }];
  for (let depth = 0; depth <= MAX_LIST_DEPTH; depth++) {
    for (const { path, value } of level)
      if (isRecordList(value)) found.push({ path, records: value });
    level = level.flatMap(childrenOf);
  }
  return found.slice(0, MAX_LISTS);
}

/**
 * The list a page holds at `path`. Later pages may omit it once it has run out.
 * On the first page that means the response changed, not that it is empty.
 */
export function recordsAt(
  data: unknown,
  path: readonly string[],
  mayOmit: boolean,
): JsonObject[] {
  const found = valueAt(data, path);
  if (found === undefined && !mayOmit) throw restFailure("REST_NO_RECORDS");
  const list = found ?? [];
  if (!Array.isArray(list) || !list.every(isObject))
    throw restFailure("REST_NO_RECORDS");
  return list;
}

/**
 * A record's values under their column names. Nested objects become `address.city` columns. Arrays stay
 * whole as JSON text: a column per element would make the columns depend on the
 * longest array of the day, and a refresh would then no longer match.
 */
export function flattenRecord(record: JsonObject): [string, Primitive][] {
  const values: [string, Primitive][] = [];
  const visit = (value: JsonObject, prefix: string) => {
    for (const [key, child] of Object.entries(value)) {
      const name = prefix + key;
      // Arrow silently drops the other columns when one has this name.
      if (name === "__proto__") continue;
      if (Array.isArray(child)) values.push([name, JSON.stringify(child)]);
      else if (isObject(child)) visit(child, `${name}.`);
      else values.push([name, child as Primitive]);
    }
  };
  visit(record, "");
  return values;
}

function toRow(record: JsonObject): Map<string, Primitive> {
  const values = flattenRecord(record);
  const row = new Map(values);
  // `{ "a.b": 1, a: { b: 2 } }` would otherwise lose one of its values.
  if (row.size !== values.length) throw restFailure("REST_COLUMN_CLASH");
  return row;
}

export interface RecordTable {
  columns: { name: string; type: ColumnType }[];
  rows: Record<string, unknown>[];
}

function typeOf(value: Exclude<Primitive, null>): ColumnType {
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  return isDateString(value) || isIsoMonth(value) ? "date" : "string";
}

/** An empty string says "nothing here", whatever the column holds. */
const isBlank = (value: Primitive): value is null | "" =>
  value === null || value === "";

/** `{ address: null }` next to `{ address: { city } }` is not a column. */
function dropEmptyParents(types: Map<string, Set<ColumnType>>): void {
  const parents = new Set<string>();
  for (const name of types.keys())
    for (let dot = name.indexOf("."); dot > 0; dot = name.indexOf(".", dot + 1))
      parents.add(name.slice(0, dot));
  for (const parent of parents)
    if (types.get(parent)?.size === 0) types.delete(parent);
}

/** Column names in order of appearance, with the types their values share. */
function inferColumns(rows: Map<string, Primitive>[]) {
  const types = new Map<string, Set<ColumnType>>();
  for (const row of rows) {
    for (const [name, value] of row) {
      const seen = types.get(name) ?? new Set();
      types.set(name, seen);
      if (!isBlank(value)) seen.add(typeOf(value));
    }
    if (types.size > MAX_COLUMNS || types.size * rows.length > MAX_CELLS)
      throw restFailure("REST_TOO_LARGE");
  }
  dropEmptyParents(types);
  return types;
}

/**
 * Shapes records into typed rows. With `saved`, the result has exactly those
 * columns: keys that appeared later are left out, and a column that vanished or
 * changed type is an error rather than a column of nulls.
 */
export function toTable(
  records: readonly JsonObject[],
  saved?: RecordTable["columns"],
): RecordTable {
  const flat = records.map(toRow);
  const found = inferColumns(flat);
  const columns =
    saved ??
    [...found].map(([name, seen]) => ({
      name,
      // Values that disagree are kept as text instead of dropping some.
      type: seen.size === 1 ? [...seen][0]! : ("string" as const),
    }));
  if (saved && records.length > 0)
    for (const { name, type } of saved) {
      const seen = found.get(name);
      if (!seen || (type !== "string" && [...seen].some((t) => t !== type)))
        throw new Error("SOURCE_SCHEMA_CHANGED");
    }
  const rows = flat.map((row) =>
    Object.fromEntries(
      columns.map(({ name, type }) => {
        const value = row.get(name) ?? null;
        return [
          name,
          type !== "string" && isBlank(value)
            ? null
            : parsePrimitiveValueByType(value, type),
        ];
      }),
    ),
  );
  return { columns, rows };
}

function arrowType(type: ColumnType): DataType {
  if (type === "number") return new Float64();
  if (type === "boolean") return new Bool();
  if (type === "date") return new TimestampMillisecond();
  return new Utf8();
}

export function toArrow({ columns, rows }: RecordTable): Table {
  // Not `new Table({ name: vector })`: an object moves names like "2026" first.
  const schema = new Schema(
    columns.map(({ name, type }) => new Field(name, arrowType(type), true)),
  );
  const data = makeData({
    type: new Struct(schema.fields),
    length: rows.length,
    nullCount: 0,
    children: schema.fields.map(
      ({ name, type }) =>
        vectorFromArray(
          rows.map((row) => row[name]),
          type,
        ).data[0]!,
    ),
  });
  return new Table(schema, new RecordBatch(schema, data));
}
