import { HostOperationError } from "@/data/host";
import { ingestLocalDataFrame } from "@/lib/data-access/data-frames";
import { getOrCreateDataSourceByType } from "@/lib/data-access/data-sources";
import {
  createDataTable,
  deleteEmptyDataTable,
  getDataTable,
  makeDefaultCountMetric,
} from "@/lib/data-access/data-tables";
import type { FileParseResult } from "@dashframe/engine";
import {
  mergeReplacementFields,
  retainReplacementMetrics,
  type Metric,
} from "@dashframe/types";

const ensureCountMetric = (
  existing: Metric[] = [],
  tableId: string,
): Metric[] => {
  const hasCount = existing.some(
    (metric) => metric.aggregation === "count" && !metric.columnName,
  );

  if (hasCount) return existing;

  return [makeDefaultCountMetric(tableId), ...existing];
};

function isUnknownUploadOutcome(error: unknown): boolean {
  return (
    error instanceof HostOperationError &&
    (error.code === "HOST_UNREACHABLE" ||
      error.code === "HOST_BATCH_OUTCOME_UNKNOWN")
  );
}

/**
 * The table is created before its data is uploaded, so a definite host
 * rejection would leave an empty table listed under the source. Remove it
 * atomically via `ifEmpty` when the upload failed definitively, but skip
 * rollback when the outcome is unknown (e.g. a proxy timeout where the host
 * may still be ingesting before setting `dataFrameId`).
 *
 * Not awaited so the upload error always surfaces immediately.
 */
function discardUnfilledTable(dataTableId: string): void {
  deleteEmptyDataTable(dataTableId).catch(() => {
    // The original upload error is the one worth reporting.
  });
}

/**
 * Local CSV Upload Result
 */
export interface LocalCSVResult {
  dataTableId: string;
  dataFrameId: string;
  dataSourceId: string;
}

/**
 * Handle file connector result - stores pre-converted Arrow IPC
 *
 * Use this when you have a FileParseResult from a connector's parse() method.
 * It works with pre-converted results from any file connector (CSV, Excel,
 * etc.)
 *
 * @param fileName - Original file name
 * @param parseResult - Result from connector.parse()
 * @param options - Optional override behavior for existing tables
 * @returns IDs for navigation and reference
 */
export async function handleFileConnectorResult(
  fileName: string,
  parseResult: FileParseResult,
  options?: {
    overrideTableId?: string;
    /** Names the table when the file name alone does not, as for a sheet. */
    tableName?: string;
    /** Fields of the existing table that agents may keep reading. */
    keepCleared?: ReadonlySet<string>;
  },
): Promise<LocalCSVResult> {
  const { fields, sourceSchema, arrowBuffer, primaryKey } = parseResult;

  // 1. Ensure local data source exists (uses "local" connector type)
  const dataSource = await getOrCreateDataSourceByType("local", "Local Files");

  const tableName =
    options?.tableName ?? fileName.replace(/\.(csv|tsv|xlsx?|json)$/i, "");
  const dataTableId = options?.overrideTableId ?? crypto.randomUUID();
  const overrideTable = options?.overrideTableId
    ? await getDataTable(options.overrideTableId)
    : undefined;

  if (overrideTable) {
    // Override existing table
    const replacementFields = mergeReplacementFields(
      fields,
      overrideTable.fields,
      options?.keepCleared,
    );
    const metrics = retainReplacementMetrics(
      ensureCountMetric(overrideTable.metrics, dataTableId),
      replacementFields,
    );

    const { dataFrameId } = await ingestLocalDataFrame(
      dataTableId,
      arrowBuffer,
      primaryKey,
      {
        expectedDataFrameId: overrideTable.dataFrameId ?? null,
        name: tableName,
        table: fileName,
        sourceSchema,
        fields: replacementFields,
        metrics,
      },
    );
    return { dataTableId, dataFrameId, dataSourceId: dataSource.id };
  } else {
    // Create DataTable via the CreateDataTable command — PRIMITIVE path.
    // CreateDataTable does NOT auto-inject metrics, so we pass the default
    // Count metric explicitly here. This mirrors the shape that the legacy
    // `addDataTable` mutation produced via `withDefaultCountMetric`.
    await createDataTable({
      id: dataTableId,
      dataSourceId: dataSource.id,
      name: tableName,
      table: fileName,
      sourceSchema,
      fields,
      metrics: [makeDefaultCountMetric(dataTableId)],
    });
  }

  let dataFrameId: string;
  try {
    ({ dataFrameId } = await ingestLocalDataFrame(
      dataTableId,
      arrowBuffer,
      primaryKey,
    ));
  } catch (error) {
    if (!isUnknownUploadOutcome(error)) discardUnfilledTable(dataTableId);
    throw error;
  }

  // Note: Column analysis is run lazily in InsightView when first needed
  // This keeps upload fast and defers expensive DuckDB queries

  return { dataTableId, dataFrameId, dataSourceId: dataSource.id };
}
