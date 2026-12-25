import { queryStatus } from "@/data/query-status";
import { useArtifactList } from "@/data/artifact-lists";
import { getConnectorById } from "@/lib/connectors/registry";
import { handleFileConnectorResult } from "@/lib/local-csv-handler";
import { useConfirmDialogStore, type ConfirmDialogConfig } from "@/lib/stores";
import { api } from "@dashframe/convex-backend/api";
import type {
  FileParseResult,
  FileSourceConnector,
  FileTable,
  UUID,
} from "@dashframe/engine";
import { LOCAL_ARROW_LIMIT_MB } from "@dashframe/types";
import { useCallback, useEffect, useRef } from "react";

const FILE_TABLE_NAME_EXTENSION = /\.(csv|tsv|xlsx?|json)$/i;
const NO_TABLES: readonly string[] = [];

/** What a failed file import tells the user; a dropped host gets plain copy. */
export function importErrorMessage(err: unknown): string {
  if ((err as { code?: unknown } | null)?.code === "HOST_UNREACHABLE")
    return "Connection to DashFrame was interrupted during import. Check that DashFrame is running and try again.";
  return err instanceof Error ? err.message : "Failed to process file";
}

function requestFileTableReplacement(
  confirm: (config: ConfirmDialogConfig) => void,
  fileName: string,
  replaced: { tableName: string; sourceName: string }[],
): Promise<boolean> {
  const names = replaced
    .map(({ tableName, sourceName }) => `"${tableName}" from "${sourceName}"`)
    .join(", ");
  const one = replaced.length === 1;
  return new Promise((resolve) => {
    confirm({
      title: one
        ? `Replace table ${names}?`
        : `Replace ${replaced.length} tables?`,
      description: `The existing file-backed ${one ? "table" : "tables"} ${names} will be overwritten by "${fileName}". Renamed or removed columns can break Insights that reference them.`,
      confirmLabel: one ? "Replace table" : "Replace tables",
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
 * Imports a local file into the Local Files source, a workbook as one table per
 * sheet: checks the size limit, asks before overwriting file-backed tables of
 * the same name, then parses and stores. Resolves the first table, or `null` when the user declined the overwrite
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

  const importTables = useCallback(
    async (
      connector: FileSourceConnector,
      file: File,
      reading: AbortSignal,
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
      const fileTables: FileTable[] = connector.openTables
        ? await connector.openTables(file, reading)
        : [
            {
              name: file.name.replace(FILE_TABLE_NAME_EXTENSION, ""),
              parse: (tableId) => connector.parse(file, tableId),
            },
          ];
      // Only file-backed tables can be replaced by an uploaded file. A remote
      // table with the same name is a separate source of truth and must never
      // be used as an overwrite target.
      const findReplaceable = (tableName: string) => {
        for (const table of allDataTables ?? []) {
          const source = sources.find(({ id }) => id === table.dataSourceId);
          const connectorOfSource = getConnectorById(source?.type ?? "");
          if (
            connectorOfSource?.sourceType === "file" &&
            !excludeTableIds.includes(table.id) &&
            (table.name === tableName ||
              (fileTables.length === 1 && table.name === file.name))
          )
            return {
              id: table.id,
              tableName: table.name,
              sourceName:
                source?.name ??
                connectorOfSource.name ??
                source?.type ??
                "file source",
            };
        }
        return undefined;
      };

      const targets = fileTables.map((table) => ({
        table,
        existing: findReplaceable(table.name),
      }));
      const replaced = targets.flatMap(({ existing }) => existing ?? []);
      if (replaced.length > 0) {
        const shouldOverride = await requestFileTableReplacement(
          confirm,
          file.name,
          replaced,
        );
        if (!shouldOverride || !isMountedRef.current) return null;
      }

      // Every sheet is read before the first is stored, so a sheet that cannot
      // be read or stored does not leave the workbook half imported.
      const parsed: {
        name: string;
        tableId: string;
        result: FileParseResult;
      }[] = [];
      for (const { table, existing } of targets) {
        const tableId = existing?.id ?? crypto.randomUUID();
        const result = await table.parse(tableId as UUID);
        parsed.push({ name: table.name, tableId, result });
      }

      const maxTableMB = connector.maxTableMB ?? LOCAL_ARROW_LIMIT_MB;
      const tooLarge = parsed.find(
        ({ result }) =>
          result.arrowBuffer.byteLength > maxTableMB * 1024 * 1024,
      );
      if (tooLarge)
        throw new Error(
          `"${tooLarge.name}" is too large to store once imported (limit ${maxTableMB}MB). Nothing was imported.`,
        );

      let first: ImportedFileTable | null = null;
      for (const { name, tableId, result } of parsed) {
        const { dataTableId, dataSourceId } = await handleFileConnectorResult(
          file.name,
          result,
          { overrideTableId: tableId, tableName: name },
        );
        first ??= { dataTableId, dataSourceId, tableName: name };
      }
      return first;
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

  return useCallback(
    async (connector: FileSourceConnector, file: File) => {
      const reading = new AbortController();
      try {
        return await importTables(connector, file, reading.signal);
      } finally {
        reading.abort();
      }
    },
    [importTables],
  );
}
