import {
  getFieldSensitivity,
  isFieldRestricted,
  type DataTable,
  type Field,
  type UUID,
} from "@dashframe/types";
import { applyFloor } from "../read/floor.js";
import type { SharedTool, SharedToolPort } from "./contract.js";
import { isoDate } from "./dates.js";
import {
  boundedInteger,
  inputRecord,
  optionalStringArray,
  stringValue,
} from "./input.js";

const SENSITIVITY = {
  type: "string",
  enum: ["unclassified", "sensitive", "cleared"],
} as const;
const WITHHELD_COLUMNS = {
  type: "array",
  description:
    "Columns whose values are hidden because a person has not marked them Safe. For an unclassified one you need, ask with request_column_review.",
  items: {
    type: "object",
    properties: {
      id: { type: "string" },
      name: { type: "string" },
      sensitivity: SENSITIVITY,
    },
    required: ["id", "name", "sensitivity"],
  },
} as const;

async function findTable(port: SharedToolPort, tableId: string) {
  const table = (await port.list("dataTables")).find(
    (candidate) => candidate.id === tableId,
  );
  if (!table) throw new Error("Data table not found.");
  return table;
}

/** One page, and the table as it was when the host decided what to withhold. */
async function readRows(
  port: SharedToolPort,
  table: DataTable,
  dataFrameId: UUID,
  options: Parameters<SharedToolPort["queryRows"]>[1],
) {
  const page = await port.queryRows(dataFrameId, options);
  const readable = new Set<string>(
    table.fields
      .filter((field) => !isFieldRestricted(field))
      .map(({ id }) => id),
  );
  // A person marked a column between the two reads.
  const changed =
    page.status === "ready" &&
    page.schema?.some(({ id, restricted }) => restricted && readable.has(id));
  return { page, table: changed ? await findTable(port, table.id) : table };
}

function rowsByFieldName(
  rows: readonly Record<string, unknown>[],
  fields: readonly Field[],
): Record<string, unknown>[] {
  return rows.map((row) =>
    Object.fromEntries(
      fields.flatMap((field) => {
        const value = row[field.id] ?? row[field.columnName ?? field.name];
        // A host that left the column out must not read as an empty cell.
        return value === undefined && isFieldRestricted(field)
          ? []
          : [
              [
                field.name,
                (field.type === "date" ? isoDate(value) : value) ?? null,
              ],
            ];
      }),
    ),
  );
}

function withheldColumns(fields: readonly Field[]) {
  return fields
    .filter((field) => isFieldRestricted(field))
    .map((field) => ({
      id: field.id,
      name: field.name,
      sensitivity: getFieldSensitivity(field),
    }));
}

function parseTableSort(value: unknown, fields: readonly Field[]) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 3)
    throw new Error("sort must contain at most 3 keys.");
  return value.map((candidate) => {
    const item = inputRecord(candidate);
    const fieldId = stringValue(item, "fieldId");
    const field = fields.find(({ id }) => id === fieldId);
    if (!field) throw new Error("sort contains a field outside this table.");
    // Row order would rank the values the floor hides.
    if (isFieldRestricted(field))
      throw new Error(
        "sort contains a field that is not marked Safe. If it is unclassified, ask a person with request_column_review.",
      );
    if (item.direction !== "asc" && item.direction !== "desc")
      throw new Error("sort direction must be asc or desc.");
    return {
      fieldId: fieldId as UUID,
      direction: item.direction as "asc" | "desc",
    };
  });
}

const listConnectors: SharedTool = {
  name: "list_connectors",
  title: "List connectors",
  description:
    "List the connector types this DashFrame app can use, including their authentication and input requirements. A person connects a source in DashFrame; no tool accepts credentials.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  outputSchema: {
    type: "object",
    properties: {
      connectors: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            name: { type: "string" },
            description: { type: "string" },
            sourceType: { type: "string" },
            authKind: { type: "string" },
            accept: { type: "string" },
            unavailableReason: { type: "string" },
          },
          required: ["id", "name", "description", "sourceType", "authKind"],
        },
      },
    },
    required: ["connectors"],
  },
  annotations: { readOnlyHint: true, untrustedContentHint: false },
  async run(port) {
    return {
      connectors: (await port.listConnectors()).map(
        ({
          id,
          name,
          description,
          sourceType,
          authKind,
          accept,
          unavailableReason,
        }) => ({
          id,
          name,
          description,
          sourceType,
          authKind,
          ...(accept ? { accept } : {}),
          ...(unavailableReason ? { unavailableReason } : {}),
        }),
      ),
    };
  },
};

const listDataSources: SharedTool = {
  name: "list_data_sources",
  title: "List data sources",
  description:
    "List data sources and their tables in the current DashFrame project. Start here, then use describe_table for column ids.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  outputSchema: {
    type: "object",
    properties: {
      dataSources: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            name: { type: "string" },
            connectorType: { type: "string" },
            tables: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  id: { type: "string" },
                  name: { type: "string" },
                  sourceTable: { type: "string" },
                  loaded: { type: "boolean" },
                },
                required: ["id", "name", "sourceTable", "loaded"],
              },
            },
          },
          required: ["id", "name", "connectorType", "tables"],
        },
      },
    },
    required: ["dataSources"],
  },
  annotations: { readOnlyHint: true, untrustedContentHint: true },
  async run(port) {
    const [sources, tables] = await Promise.all([
      port.list("dataSources"),
      port.list("dataTables"),
    ]);
    return {
      dataSources: sources.map((source) => ({
        id: source.id,
        name: source.name,
        connectorType: source.type,
        tables: tables
          .filter((table) => table.dataSourceId === source.id)
          .map((table) => ({
            id: table.id,
            name: table.name,
            sourceTable: table.table,
            loaded: Boolean(table.dataFrameId),
          })),
      })),
    };
  },
};

const describeTable: SharedTool = {
  name: "describe_table",
  title: "Describe table",
  description:
    "Describe one DashFrame table's columns and return up to three sample values per column. Values of columns not marked Safe are left out or replaced by placeholders.",
  inputSchema: {
    type: "object",
    properties: {
      tableId: {
        type: "string",
        description: "Data table id from list_data_sources.",
      },
    },
    required: ["tableId"],
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    properties: {
      table: { type: "object" },
      columns: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            name: { type: "string" },
            sourceName: { type: "string" },
            type: { type: "string" },
            sensitivity: SENSITIVITY,
            sampleValues: { type: "array" },
          },
          required: ["id", "name", "sourceName", "type", "sensitivity"],
        },
      },
      masked: { type: "boolean" },
      valueTier: { type: "string" },
      rowCount: { type: ["integer", "null"] },
      withheldColumns: WITHHELD_COLUMNS,
    },
    required: ["table", "columns", "masked", "rowCount", "withheldColumns"],
  },
  annotations: { readOnlyHint: true, untrustedContentHint: true },
  async run(port, rawInput) {
    const found = await findTable(
      port,
      stringValue(inputRecord(rawInput), "tableId"),
    );
    // A table whose columns are all hidden can refuse the read; its columns
    // are still worth describing.
    const { page, table } = found.dataFrameId
      ? await readRows(port, found, found.dataFrameId, { limit: 5 })
      : { page: null, table: found };
    const allHidden = table.fields.every((field) => isFieldRestricted(field));
    if (page?.status === "failed" && !allHidden) throw new Error(page.message);
    const ready = page?.status === "ready" ? page : null;
    const gated = applyFloor(
      { kind: "dataTable", id: table.id },
      table.fields,
      {
        sampleRows: rowsByFieldName(ready?.rows ?? [], table.fields),
        maxRows: 3,
      },
    );
    return {
      table: { id: table.id, name: table.name, sourceTable: table.table },
      columns: table.fields.map((field) => ({
        id: field.id,
        name: field.name,
        sourceName: field.columnName ?? field.name,
        type: field.type,
        sensitivity: field.sensitivity ?? "unclassified",
        sampleValues: [
          ...new Set((gated.sample?.rows ?? []).map((row) => row[field.name])),
        ].filter((value) => value !== undefined),
      })),
      masked: gated.masked,
      ...(gated.sample ? { valueTier: gated.sample.tier } : {}),
      rowCount: ready?.totalCount ?? null,
      withheldColumns: withheldColumns(table.fields),
    };
  },
};

const queryData: SharedTool = {
  name: "query_data",
  title: "Query data",
  description:
    "Read a bounded page from one loaded DashFrame table. Optionally project fields and sort; this cannot run SQL or mutate data. Values of columns not marked Safe are left out or replaced by placeholders, and such a column cannot be sorted by.",
  inputSchema: {
    type: "object",
    properties: {
      tableId: {
        type: "string",
        description: "Data table id from list_data_sources.",
      },
      fieldIds: {
        type: "array",
        items: { type: "string" },
        maxItems: 50,
        description: "Column ids to return. Omit for every column.",
      },
      offset: { type: "integer", minimum: 0 },
      limit: { type: "integer", minimum: 1, maximum: 100, default: 50 },
      sort: {
        type: "array",
        maxItems: 3,
        items: {
          type: "object",
          properties: {
            fieldId: { type: "string" },
            direction: { type: "string", enum: ["asc", "desc"] },
          },
          required: ["fieldId", "direction"],
          additionalProperties: false,
        },
      },
    },
    required: ["tableId"],
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    properties: {
      table: { type: "object" },
      schema: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            name: { type: "string" },
            type: { type: "string" },
            sensitivity: SENSITIVITY,
          },
          required: ["id", "name", "type", "sensitivity"],
        },
      },
      rows: { type: "array", items: { type: "object" } },
      masked: { type: "boolean" },
      valueTier: { type: "string" },
      truncated: { type: "boolean" },
      totalCount: { type: "integer" },
      page: { type: "object" },
      withheldColumns: WITHHELD_COLUMNS,
    },
    required: ["table", "schema", "rows", "masked", "totalCount", "page"],
  },
  annotations: { readOnlyHint: true, untrustedContentHint: true },
  async run(port, rawInput) {
    const input = inputRecord(rawInput);
    const found = await findTable(port, stringValue(input, "tableId"));
    if (!found.dataFrameId) throw new Error("Data table has no loaded data.");
    const fieldIds = new Set(optionalStringArray(input, "fieldIds"));
    const known = new Set<string>(found.fields.map((field) => field.id));
    if ([...fieldIds].some((id) => !known.has(id)))
      throw new Error("fieldIds contains a field outside this table.");
    const { page, table } = await readRows(port, found, found.dataFrameId, {
      offset: boundedInteger(input.offset, 0, 0, 1_000_000, "offset"),
      limit: boundedInteger(input.limit, 50, 1, 100, "limit"),
      sort: parseTableSort(input.sort, found.fields),
    });
    if (page.status === "failed") throw new Error(page.message);
    const selected = fieldIds.size
      ? table.fields.filter((field) => fieldIds.has(field.id))
      : table.fields;
    const gated = applyFloor({ kind: "dataTable", id: table.id }, selected, {
      sampleRows: rowsByFieldName(page.rows, selected),
      maxRows: page.rows.length,
    });
    return {
      table: { id: table.id, name: table.name },
      schema: selected.map((field) => ({
        id: field.id,
        name: field.name,
        type: field.type,
        sensitivity: field.sensitivity ?? "unclassified",
      })),
      rows: gated.sample?.rows ?? [],
      masked: gated.masked,
      ...(gated.sample ? { valueTier: gated.sample.tier } : {}),
      truncated: gated.sample?.truncated ?? false,
      totalCount: page.totalCount,
      page: page.page,
      withheldColumns: withheldColumns(selected),
    };
  },
};

export const READ_TOOLS: readonly SharedTool[] = [
  listConnectors,
  listDataSources,
  describeTable,
  queryData,
];
