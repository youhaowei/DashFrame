/**
 * Local File Connector - Unified file uploader for local files (CSV, TSV,
 * Excel, JSON).
 *
 * This connector handles local file uploads and delegates to format-specific
 * parsers based on file extension. It's the single entry point for all local
 * file data sources.
 *
 * Architecture:
 * - connector-local: Handles file upload UI and orchestration
 * - @dashframe/csv: delimited text parsing and type inference
 * - ./excel: workbook reading, which then follows the delimited path
 * - @dashframe/json: JSON parsing utilities
 */

import {
  csvToDataFrame,
  decodeText,
  detectDelimiter,
  parseCSV,
} from "@dashframe/csv";
import {
  LOCAL_ARROW_LIMIT_MB,
  LOCAL_FILE_ACCEPT,
  LOCAL_FILE_HELPER_TEXT,
  LOCAL_FILE_SOURCE_LIMIT_MB,
  FileSourceConnector,
  type FileParseResult,
  type FileTable,
  type FormField,
  type UUID,
  type ValidationResult,
} from "@dashframe/engine";
import { sampleArrowColumns } from "@dashframe/engine-browser";
import { jsonToDataFrame, type JSONData } from "@dashframe/json";
import { readWorkbook } from "./excel";

/**
 * What spreadsheets call a first sheet nobody named. Only the sheet's own name
 * decides the table's, so importing the workbook again finds the same tables
 * whatever happened to its other sheets.
 */
const DEFAULT_SHEET =
  /^(?:sheet|工作表|シート|tabelle|feuil|hoja|planilha|foglio|лист) ?1$/i;

/** Supported file extensions */
const SUPPORTED_EXTENSIONS = ["csv", "tsv", "xlsx", "json"] as const;
type SupportedExtension = (typeof SUPPORTED_EXTENSIONS)[number];

/**
 * Extract file extension from filename.
 * Returns lowercase extension without the dot.
 */
function getFileExtension(filename: string): string {
  const parts = filename.split(".");
  return parts.length > 1 ? (parts[parts.length - 1] ?? "").toLowerCase() : "";
}

/**
 * Check if an extension is supported.
 */
function isSupportedExtension(ext: string): ext is SupportedExtension {
  return SUPPORTED_EXTENSIONS.includes(ext as SupportedExtension);
}

/**
 * LocalFileConnector - Unified connector for local file uploads.
 *
 * Handles CSV, TSV, Excel and JSON files through a single file input.
 * Automatically detects format by file extension and delegates
 * to the appropriate parser.
 *
 * @example
 * ```typescript
 * import { localFileConnector } from '@dashframe/connector-local';
 *
 * // In connector registry
 * const connectors = [localFileConnector, notionConnector];
 *
 * // Parse a file of any supported format
 * const result = await localFileConnector.parse(file, tableId);
 * ```
 */
export class LocalFileConnector extends FileSourceConnector {
  readonly id = "local";
  readonly name = "Local Files";
  readonly description =
    "Upload a CSV, TSV, Excel or JSON file from your computer.";
  readonly icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M12 18v-6"/><path d="M9 15l3-3 3 3"/></svg>`;
  readonly accept = LOCAL_FILE_ACCEPT;
  readonly maxSizeMB: number;
  override readonly maxTableMB: number;
  readonly helperText: string;

  /** The host's catalog says how large a file and a table it takes. */
  constructor({
    maxSizeMB = LOCAL_FILE_SOURCE_LIMIT_MB,
    maxTableMB = LOCAL_ARROW_LIMIT_MB,
    helperText = LOCAL_FILE_HELPER_TEXT,
  }: { maxSizeMB?: number; maxTableMB?: number; helperText?: string } = {}) {
    super();
    this.maxSizeMB = maxSizeMB;
    this.maxTableMB = maxTableMB;
    this.helperText = helperText;
  }

  getFormFields(): FormField[] {
    // No additional configuration needed
    return [];
  }

  validate(): ValidationResult {
    // File validation happens on parse
    return { valid: true };
  }

  /** The first table in the file; `openTables` gives all of a workbook. */
  async parse(file: File, tableId: UUID): Promise<FileParseResult> {
    const [table] = await this.openTables(file);
    return table!.parse(tableId);
  }

  override async openTables(file: File): Promise<FileTable[]> {
    return (await this.readTables(file)).map((table) => ({
      ...table,
      parse: async (tableId) => {
        const result = await table.parse(tableId);
        return {
          ...result,
          columnValues: sampleArrowColumns(result.arrowBuffer),
        };
      },
    }));
  }

  private async readTables(file: File): Promise<FileTable[]> {
    // Validate file size
    if (this.maxSizeMB && file.size > this.maxSizeMB * 1024 * 1024) {
      throw new Error(`File size exceeds ${this.maxSizeMB}MB limit.`);
    }

    // Detect format by extension
    const extension = getFileExtension(file.name);
    if (extension === "xls") {
      throw new Error(
        "This is an older Excel file (.xls). Save it as .xlsx, then import it again.",
      );
    }
    if (!isSupportedExtension(extension)) {
      throw new Error(
        `Unsupported file format: .${extension}. Supported formats: ${SUPPORTED_EXTENSIONS.join(", ")}`,
      );
    }

    const name = file.name.slice(0, -(extension.length + 1));
    switch (extension) {
      case "csv":
      case "tsv": {
        const text = decodeText(new Uint8Array(await file.arrayBuffer()));
        return [{ name, parse: (id) => this.parseDelimited(text, id) }];
      }
      case "xlsx": {
        const sheets = await readWorkbook(await file.arrayBuffer());
        if (sheets.length === 0)
          throw new Error("This Excel file has no rows to import.");
        return sheets.map((sheet) => ({
          name: DEFAULT_SHEET.test(sheet.name)
            ? name
            : `${name} - ${sheet.name}`,
          sheet: sheet.name,
          parse: (id) => csvToDataFrame(sheet.rows, id),
        }));
      }
      case "json": {
        const text = await file.text();
        return [{ name, parse: (id) => this.parseJSONFile(text, id) }];
      }
    }
  }

  /**
   * Parse delimited text. The separator comes from the content: a `.csv` is
   * often separated by semicolons where a comma is the decimal mark.
   */
  private async parseDelimited(
    text: string,
    tableId: UUID,
  ): Promise<FileParseResult> {
    const delimiter = detectDelimiter(text);
    const data = parseCSV(text, delimiter);

    if (data.length === 0) {
      throw new Error("CSV file is empty");
    }

    if (data.length === 1) {
      throw new Error("CSV file has no data rows (only headers found)");
    }

    return csvToDataFrame(data, tableId, { delimiter });
  }

  /**
   * Parse JSON file content.
   */
  private async parseJSONFile(
    text: string,
    tableId: UUID,
  ): Promise<FileParseResult> {
    // Parse JSON
    let jsonData: unknown;
    try {
      jsonData = JSON.parse(text);
    } catch {
      throw new Error(
        "This file isn't valid JSON. Check it for a missing bracket, quote or comma, then import it again.",
      );
    }

    // Validate JSON structure
    if (jsonData === null || typeof jsonData !== "object") {
      throw new Error(
        "JSON file must contain an array of objects or a single object",
      );
    }

    // Validate array format
    if (Array.isArray(jsonData)) {
      if (jsonData.length === 0) {
        throw new Error("JSON array is empty");
      }

      const firstItem = jsonData[0];
      if (firstItem === null || typeof firstItem !== "object") {
        throw new Error("JSON array must contain objects");
      }
      // Validate all items are objects (not just the first)
      if (
        !jsonData.every(
          (item) =>
            item !== null && typeof item === "object" && !Array.isArray(item),
        )
      ) {
        throw new Error("JSON array must contain only objects");
      }
    }

    return jsonToDataFrame(jsonData as JSONData, tableId);
  }
}

/**
 * Singleton instance of the Local File connector.
 * Use this in the web app's connector registry.
 */
export const localFileConnector = new LocalFileConnector();
