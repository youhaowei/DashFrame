import type { Field, SourceSchema, UUID } from "@dashframe/engine";
import {
  createFieldsFromColumns,
  createSourceSchema,
  detectPrimaryKeyColumn,
} from "@dashframe/engine";
import { createArrowIPCBufferFromRows } from "@dashframe/engine-browser";
import { readColumn, readingHints } from "./column-types";

/**
 * Represents CSV data as an array of string arrays.
 * First array contains headers, subsequent arrays contain data rows.
 * Can be either a 2D array or a 1D array (for single row data).
 */
export type CSVData = string[][] | string[];

/**
 * CSV conversion result.
 * - arrowBuffer: Arrow IPC bytes for server-owned ingestion
 * - fields: Field definitions for the columns
 * - sourceSchema: Source column metadata
 * - rowCount: Number of data rows (for metadata)
 * - columnCount: Number of columns (for metadata)
 */
export interface CSVConversionResult {
  /** Arrow IPC bytes for server-owned local connector ingestion. */
  arrowBuffer: Uint8Array;
  primaryKey?: string | string[];
  /** Field definitions */
  fields: Field[];
  /** Source schema metadata */
  sourceSchema: SourceSchema;
  /** Row count for metadata */
  rowCount: number;
  /** Column count for metadata */
  columnCount: number;
}

/**
 * Gives every column its own name. Rows are keyed by name, so a repeated or
 * missing heading would otherwise lose a column's values.
 */
function columnNames(header: string[]): string[] {
  const taken = new Set(header);
  const seen = new Set<string>();
  return header.map((heading, index) => {
    const base = heading.trim() === "" ? `Column ${index + 1}` : heading;
    const isFree = (name: string) =>
      !seen.has(name) && (name === heading || !taken.has(name));
    let name = base;
    let copy = 2;
    while (!isFree(name)) {
      name = `${base} ${copy}`;
      copy += 1;
    }
    seen.add(name);
    return name;
  });
}

/**
 * Converts CSV data into Arrow IPC plus structural metadata.
 */
export async function csvToDataFrame(
  csvData: CSVData,
  dataTableId: UUID,
  options: {
    /** What separated the values; it hints at how numbers are written. */
    delimiter?: string;
    /** Overrides the locale for dates like `03/04/2026`. */
    dayFirst?: boolean;
  } = {},
): Promise<CSVConversionResult> {
  // Step 1: Parse CSV and infer schema
  const data = Array.isArray(csvData[0])
    ? (csvData as string[][])
    : [csvData as string[]];

  const [header, ...rawRows] = data;
  if (!header) {
    throw new Error("CSV data is empty");
  }
  const rowsData = rawRows.filter((row) =>
    row.some((cell) => cell !== undefined && cell !== ""),
  );

  const names = columnNames(header);
  const columns = names.map((_, index) => rowsData.map((row) => row[index]));
  const hints = readingHints(
    columns,
    options.delimiter ?? ",",
    options.dayFirst,
  );
  const readers = columns.map((raws) => readColumn(raws, hints));
  const userColumns = names.map((name, index) => ({
    name,
    type: readers[index]!.type,
  }));

  const primaryKey = detectPrimaryKeyColumn(userColumns);

  // Create rows with parsed values
  const rows = rowsData.map((row) => {
    const record: Record<string, unknown> = {};
    for (let index = 0; index < names.length; index++)
      record[names[index]!] = readers[index]!.read(row[index]);
    return record;
  });

  const sourceSchema: SourceSchema = createSourceSchema(userColumns);
  const fields: Field[] = createFieldsFromColumns(userColumns, dataTableId);
  const ipcBuffer = createArrowIPCBufferFromRows(rows, userColumns);

  return {
    arrowBuffer: ipcBuffer,
    primaryKey,
    fields,
    sourceSchema,
    rowCount: rows.length,
    columnCount: userColumns.length,
  };
}

// ============================================================================
// Parser Utility
// ============================================================================

export { decodeText } from "./decode";
export { detectDelimiter, parseCSV } from "./parser";
