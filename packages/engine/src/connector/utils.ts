import type {
  ColumnType,
  Field,
  SourceSchema,
  TableColumn,
  UUID,
} from "@dashframe/types";
import { defineColumnTypeMap } from "../column-type-map";

export type ConnectorColumn = {
  name: string;
  type: ColumnType;
};

export type SystemFieldInput = {
  name: string;
  type: ColumnType;
  columnName?: string;
  isIdentifier?: boolean;
  isReference?: boolean;
};

type PrimitiveValue = boolean | number | string;

function validCalendar(year: number, month: number, day: number) {
  return (
    year >= 100 &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= new Date(Date.UTC(year, month, 0)).getUTCDate()
  );
}

const months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");

function isMailDate(value: string) {
  const date = value.replace(/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s+/i, "");
  const match =
    /^(\d{1,2}) ([a-z]{3}) (\d{4}) \d{2}:\d{2}(?::\d{2})? (?:[a-z]{2,3}|[+-]\d{4})$/i.exec(
      date,
    );
  return (
    !!match &&
    validCalendar(
      Number(match[3]),
      months.indexOf(match[2]!.toLowerCase()) + 1,
      Number(match[1]),
    )
  );
}

// Date.parse also accepts arbitrary prefixes and normalizes February 30.
export function isDateString(input: string): boolean {
  const value = input.trim();
  if (!Number.isFinite(Date.parse(value))) return false;
  if (value.includes(" ") && /[a-z]{3}/i.test(value)) return isMailDate(value);
  const [calendar, time, extra] = value.split(/[T ]/i);
  if (!calendar || extra !== undefined) return false;
  if (time !== undefined) {
    const clock = time.replace(/(?:Z|[+-]\d{2}(?::?\d{2})?)$/i, "");
    if (!/^\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(clock)) return false;
  }
  const iso = /^(\d{4})([-/])(\d{1,2})\2(\d{1,2})$/.exec(calendar);
  const us = iso ? null : /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(calendar);
  if (!iso && !us) return false;
  const year = Number(iso?.[1] ?? us?.[3]);
  const month = Number(iso?.[3] ?? us?.[1]);
  const day = Number(iso?.[4] ?? us?.[2]);
  return validCalendar(year, month, day);
}

/**
 * A calendar month written `2024-01`. Codes share the shape, so only years a
 * dataset plausibly covers count, and callers must check the whole column.
 */
export function isIsoMonth(input: string): boolean {
  return /^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])$/.test(input);
}

export function inferStringColumnType(value: string | undefined): ColumnType {
  if (!value?.length) return "unknown";
  if (!Number.isNaN(Number(value))) return "number";
  const normalized = value.toLowerCase().trim();
  if (
    normalized === "true" ||
    normalized === "false" ||
    normalized === "yes" ||
    normalized === "no" ||
    normalized === "y" ||
    normalized === "n"
  ) {
    return "boolean";
  }
  if (isDateString(value)) return "date";
  return "string";
}

export function parseStringValueByType(
  raw: string | undefined,
  type: ColumnType,
): unknown {
  if (raw === undefined || raw === "") {
    return null;
  }

  return STRING_VALUE_PARSERS[type](raw);
}

const STRING_VALUE_PARSERS = defineColumnTypeMap({
  number: (raw: string): unknown => {
    const numeric = Number(raw);
    return Number.isNaN(numeric) ? null : numeric;
  },
  boolean: (raw: string): unknown => {
    const normalized = raw.toLowerCase().trim();
    if (normalized === "true" || normalized === "1") return true;
    if (normalized === "false" || normalized === "0") return false;
    if (normalized === "yes" || normalized === "y") return true;
    if (normalized === "no" || normalized === "n") return false;
    return null;
  },
  date: (raw: string): unknown => {
    const date = new Date(raw);
    return Number.isNaN(date.getTime()) ? null : date;
  },
  string: (raw: string): unknown => raw,
  unknown: (raw: string): unknown => raw,
});

export function parsePrimitiveBoolean(
  raw: boolean | number | string | null,
): boolean {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "string") {
    const normalized = raw.toLowerCase().trim();
    return (
      normalized === "true" ||
      normalized === "1" ||
      normalized === "yes" ||
      normalized === "y"
    );
  }
  return typeof raw === "number" && raw === 1;
}

function parsePrimitiveDate(raw: PrimitiveValue): Date | null {
  if (typeof raw === "number") {
    const timestamp = Math.abs(raw) < 1_000_000_000_000 ? raw * 1000 : raw;
    const date = new Date(timestamp);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  if (typeof raw === "string") {
    // isDateString ignores the padding; Date drops or shifts padded ISO dates.
    const date = new Date(raw.trim());
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

/**
 * The type of a JSON column once it also holds `value`; start from undefined
 * and pass every value. Values that disagree make the column text, because
 * reading them as any other type would drop some. Null and "" say nothing, so
 * a column of only those stays undefined.
 */
export function widenPrimitiveType(
  type: ColumnType | undefined,
  value: PrimitiveValue | null,
): ColumnType | undefined {
  if (type === "string" || value === null || value === "") return type;
  const own = primitiveType(value);
  return type === undefined || type === own ? own : "string";
}

function primitiveType(value: PrimitiveValue): ColumnType {
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  return isDateString(value) || isIsoMonth(value) ? "date" : "string";
}

export function parsePrimitiveValueByType(
  raw: boolean | number | string | null,
  type: ColumnType,
): unknown {
  // Only text can hold an empty string; `Number("")` would make it 0.
  if (raw === null || (raw === "" && type !== "string")) {
    return null;
  }

  return PRIMITIVE_VALUE_PARSERS[type](raw);
}

const PRIMITIVE_VALUE_PARSERS = defineColumnTypeMap({
  number: (raw: PrimitiveValue): unknown => {
    if (typeof raw === "number") {
      return raw;
    }
    const numeric = Number(raw);
    return Number.isNaN(numeric) ? null : numeric;
  },
  boolean: (raw: PrimitiveValue): unknown => parsePrimitiveBoolean(raw),
  date: (raw: PrimitiveValue): unknown => parsePrimitiveDate(raw),
  string: (raw: PrimitiveValue): unknown => String(raw),
  unknown: (raw: PrimitiveValue): unknown => String(raw),
});

export function detectPrimaryKeyColumn(
  columns: { name: string }[],
): string | undefined {
  return columns.find((col) => /^_?id$/i.test(col.name))?.name;
}

export function createSourceSchema(
  columns: TableColumn[],
  lastSyncedAt: number = Date.now(),
): SourceSchema {
  return {
    columns,
    version: 1,
    lastSyncedAt,
  };
}

export function createFieldsFromColumns(
  columns: ConnectorColumn[],
  tableId: UUID,
  systemFields: SystemFieldInput[] = [],
): Field[] {
  return [
    ...systemFields.map((field) => ({
      id: crypto.randomUUID(),
      name: field.name,
      tableId,
      columnName: field.columnName,
      type: field.type,
      isIdentifier: field.isIdentifier,
      isReference: field.isReference,
    })),
    ...columns.map((col) => ({
      id: crypto.randomUUID(),
      name: col.name,
      tableId,
      columnName: col.name,
      type: col.type,
    })),
  ];
}
