import { queryStatus } from "@/data/query-status";
import { useArtifactList } from "@/data/artifact-lists";
import { getConnectorById } from "@/lib/connectors/registry";
import { handleFileConnectorResult } from "@/lib/local-csv-handler";
import { useConfirmDialogStore, type ConfirmDialogConfig } from "@/lib/stores";
import { api } from "@dashframe/convex-backend/api";
import type { FileSourceConnector } from "@dashframe/engine";
import { useCallback, useEffect, useRef } from "react";

const FILE_TABLE_NAME_EXTENSION = /\.(csv|xlsx?|json)$/i;
const NO_TABLES: readonly string[] = [];

/** What a failed file import tells the user; a dropped host gets plain copy. */
export function importErrorMessage(err: unknown): string {
  if ((err as { code?: unknown } | null)?.code === "HOST_UNREACHABLE")
    return "Connection to DashFrame was interrupted during import. Check that DashFrame is running and try again.";
  return err instanceof Error ? err.message : "Failed to process file";
}

function requestFileTableReplacement(
  confirm: (config: ConfirmDialogConfig) => void,
  {
    fileName,
    tableName,
    sourceName,
  }: {
    fileName: string;
    tableName: string;
    sourceName: string;
  },
): Promise<boolean> {
  return new Promise((resolve) => {
    confirm({
      title: `Replace table "${tableName}" from "${sourceName}"?`,
      description: `The existing file-backed table "${tableName}" from "${sourceName}" will be overwritten by "${fileName}". Renamed or removed columns can break Insights that reference them.`,
      confirmLabel: "Replace table",
      cancelLabel: "Cancel upload",
      variant: "destructive",
      onConfirm: () => resolve(true),
      onCancel: () => resolve(false),
    });
  });
}

export interface ImportedFileTable {
  dataTableId: string;
  dataSourceId: string;
  tableName: string;
}

/**
 * Imports a local file as a table of the Local Files source: checks the size
 * limit, asks before overwriting a file-backed table of the same name, then
 * parses and stores it. Resolves `null` when the user declined the overwrite
 * (or the caller unmounted while asking); throws an `Error` whose message is
 * fit to show when the import cannot run or fails.
 */
export function useFileTableImport({
  excludeTableIds = NO_TABLES,
}: { excludeTableIds?: readonly string[] } = {}) {
  const dataSourcesQuery = queryStatus(
    useArtifactList({ query: api.app.listDataSources, args: {} }),
  );
  const dataTablesQuery = queryStatus(
    useArtifactList({ query: api.app.listDataTables, args: {} }),
  );
  const confirm = useConfirmDialogStore((state) => state.confirm);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const dataSources = dataSourcesQuery.data;
  const allDataTables = dataTablesQuery.data;
  const sourcesLoading = dataSourcesQuery.isLoading;
  const sourcesFailed = dataSourcesQuery.isError;
  const tablesLoading = dataTablesQuery.isLoading;
  const tablesFailed = dataTablesQuery.isError;

  return useCallback(
    async (
      connector: FileSourceConnector,
      file: File,
    ): Promise<ImportedFileTable | null> => {
      // Without both lists the overwrite check below cannot be made.
      if (sourcesLoading)
        throw new Error(
          "Data sources are still loading — try again in a moment.",
        );
      if (sourcesFailed)
        throw new Error(
          "Data sources could not be loaded — try again in a moment.",
        );
      if (tablesLoading)
        throw new Error(
          "Data tables are still loading — try again in a moment.",
        );
      if (tablesFailed)
        throw new Error(
          "Data tables could not be loaded — try again in a moment.",
        );
      if (connector.maxSizeMB && file.size > connector.maxSizeMB * 1024 * 1024)
        throw new Error(`File size exceeds ${connector.maxSizeMB}MB limit.`);

      const sources = dataSources ?? [];
      // Only file-backed tables can be replaced by an uploaded file. A remote
      // table with the same name is a separate source of truth and must never
      // be used as an overwrite target.
      const existingTable = (allDataTables ?? []).find((table) => {
        const source = sources.find(
          (dataSource) => dataSource.id === table.dataSourceId,
        );
        const isFileBacked =
          getConnectorById(source?.type ?? "")?.sourceType === "file";
        return (
          isFileBacked &&
          !excludeTableIds.includes(table.id) &&
          (table.name === file.name ||
            table.name === file.name.replace(FILE_TABLE_NAME_EXTENSION, ""))
        );
      });

      if (existingTable) {
        const source = sources.find(
          (dataSource) => dataSource.id === existingTable.dataSourceId,
        );
        const sourceName =
          source?.name ??
          getConnectorById(source?.type ?? "")?.name ??
          source?.type ??
          "file source";
        const shouldOverride = await requestFileTableReplacement(confirm, {
          fileName: file.name,
          tableName: existingTable.name,
          sourceName,
        });
        if (!shouldOverride || !isMountedRef.current) return null;
      }

      const tableId = existingTable?.id ?? crypto.randomUUID();
      const result = await connector.parse(file, tableId);
      const { dataTableId, dataSourceId } = await handleFileConnectorResult(
        file.name,
        result,
        { overrideTableId: tableId },
      );
      return {
        dataTableId,
        dataSourceId,
        tableName: file.name.replace(FILE_TABLE_NAME_EXTENSION, ""),
      };
    },
    [
      sourcesLoading,
      sourcesFailed,
      tablesLoading,
      tablesFailed,
      dataSources,
      allDataTables,
      excludeTableIds,
      confirm,
    ],
  );
}
