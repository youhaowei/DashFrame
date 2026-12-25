/** `dashframe import`: brings a CSV, TSV, Excel or JSON file in the way the app does. */
import { LocalFileConnector } from "@dashframe/connector-local";
import {
  cmd,
  deterministicDataSourceId,
  LOCAL_ARROW_LIMIT_MB,
  localArrowSizeIsAllowed,
  mergeReplacementFields,
  retainReplacementMetrics,
  type Command,
  type DataTable,
  type Field,
  type Metric,
  type UUID,
} from "@dashframe/types";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { UsageError } from "./args";
import { HostError, type Connection } from "./connection";

function countMetric(tableId: UUID): Metric {
  return {
    id: crypto.randomUUID() as UUID,
    name: "Count",
    tableId,
    aggregation: "count",
  };
}

async function readTable(
  connection: Connection,
  id: string,
): Promise<DataTable> {
  const { data, isError, text } = await connection.call("read_artifact", {
    kind: "dataTable",
    id,
  });
  if (isError) throw new Error(text);
  const table = (data as { definition?: DataTable } | undefined)?.definition;
  if (!table) throw new Error(`No table has the id ${id}.`);
  return table;
}

type FileTable = Awaited<ReturnType<LocalFileConnector["openTables"]>>[number];
type ParsedFile = Awaited<ReturnType<FileTable["parse"]>>;

/** The file's one table, or the sheet named when a workbook has several. */
async function openTable(file: string, sheet?: string): Promise<FileTable> {
  const tables = await new LocalFileConnector().openTables(
    new File([new Uint8Array(await readFile(file))], path.basename(file)),
  );
  const sheets = tables.flatMap((table) => table.sheet ?? []);
  if (sheet !== undefined && !sheets.length)
    throw new UsageError("--sheet is for Excel files.");
  const table =
    sheet === undefined && tables.length === 1
      ? tables[0]
      : tables.find((candidate) => candidate.sheet === sheet);
  if (!table)
    throw new UsageError(
      `Name one sheet with --sheet: ${sheets.map((name) => JSON.stringify(name)).join(", ")}.`,
    );
  return table;
}

async function parseTable(table: FileTable, id: UUID): Promise<ParsedFile> {
  const parsed = await table.parse(id);
  if (!localArrowSizeIsAllowed(parsed.arrowBuffer.byteLength))
    throw new Error(
      `This file is too large to store once imported (limit ${LOCAL_ARROW_LIMIT_MB}MB).`,
    );
  return parsed;
}

/** Host calls, with the one refusal that needs explaining here. */
async function request(
  connection: Connection,
  operation: string,
  input: object,
): Promise<unknown> {
  try {
    return await connection.host(operation, input);
  } catch (error) {
    if (error instanceof HostError && error.message === "FORBIDDEN")
      throw new Error(
        "A named access credential cannot import data. Import the file in DashFrame, or use the server's own token.",
        { cause: error },
      );
    throw error;
  }
}

const commit = (connection: Connection, command: Command) =>
  request(connection, "commitBatch", {
    operationId: crypto.randomUUID(),
    commands: [command],
  });

async function ingest(
  connection: Connection,
  tableId: UUID,
  parsed: ParsedFile,
  replacement?: object,
): Promise<number> {
  const { rowCount } = (await request(connection, "ingestLocalDataFrame", {
    operationId: crypto.randomUUID(),
    dataTableId: tableId,
    arrow: new Uint8Array(parsed.arrowBuffer),
    ...(parsed.primaryKey ? { primaryKey: parsed.primaryKey } : {}),
    ...(replacement ? { replacement } : {}),
  })) as { rowCount: number };
  return rowCount;
}

async function createTable(
  connection: Connection,
  table: { id: UUID; dataSourceId: UUID; name: string; table: string },
  parsed: ParsedFile,
): Promise<number> {
  await request(connection, "getOrCreateDataSource", {
    id: table.dataSourceId,
    type: "local",
    name: "Local Files",
  });
  await commit(
    connection,
    cmd("CreateDataTable", {
      ...table,
      sourceSchema: parsed.sourceSchema,
      fields: parsed.fields,
      metrics: [countMetric(table.id)],
    }),
  );
  try {
    return await ingest(connection, table.id, parsed);
  } catch (error) {
    // Refused for certain, so do not leave an empty table behind. After an
    // unconfirmed upload the data may still arrive.
    if (error instanceof HostError && error.status < 500)
      await commit(
        connection,
        cmd("DeleteNode", { id: table.id, ifUnused: true, ifEmpty: true }),
      ).catch(() => undefined);
    throw error;
  }
}

function replaceTable(
  connection: Connection,
  existing: DataTable,
  table: { name: string; table: string; fields: Field[] },
  parsed: ParsedFile,
): Promise<number> {
  const hasCount = existing.metrics.some(
    (metric) => metric.aggregation === "count" && !metric.columnName,
  );
  return ingest(connection, existing.id, parsed, {
    ...table,
    expectedDataFrameId: existing.dataFrameId ?? null,
    sourceSchema: parsed.sourceSchema,
    metrics: retainReplacementMetrics(
      hasCount
        ? existing.metrics
        : [countMetric(existing.id), ...existing.metrics],
      table.fields,
    ),
  });
}

export async function importFile(
  connection: Connection,
  options: { file: string; name?: string; replace?: string; sheet?: string },
) {
  const fileName = path.basename(options.file);
  const dataSourceId = await deterministicDataSourceId("local");
  const existing = options.replace
    ? await readTable(connection, options.replace)
    : undefined;
  if (existing && existing.dataSourceId !== dataSourceId)
    throw new Error("Only a table imported from a file can be replaced.");
  const tableId = existing?.id ?? (crypto.randomUUID() as UUID);
  const table = await openTable(options.file, options.sheet);
  const parsed = await parseTable(table, tableId);
  const name = options.name ?? existing?.name ?? table.name;
  const fields = existing
    ? mergeReplacementFields(parsed.fields, existing.fields)
    : parsed.fields;
  const rowCount = existing
    ? await replaceTable(
        connection,
        existing,
        { name, table: fileName, fields },
        parsed,
      )
    : await createTable(
        connection,
        { id: tableId, dataSourceId, name, table: fileName },
        parsed,
      );
  // Someone may have marked a column while the file uploaded, so columns are
  // left out when the saved table can't be read.
  const saved = await readTable(connection, tableId).catch(() => undefined);
  return {
    dataSourceId,
    tableId,
    name,
    rowCount,
    columns: saved?.fields.map(({ id, name: column, type, sensitivity }) => ({
      id,
      name: column,
      type,
      sensitivity: sensitivity ?? "unclassified",
    })),
  };
}
