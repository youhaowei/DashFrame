import type { ColumnType, Field, SourceSchema, UUID } from "@dashframe/engine";
import {
  createFieldsFromColumns,
  createSourceSchema,
  detectPrimaryKeyColumn,
  parsePrimitiveValueByType,
  widenPrimitiveType,
} from "@dashframe/engine";
import { createArrowIPCBufferFromColumns } from "@dashframe/engine-browser";
import {
  extractKeys,
  flattenObjectArray,
  type JsonPrimitive,
  type JsonValue,
} from "./flatten";

/**
 * Represents JSON data that can be converted to a DataFrame.
 * Can be an array of objects or a single object (which will be wrapped in an array).
 */
export type JSONData = JsonValue[] | Record<string, JsonValue>;

/**
 * Options for JSON to DataFrame conversion.
 */
export interface JSONConversionOptions {
  /**
   * Whether to wrap a single object in an array.
   * Default: true
   */
  wrapSingleObject?: boolean;
}

/** The type all of a column's values share, or text when they disagree. */
const inferColumnType = (values: JsonPrimitive[]): ColumnType => {
  let type: ColumnType | undefined;
  for (const value of values) type = widenPrimitiveType(type, value);
  return type ?? (values.includes("") ? "string" : "unknown");
};

/**
 * JSON conversion result.
 * - arrowBuffer: Arrow IPC bytes for server-owned ingestion
 * - fields: Field definitions for the columns
 * - sourceSchema: Source column metadata
 * - rowCount: Number of data rows (for metadata)
 * - columnCount: Number of columns (for metadata)
 */
export interface JSONConversionResult {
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
 * Converts JSON data into Arrow IPC plus structural metadata.
 * Supports both array-of-objects and nested JSON structures.
 * Nested objects are flattened using dot-notation (e.g., 'user.address.city').
 *
 * @param jsonData - Array of objects or a single object
 * @param dataTableId - The UUID for the data table
 * @param options - Conversion options
 * @returns Promise containing the DataFrame and metadata
 *
 * @example
 * ```typescript
 * // Array of objects
 * const result = await jsonToDataFrame([
 *   { name: 'Alice', age: 30 },
 *   { name: 'Bob', age: 25 }
 * ], tableId);
 *
 * // Nested objects (will be flattened)
 * const result = await jsonToDataFrame([
 *   { user: { name: 'Alice', address: { city: 'NYC' } } }
 * ], tableId);
 * // Columns: user.name, user.address.city
 * ```
 */
export async function jsonToDataFrame(
  jsonData: JSONData,
  dataTableId: UUID,
  options: JSONConversionOptions = {},
): Promise<JSONConversionResult> {
  const { wrapSingleObject = true } = options;

  // Guard against null input (typeof null === "object")
  if (jsonData === null) {
    throw new Error("JSON data cannot be null");
  }

  // Normalize input to array of objects
  let dataArray: JsonValue[];

  if (Array.isArray(jsonData)) {
    dataArray = jsonData;
  } else if (wrapSingleObject && typeof jsonData === "object") {
    dataArray = [jsonData as JsonValue];
  } else {
    throw new Error("JSON data must be an array of objects or a single object");
  }

  if (dataArray.length === 0) {
    throw new Error("JSON data is empty");
  }

  // Step 2: Flatten nested objects
  const flattenedRows = flattenObjectArray(dataArray);
  const columnNames = extractKeys(flattenedRows);

  if (columnNames.length === 0) {
    throw new Error("JSON data has no extractable columns");
  }

  // Infer column types from flattened data
  const userColumns = columnNames.map((name) => {
    const values = flattenedRows.map((row) => row[name] ?? null);
    return {
      name,
      type: inferColumnType(values),
    };
  });

  const primaryKey = detectPrimaryKeyColumn(userColumns);

  const sourceSchema: SourceSchema = createSourceSchema(userColumns);
  const fields: Field[] = createFieldsFromColumns(userColumns, dataTableId);
  const ipcBuffer = createArrowIPCBufferFromColumns(
    userColumns.map((column) => ({
      ...column,
      values: flattenedRows.map((row) =>
        parsePrimitiveValueByType(row[column.name] ?? null, column.type),
      ),
    })),
  );

  return {
    arrowBuffer: ipcBuffer,
    primaryKey,
    fields,
    sourceSchema,
    rowCount: flattenedRows.length,
    columnCount: userColumns.length,
  };
}

// ============================================================================
// Flatten Utilities
// ============================================================================

export {
  extractKeys,
  flattenObject,
  flattenObjectArray,
  type FlattenedObject,
  type JsonPrimitive,
  type JsonValue,
} from "./flatten";
