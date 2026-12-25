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

function columnWarning(
  before: Field,
  after: Field,
  oldValues: string[],
  newValues: string[],
): string | undefined {
  if (before.type !== after.type)
    return `Was ${before.type}, now ${after.type}.`;
  if (after.type !== "string" && after.type !== "unknown") return undefined;
  if (newValues.length === 0) return "No values in the file.";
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
    const values = sampleColumnValues(
      (file.columnValues?.[column] ?? []).map((value) => ({ [column]: value })),
      after,
      COMPARED_VALUES,
    );
    const warning = columnWarning(
      field,
      after,
      sampleColumnValues(stored.rows, field, COMPARED_VALUES),
      values,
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

/** The part of a file that updates `table`: its only table, or its own sheet. */
export function tableForUpdate(
  tables: readonly FileTable[],
  table: DataTable,
): FileTable {
  const match =
    tables.length === 1
      ? tables[0]
      : tables.find(({ name }) => name === table.name);
  if (!match)
    throw new Error(
      `This file has ${tables.length} sheets and none is named "${table.name}". Import it as a new file, or keep only the sheet you need.`,
    );
  return match;
}
