import { queryStatus } from "@/data/query-status";
import { useArtifactList } from "@/data/artifact-lists";
import { getConnectorById } from "@/lib/connectors/registry";
import { handleFileConnectorResult } from "@/lib/local-csv-handler";
import { queryDataFrame } from "@/lib/data-access/data-frames";
import { useTableUpdateStore, type TableUpdateAnswer } from "@/lib/stores";
import {
  findTableWithColumns,
  planTableUpdate,
  tableForUpdate,
  type TableUpdatePlan,
} from "@/lib/table-update";
import { api } from "@dashframe/convex-backend/api";
import type {
  FileParseResult,
  FileSourceConnector,
  FileTable,
  UUID,
} from "@dashframe/engine";
import { LOCAL_ARROW_LIMIT_MB, type DataTable } from "@dashframe/types";
import { useCallback, useEffect, useRef } from "react";
import { toast } from "sonner";

const FILE_TABLE_NAME_EXTENSION = /\.(csv|tsv|xlsx?|json)$/i;
const NO_TABLES: readonly string[] = [];
const ADD: TableUpdateAnswer = { kind: "add" };

/** What a failed file import tells the user; a dropped host gets plain copy. */
export function importErrorMessage(err: unknown): string {
  if ((err as { code?: unknown } | null)?.code === "HOST_UNREACHABLE")
    return "Connection to DashFrame was interrupted during import. Check that DashFrame is running and try again.";
  return err instanceof Error ? err.message : "Failed to process file";
}

/** The first rows a table holds now, for comparing them with the file's. */
const COMPARED_ROWS = 500;

async function storedRows(table: DataTable) {
  if (!table.dataFrameId) return { rows: [] };
  const page = await queryDataFrame(table.dataFrameId, {
    limit: COMPARED_ROWS,
  });
  return page.status === "ready"
    ? { rows: page.rows, rowCount: page.totalCount }
    : { rows: [] };
}

interface ParsedTable {
  name: string;
  tableId: UUID;
  /** The table these rows go into, when there is one. */
  existing?: DataTable;
  result: FileParseResult;
}

export interface ImportedFileTable {
  dataTableId: string;
  dataSourceId: string;
  tableName: string;
}

/** The file's tables, or only the one that updates `into`. */
async function openFile(
  connector: FileSourceConnector,
  file: File,
  reading: AbortSignal,
  into?: DataTable,
): Promise<FileTable[]> {
  if (connector.maxSizeMB && file.size > connector.maxSizeMB * 1024 * 1024)
    throw new Error(`File size exceeds ${connector.maxSizeMB}MB limit.`);
  const tables: FileTable[] = connector.openTables
    ? await connector.openTables(file, reading)
    : [
        {
          name: file.name.replace(FILE_TABLE_NAME_EXTENSION, ""),
          parse: (tableId) => connector.parse(file, tableId),
        },
      ];
  return into ? [tableForUpdate(tables, into)] : tables;
}

/**
 * Every sheet is read before the first is stored, so a sheet that cannot be
 * read or stored does not leave the workbook half imported.
 */
async function parseTables(
  connector: FileSourceConnector,
  fileTables: readonly FileTable[],
  findExisting: (tableName: string) => DataTable | undefined,
): Promise<ParsedTable[]> {
  const parsed: ParsedTable[] = [];
  for (const table of fileTables) {
    const existing = findExisting(table.name);
    const tableId = existing?.id ?? crypto.randomUUID();
    const result = await table.parse(tableId);
    parsed.push({ name: table.name, tableId, existing, result });
  }
  const maxTableMB = connector.maxTableMB ?? LOCAL_ARROW_LIMIT_MB;
  const tooLarge = parsed.find(
    ({ result }) => result.arrowBuffer.byteLength > maxTableMB * 1024 * 1024,
  );
  if (tooLarge)
    throw new Error(
      `"${tooLarge.name}" is too large to store once imported (limit ${maxTableMB}MB). Nothing was imported.`,
    );
  return parsed;
}

/** The same rows, meant for the table with these very columns, if any. */
function matchByColumns(
  parsed: readonly ParsedTable[],
  candidates: readonly DataTable[],
): ParsedTable | undefined {
  // Last month's export and this month's rarely share a name.
  const [only] = parsed;
  if (!only || parsed.length > 1 || only.existing) return undefined;
  const existing = findTableWithColumns(candidates, only.result.fields);
  if (!existing) return undefined;
  return {
    ...only,
    tableId: existing.id,
    existing,
    result: {
      ...only.result,
      fields: only.result.fields.map((field) => ({
        ...field,
        tableId: existing.id,
      })),
    },
  };
}

async function planUpdates(
  tables: readonly ParsedTable[],
): Promise<TableUpdatePlan[]> {
  const plans: TableUpdatePlan[] = [];
  for (const { existing, result } of tables)
    if (existing)
      plans.push(planTableUpdate(existing, result, await storedRows(existing)));
  return plans;
}

async function storeTable(
  fileName: string,
  { name, tableId, existing, result }: ParsedTable,
  keepCleared: ReadonlySet<string> | undefined,
): Promise<ImportedFileTable> {
  // An updated table keeps its own name, whatever the file is called.
  const tableName = existing?.name ?? name;
  const { dataTableId, dataSourceId } = await handleFileConnectorResult(
    fileName,
    result,
    {
      overrideTableId: tableId,
      tableName,
      ...(existing && keepCleared ? { keepCleared } : {}),
    },
  );
  if (existing)
    toast.success(
      `Updated ${tableName} · ${result.rowCount.toLocaleString()} rows`,
    );
  return { dataTableId, dataSourceId, tableName };
}

/**
 * Imports a local file into the Local Files source, a workbook as one table per
 * sheet: checks the size limit, reads the file, then stores it. A file that
 * matches file-backed tables by name, or one by its columns, or that is meant
 * for `into`, updates them once the person has seen what changes. Resolves the
 * first table, or `null` when the person declined (or the caller unmounted
 * while asking); throws an `Error` whose message is fit to show when the import
 * cannot run or fails.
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
  const ask = useTableUpdateStore((state) => state.ask);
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
      into?: DataTable,
    ): Promise<ImportedFileTable | null> => {
      // Without both lists the file cannot be matched with a table.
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
      const sources = dataSources ?? [];
      const fileTables = await openFile(connector, file, reading, into);
      // Only file-backed tables can be updated by an uploaded file. A remote
      // table with the same name is a separate source of truth and must never
      // be used as a target.
      const candidates = (allDataTables ?? []).filter((table) => {
        const source = sources.find(({ id }) => id === table.dataSourceId);
        return (
          getConnectorById(source?.type ?? "")?.sourceType === "file" &&
          !excludeTableIds.includes(table.id)
        );
      });
      const findNamed = (tableName: string) =>
        candidates.find(
          (table) =>
            table.name === tableName ||
            (fileTables.length === 1 && table.name === file.name),
        );
      const parsed = await parseTables(
        connector,
        fileTables,
        (name) => into ?? findNamed(name),
      );

      const byColumns = matchByColumns(parsed, candidates);
      const targets = byColumns ? [byColumns] : parsed;
      const plans = await planUpdates(targets);
      const answer =
        plans.length > 0
          ? await ask({
              fileName: file.name,
              plans,
              canAddAsNew: byColumns !== undefined,
            })
          : ADD;
      if (!answer || !isMountedRef.current) return null;

      const chosen = answer.kind === "add" ? parsed : targets;
      const keepCleared =
        answer.kind === "update" ? answer.keepCleared : undefined;
      let first: ImportedFileTable | null = null;
      for (const table of chosen) {
        const stored = await storeTable(file.name, table, keepCleared);
        first ??= stored;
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
      ask,
    ],
  );

  return useCallback(
    async (connector: FileSourceConnector, file: File, into?: DataTable) => {
      const reading = new AbortController();
      try {
        return await importTables(connector, file, reading.signal, into);
      } finally {
        reading.abort();
      }
    },
    [importTables],
  );
}
