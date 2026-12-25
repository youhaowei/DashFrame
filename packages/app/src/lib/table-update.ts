import {
  fieldColumnName,
  sampleColumnValues,
} from "@/app/data-sources/[sourceId]/_components/TablePreview";
import type { FileParseResult, FileTable } from "@dashframe/engine";
import {
  getFieldSensitivity,
  suggestSensitivityFromValues,
  type DataTable,
  type Field,
} from "@dashframe/types";

/** Enough to compare a column with its past, however many values it has. */
const COMPARED_VALUES = 5_000;
const SHOWN_VALUES = 3;

/** A column agents may read today, and what the file now holds under its name. */
export interface ReadableColumn {
  field: Field;
  values: string[];
  /** Why the earlier decision may not fit the new values. */
  warning?: string;
}

/** What replacing a table's rows with a file's would change. */
export interface TableUpdatePlan {
  table: DataTable;
  rowsBefore?: number;
  rowsAfter: number;
  /** Names of columns the table has and the file does not. */
  missing: string[];
  /** Names of columns only the file has. */
  added: string[];
  readable: ReadableColumn[];
}

/**
 * Whether numbers or dates look like something else entirely. New figures and
 * later dates are what an update is for, so only a range that shares nothing
 * with the old one counts, and a date range only when it went back in time.
 */
function rangeMoved(
  type: Field["type"],
  oldValues: readonly unknown[],
  newValues: readonly unknown[],
): boolean {
  const range = (values: readonly unknown[]) =>
    values.reduce<[number, number]>(
      ([low, high], value) => {
        const at = value instanceof Date ? value.getTime() : Number(value);
        return value !== null && Number.isFinite(at)
          ? [Math.min(low, at), Math.max(high, at)]
          : [low, high];
      },
      [Infinity, -Infinity],
    );
  const [oldLow, oldHigh] = range(oldValues);
  const [newLow, newHigh] = range(newValues);
  if (oldLow > oldHigh || newLow > newHigh) return false;
  return newHigh < oldLow || (type === "number" && newLow > oldHigh);
}

function columnWarning(
  before: Field,
  after: Field,
  oldValues: string[],
  newValues: string[],
  raw: { before: readonly unknown[]; after: readonly unknown[] },
): string | undefined {
  if (before.type !== after.type)
    return `Was ${before.type}, now ${after.type}.`;
  if (newValues.length === 0) return "No values in the file.";
  if (oldValues.length === 0) return "No earlier values to compare with.";
  if (after.type === "number" || after.type === "date")
    return rangeMoved(after.type, raw.before, raw.after)
      ? "The values are in a different range than before."
      : undefined;
  if (after.type === "boolean") return undefined;
  const known = suggestSensitivityFromValues(oldValues);
  const suggested = suggestSensitivityFromValues(newValues).find(
    (reason) => !known.includes(reason),
  );
  if (suggested) return `Likely sensitive. ${suggested}.`;
  const seen = new Set(oldValues);
  if (!newValues.some((value) => seen.has(value)))
    return "None of the earlier values are in the file.";
  return undefined;
}

export function planTableUpdate(
  table: DataTable,
  file: Pick<FileParseResult, "fields" | "rowCount" | "columnValues">,
  stored: { rows: readonly Record<string, unknown>[]; rowCount?: number },
): TableUpdatePlan {
  const inFile = new Map(
    file.fields.map((field) => [fieldColumnName(field), field]),
  );
  const inTable = new Set(table.fields.map(fieldColumnName));
  const readable = table.fields.flatMap((field): ReadableColumn[] => {
    const after = inFile.get(fieldColumnName(field));
    if (!after || getFieldSensitivity(field) !== "cleared") return [];
    const column = fieldColumnName(after);
    const fileValues = file.columnValues?.[column] ?? [];
    const values = sampleColumnValues(
      fileValues.map((value) => ({ [column]: value })),
      after,
      COMPARED_VALUES,
    );
    const warning = columnWarning(
      field,
      after,
      sampleColumnValues(stored.rows, field, COMPARED_VALUES),
      values,
      {
        before: stored.rows.map((row) => row[column]),
        after: fileValues,
      },
    );
    return [
      {
        field: { ...field, type: after.type },
        values: values.slice(0, SHOWN_VALUES),
        ...(warning ? { warning } : {}),
      },
    ];
  });
  return {
    table,
    rowsBefore: stored.rowCount,
    rowsAfter: file.rowCount,
    missing: table.fields
      .filter((field) => !inFile.has(fieldColumnName(field)))
      .map((field) => field.name),
    added: file.fields
      .filter((field) => !inTable.has(fieldColumnName(field)))
      .map((field) => field.name),
    readable,
  };
}

/** The table most recently loaded with exactly the file's columns. */
export function findTableWithColumns(
  tables: readonly DataTable[],
  fields: readonly Field[],
): DataTable | undefined {
  const columns = new Set(fields.map(fieldColumnName));
  return tables
    .filter(
      (table) =>
        fields.length > 0 &&
        table.fields.length === fields.length &&
        table.fields.every((field) => columns.has(fieldColumnName(field))),
    )
    .sort((a, b) => (b.lastFetchedAt ?? 0) - (a.lastFetchedAt ?? 0))[0];
}

/**
 * The part of a file that updates `table`: its only table, or its own sheet.
 * A sheet's table is named after the workbook too, so next month's workbook
 * matches on the sheet alone.
 */
export function tableForUpdate(
  tables: readonly FileTable[],
  table: DataTable,
): FileTable {
  const match =
    tables.length === 1
      ? tables[0]
      : (tables.find(({ name }) => name === table.name) ??
        tables.find(
          ({ sheet }) => sheet && table.name.endsWith(` - ${sheet}`),
        ));
  if (!match)
    throw new Error(
      `This file has ${tables.length} sheets and none is named "${table.name}". Import it as a new file, or keep only the sheet you need.`,
    );
  return match;
}
