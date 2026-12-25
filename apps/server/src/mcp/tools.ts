import { checkDraftedCharts, draftedChartIds } from "./chart-checks";
import { draftOutdatedNotes, outdatedNoteLines } from "./outdated-notes";
import {
  COMMAND_GUIDE,
  createReadTools,
  CREDENTIAL_COMMAND_ARG_FIELDS,
  defineToolHandler,
  DRAFT_SAFE_COMMANDS,
  Type,
  validateToolArgs,
  type GraphReader,
  type TSchema,
} from "@dashframe/assistant";
import {
  AGGREGATIONS,
  CHART_TYPE_METADATA,
  cmd,
  COMMAND_PATHS,
  type Command,
  type CommandName,
  type CommandPayloads,
} from "@dashframe/types";
import { isSecretRef } from "@wystack/secret-vault";
import type { ApplicationOperations } from "../host/application";

import { createAssistantReadHost } from "../assistant-read-host";
import { isPrincipal } from "@wystack/identity";
const DRAFT_UNAVAILABLE = "Draft unavailable";
import { assertKnownCommandPaths } from "../host/commands";
import { REPORT_APP_URI } from "./report-app";
import {
  commandNameOf,
  createDraftReviewTools,
  draftSteps,
  draftIntentSchema,
  reviewLink,
  reviewUrlSchema,
  type DraftRevision,
} from "./draft-tools";
import type { McpMode, McpRequestContext } from "./route";
import {
  DATE_GROUP_HELP,
  DATE_GROUP_NAMES,
  dateGroup,
  isoDate,
  type SharedToolPort,
} from "@dashframe/assistant/shared-tools";
import {
  createSharedMcpTools,
  confirmed,
  unconfirmedProposal,
} from "./shared-tools";
import { createViewTools } from "./view-tools";
import { createWaitTool } from "./wait-tool";

type AssistantTool = {
  name: string;
  description: string;
  parameters: TSchema;
  execute: (
    toolCallId: string,
    params: never,
  ) => Promise<{
    content: Array<{ type: "text"; text: string }>;
    details: unknown;
  }>;
};

export interface McpTool {
  name: string;
  title?: string;
  description: string;
  inputSchema: TSchema;
  outputSchema?: TSchema;
  annotations?: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint?: boolean;
    openWorldHint: boolean;
  };
  _meta?: Record<string, unknown>;
  execute(
    args: unknown,
    /** Aborts when the client cancels the call. */
    signal?: AbortSignal,
  ): Promise<{
    content: Array<{ type: "text"; text: string }>;
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
  }>;
}

/** The write tool's name — snake_case, matching the read tools. */
export const DRAFT_BATCH_TOOL_NAME = "draft_batch";
const LIST_DRAFTS_TOOL_NAME = "list_drafts";
const READ_DRAFT_TOOL_NAME = "read_draft";
const REVISE_DRAFT_TOOL_NAME = "revise_draft";

const DATA_QUERY_MAX_LIMIT = 500;
const REPORT_PREVIEW_LIMIT = 50;
const REPORT_INITIAL_PAGE_LIMIT = 10;
const REPORT_SCHEMA_LIMIT = 100;

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const CLOSED_SCHEMA = { additionalProperties: false } as const;
const ARTIFACT_KINDS = [
  "dataSource",
  "dataTable",
  "dataFrame",
  "insight",
  "visualization",
  "dashboard",
] as const;

const artifactKindSchema = Type.Union(
  ARTIFACT_KINDS.map((kind) => Type.Literal(kind)),
);
const nodeRefSchema = Type.Object(
  {
    kind: artifactKindSchema,
    id: Type.String({ format: "uuid" }),
  },
  CLOSED_SCHEMA,
);
const nodeSummarySchema = Type.Object(
  {
    ref: nodeRefSchema,
    name: Type.String(),
  },
  CLOSED_SCHEMA,
);
const frameFieldSchema = Type.Object(
  {
    id: Type.String(),
    name: Type.String(),
    type: Type.String(),
    restricted: Type.Optional(
      Type.Literal(true, {
        description:
          "This column's values are withheld because a column behind it is not marked Safe. Rows omit it.",
      }),
    ),
  },
  CLOSED_SCHEMA,
);
const withheldSchema = Type.Optional(
  Type.String({
    description:
      "Which columns are withheld from agents, and how to change it.",
  }),
);
const frameMetadataSchema = Type.Object(
  {
    dataFrameId: Type.String({ format: "uuid" }),
    schema: Type.Array(frameFieldSchema),
    rowCount: Type.Optional(Type.Integer({ minimum: 0 })),
    withheld: withheldSchema,
    provenance: Type.Object(
      {
        connectorKind: Type.String(),
        bindingVersion: Type.String(),
      },
      CLOSED_SCHEMA,
    ),
    fetchedAt: Type.Number(),
  },
  CLOSED_SCHEMA,
);
const readyMaterializationSchema = Type.Object(
  {
    status: Type.Literal("ready"),
    ...frameMetadataSchema.properties,
  },
  CLOSED_SCHEMA,
);
const failedMaterializationSchema = Type.Object(
  {
    status: Type.Literal("failed"),
    code: Type.String(),
    message: Type.String(),
    retryable: Type.Boolean(),
    lastSuccessful: Type.Optional(
      Type.Object(
        {
          stale: Type.Literal(true),
          ...frameMetadataSchema.properties,
        },
        CLOSED_SCHEMA,
      ),
    ),
  },
  CLOSED_SCHEMA,
);
const materializationOutputSchema = Type.Object(
  {
    status: Type.Union([Type.Literal("ready"), Type.Literal("failed")]),
    dataFrameId: Type.Optional(Type.String({ format: "uuid" })),
    schema: Type.Optional(Type.Array(frameFieldSchema)),
    rowCount: Type.Optional(Type.Integer({ minimum: 0 })),
    withheld: withheldSchema,
    provenance: Type.Optional(
      Type.Object(
        {
          connectorKind: Type.String(),
          bindingVersion: Type.String(),
        },
        CLOSED_SCHEMA,
      ),
    ),
    fetchedAt: Type.Optional(Type.Number()),
    code: Type.Optional(Type.String()),
    message: Type.Optional(Type.String()),
    retryable: Type.Optional(Type.Boolean()),
    lastSuccessful: Type.Optional(
      Type.Object(
        {
          stale: Type.Literal(true),
          ...frameMetadataSchema.properties,
        },
        CLOSED_SCHEMA,
      ),
    ),
  },
  {
    ...CLOSED_SCHEMA,
    oneOf: [readyMaterializationSchema, failedMaterializationSchema],
  },
);

function publicMaterializationResult(
  value: Record<string, unknown>,
): Record<string, unknown> {
  if (value.status === "ready") {
    return {
      status: "ready",
      dataFrameId: value.dataFrameId,
      schema: value.schema,
      ...restrictedMetadata(value),
      provenance: value.provenance,
      fetchedAt: value.fetchedAt,
    };
  }
  const message =
    value.code === "INSIGHT_NOT_FOUND"
      ? "No saved Insight has this id. It may not exist, or it may still be an unpublished draft: publish the draft before running it, or use fetch_data for an unsaved definition."
      : value.message;
  return {
    status: "failed",
    code: value.code,
    message,
    retryable: value.retryable,
    ...(typeof value.lastSuccessful === "object" &&
    value.lastSuccessful !== null
      ? {
          lastSuccessful: publicStaleFrame(
            value.lastSuccessful as Record<string, unknown>,
          ),
        }
      : {}),
  };
}

/** The host omits the row count when a restricted column chose the rows. */
function restrictedMetadata(value: Record<string, unknown>) {
  return {
    ...(value.rowCount === undefined ? {} : { rowCount: value.rowCount }),
    ...(value.withheld === undefined ? {} : { withheld: value.withheld }),
  };
}

function publicStaleFrame(value: Record<string, unknown>) {
  return {
    stale: true,
    dataFrameId: value.dataFrameId,
    schema: value.schema,
    ...restrictedMetadata(value),
    provenance: value.provenance,
    fetchedAt: value.fetchedAt,
  };
}

const readToolOutputSchemas: Readonly<Record<string, TSchema>> = {
  read_neighborhood: Type.Object(
    {
      neighborhood: Type.Optional(
        Type.Object(
          {
            center: nodeSummarySchema,
            downstream: Type.Array(nodeSummarySchema),
            upstream: Type.Array(nodeSummarySchema),
          },
          CLOSED_SCHEMA,
        ),
      ),
      error: Type.Optional(Type.String()),
    },
    CLOSED_SCHEMA,
  ),
  read_graph: Type.Object(
    {
      reached: Type.Array(
        Type.Object(
          {
            ...nodeSummarySchema.properties,
            depth: Type.Integer({ minimum: 0, maximum: 6 }),
          },
          CLOSED_SCHEMA,
        ),
      ),
    },
    CLOSED_SCHEMA,
  ),
  find_nodes: Type.Object(
    { hits: Type.Array(nodeSummarySchema) },
    CLOSED_SCHEMA,
  ),
  read_artifact: Type.Object(
    {
      kind: Type.Optional(artifactKindSchema),
      definition: Type.Optional(Type.Any()),
      error: Type.Optional(Type.String()),
    },
    CLOSED_SCHEMA,
  ),
  read_data: Type.Object(
    {
      node: Type.Optional(nodeRefSchema),
      masked: Type.Optional(Type.Boolean()),
      resolution: Type.Optional(
        Type.Union([Type.Literal("complete"), Type.Literal("unresolved")]),
      ),
      unresolvedReason: Type.Optional(Type.String()),
      columns: Type.Optional(
        Type.Array(
          Type.Object(
            {
              name: Type.String(),
              type: Type.String(),
              sensitivity: Type.Union([
                Type.Literal("unclassified"),
                Type.Literal("sensitive"),
                Type.Literal("cleared"),
              ]),
              stats: Type.Optional(
                Type.Object(
                  {
                    rowCount: Type.Optional(Type.Integer({ minimum: 0 })),
                    nullCount: Type.Optional(Type.Integer({ minimum: 0 })),
                    distinctCount: Type.Optional(Type.Integer({ minimum: 0 })),
                  },
                  CLOSED_SCHEMA,
                ),
              ),
            },
            CLOSED_SCHEMA,
          ),
        ),
      ),
      sample: Type.Optional(
        Type.Object(
          {
            tier: Type.Union([
              Type.Literal("raw"),
              Type.Literal("mixed"),
              Type.Literal("obfuscated"),
            ]),
            rows: Type.Array(Type.Record(Type.String(), Type.Any())),
            rowCount: Type.Integer({ minimum: 0 }),
            truncated: Type.Boolean(),
          },
          CLOSED_SCHEMA,
        ),
      ),
      error: Type.Optional(Type.String()),
    },
    CLOSED_SCHEMA,
  ),
  read_source: Type.Object(
    {
      file: Type.Optional(Type.String()),
      text: Type.Optional(Type.String()),
      error: Type.Optional(Type.String()),
    },
    CLOSED_SCHEMA,
  ),
};

const draftedChartsSchema = Type.Optional(
  Type.Array(
    Type.Object(
      {
        visualizationId: Type.String(),
        status: Type.Union([
          Type.Literal("ready"),
          Type.Literal("too_dense"),
          Type.Literal("unchecked"),
        ]),
        code: Type.Optional(Type.Literal("CHART_TOO_DENSE")),
        message: Type.Optional(Type.String()),
        mark: Type.Optional(
          Type.Union([Type.Literal("bar"), Type.Literal("point")]),
        ),
        count: Type.Optional(Type.Integer({ minimum: 0 })),
        limit: Type.Optional(Type.Integer({ minimum: 1 })),
        dates: Type.Optional(
          Type.Object(
            {
              from: Type.Optional(Type.String()),
              to: Type.Optional(Type.String()),
              counts: Type.Record(Type.String(), Type.Integer({ minimum: 0 })),
            },
            CLOSED_SCHEMA,
          ),
        ),
      },
      CLOSED_SCHEMA,
    ),
  ),
);

const draftBatchOutputSchema = Type.Object(
  {
    draftId: Type.String({ format: "uuid" }),
    commandCount: Type.Integer({ minimum: 1 }),
    reviewUrl: reviewUrlSchema,
    outdatedNotes: Type.Optional(
      Type.Array(
        Type.Object(
          {
            dashboardId: Type.String(),
            dashboardName: Type.String(),
            noteId: Type.String(),
            content: Type.String(),
            chartNames: Type.Array(Type.String()),
          },
          CLOSED_SCHEMA,
        ),
      ),
    ),
    charts: draftedChartsSchema,
  },
  CLOSED_SCHEMA,
);

function outputSchemaForAssistantTool(
  name: string,
  isReadTool: boolean,
): TSchema {
  if (!isReadTool) return draftBatchOutputSchema;
  const schema = readToolOutputSchemas[name];
  if (schema === undefined) {
    throw new Error(`Missing MCP output schema for read tool "${name}".`);
  }
  return schema;
}

function dataTool(
  app: ApplicationOperations,
  context: McpRequestContext,
  name: string,
  description: string,
  inputSchema: TSchema,
  outputSchema: TSchema,
  path: "fetchData" | "runInsight" | "queryDataFrame",
): McpTool {
  return {
    name,
    description,
    inputSchema,
    outputSchema,
    annotations:
      path === "queryDataFrame"
        ? READ_ONLY_ANNOTATIONS
        : {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: true,
          },
    ...(path === "queryDataFrame"
      ? {
          _meta: {
            ui: { visibility: ["model", "app"] },
            "openai/widgetAccessible": true,
          },
        }
      : {}),
    async execute(args) {
      const checked = validateToolArgs(inputSchema, args);
      if (!checked.ok) throw new Error(checked.error.message);
      const response = await app.execute(
        path,
        { ...queryInput(checked.value as object), audience: "agent" },
        { principal: context.principal },
      );
      const rawResult = response as Record<string, unknown>;
      const result =
        path === "queryDataFrame"
          ? withReadableDates(rawResult)
          : publicMaterializationResult(rawResult);
      const failed = result.status === "failed";
      return {
        content: [
          {
            type: "text",
            // Clients that read only text still get the host-authored code
            // and message, which are the same safe fields structuredContent
            // carries.
            text: failed ? failureText(name, result) : JSON.stringify(result),
          },
        ],
        ...(failed ? { isError: true } : {}),
        structuredContent: result,
      };
    },
  };
}

/** Turns the period names an agent gives into the host's chart grouping. */
function queryInput(input: {
  groupDates?: Array<{ fieldId: string; by: string }>;
  insight?: {
    selectedFields: string[];
    metrics: Array<{ columnName?: string }>;
    filters?: Array<{ field: string }>;
    sorts?: Array<{ field: string }>;
  };
}): object {
  const { groupDates, insight, ...rest } = input;
  if (!insight) return rest;
  if (!groupDates?.length) return { ...rest, insight };
  if (!insight.metrics.length)
    throw new Error("groupDates needs at least one metric to add up.");
  // The host filters and orders by a metric per raw date, before it groups the
  // dates, so both would describe single dates and not the periods.
  if (insight.sorts?.some(({ field }) => field.startsWith("metric_")))
    throw new Error(
      "With groupDates, leave the metric out of sorts and sort the result with query_data_frame's sort instead.",
    );
  const totals = new Set(insight.metrics.map(({ columnName }) => columnName));
  if (
    insight.filters?.some(
      ({ field }) => field.startsWith("metric_") || totals.has(field),
    )
  )
    throw new Error(
      "With groupDates, a filter on a metric would drop single dates before they are added up. Read the grouped result and pick the periods from it. To filter rows by a metric's source column, name it by its field id.",
    );
  return {
    ...rest,
    insight,
    presentation: {
      dimensions: insight.selectedFields,
      transforms: Object.fromEntries(
        groupDates.map(({ fieldId, by }) => [fieldId, dateGroup(by)]),
      ),
    },
  };
}

/** Rows keep dates as numbers; an agent reads and filters them as text. */
function withReadableDates(
  result: Record<string, unknown>,
): Record<string, unknown> {
  if (!Array.isArray(result.schema) || !Array.isArray(result.rows))
    return result;
  const dates = new Set(
    result.schema
      .filter(isFrameField)
      .filter(({ type }) => type === "date")
      .map(({ id }) => id),
  );
  if (!dates.size) return result;
  return {
    ...result,
    rows: result.rows.map((row: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
          key,
          dates.has(key) ? isoDate(value) : value,
        ]),
      ),
    ),
  };
}

function failureText(name: string, result: Record<string, unknown>): string {
  const code = typeof result.code === "string" ? result.code : undefined;
  const message =
    typeof result.message === "string" ? result.message : undefined;
  if (!code) return "The requested data operation failed.";
  const detail = message ? `: ${message}` : ".";
  return `${name} failed with ${code}${detail}`;
}

function frameFailure(page: Record<string, unknown>) {
  const failed = {
    status: "failed" as const,
    code: typeof page.code === "string" ? page.code : "FRAME_UNAVAILABLE",
    message:
      typeof page.message === "string"
        ? page.message
        : "The requested DataFrame is unavailable.",
  };
  return {
    content: [{ type: "text" as const, text: failed.message }],
    isError: true,
    structuredContent: failed,
  };
}

function frameEntry(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

type FrameField = {
  id: string;
  name: string;
  type: string;
  restricted?: true;
};
type ReadyFramePage = {
  schema: FrameField[];
  rows: Array<Record<string, unknown>>;
  totalCount: number;
  withheld?: string;
  page: { offset: number; limit: number; returned: number };
};

function isNonNegativeInteger(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    Number.isFinite(value) &&
    value >= 0
  );
}

function isFrameField(value: unknown): value is FrameField {
  const field = frameEntry(value);
  return (
    field !== null &&
    typeof field.id === "string" &&
    typeof field.name === "string" &&
    typeof field.type === "string"
  );
}

function readyFramePage(value: unknown): ReadyFramePage | null {
  const result = frameEntry(value);
  const page = frameEntry(result?.page);
  if (
    result?.status !== "ready" ||
    !Array.isArray(result.schema) ||
    !result.schema.every(isFrameField) ||
    !Array.isArray(result.rows) ||
    result.rows.length > REPORT_PREVIEW_LIMIT ||
    !isNonNegativeInteger(result.totalCount) ||
    page === null ||
    !isNonNegativeInteger(page.offset) ||
    !isNonNegativeInteger(page.limit) ||
    page.limit < 1 ||
    page.limit > REPORT_PREVIEW_LIMIT ||
    !isNonNegativeInteger(page.returned) ||
    page.returned > page.limit ||
    page.returned !== result.rows.length
  ) {
    return null;
  }
  const rows = result.rows.map(frameEntry);
  if (rows.some((row) => row === null)) return null;
  return {
    schema: result.schema,
    rows: rows.filter((row): row is Record<string, unknown> => row !== null),
    totalCount: result.totalCount,
    ...(typeof result.withheld === "string"
      ? { withheld: result.withheld }
      : {}),
    page: {
      offset: page.offset,
      limit: page.limit,
      returned: page.returned,
    },
  };
}

function boundedFrameRows(
  schema: FrameField[],
  rows: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  return rows.map((row) => {
    const projected: Record<string, unknown> = {};
    for (const field of schema) {
      if (Object.hasOwn(row, field.id)) projected[field.id] = row[field.id];
      else if (Object.hasOwn(row, field.name))
        projected[field.id] = row[field.name];
      else projected[field.id] = null;
    }
    return projected;
  });
}

function frameFreshness(entry: Record<string, unknown>): {
  state: "fresh" | "snapshot" | "stale";
  fetchedAt?: number;
} {
  const fetchedAt =
    typeof entry.lastRefreshedAt === "number" &&
    Number.isFinite(entry.lastRefreshedAt)
      ? entry.lastRefreshedAt
      : undefined;
  let state: "fresh" | "snapshot" | "stale" = "snapshot";
  if (typeof entry.insightId === "string") {
    state = entry.currentInsightResult === true ? "fresh" : "stale";
  }
  return { state, ...(fetchedAt === undefined ? {} : { fetchedAt }) };
}

function frameTitle(value: unknown): string {
  return typeof value === "string" ? value : "DashFrame data report";
}

function renderDataFrameTool(
  app: ApplicationOperations,
  context: McpRequestContext,
): McpTool {
  const closed = { additionalProperties: false };
  const inputSchema = Type.Object(
    {
      dataFrameId: Type.String({
        format: "uuid",
        description:
          "Server-minted immutable DataFrame id returned by fetch_data, " +
          "run_insight, or another DashFrame data tool.",
      }),
      title: Type.Optional(
        Type.String({
          minLength: 1,
          maxLength: 120,
          description: "Short user-facing report title.",
        }),
      ),
      view: Type.Optional(
        Type.Union(
          ["table", "chart", "overview"].map((value) => Type.Literal(value)),
          {
            description:
              "Focused inline presentation. Use table by default, chart for " +
              "a numeric trend, or overview only when chart and table both " +
              "add distinct value.",
          },
        ),
      ),
    },
    closed,
  );
  const pageSchema = Type.Object(
    {
      offset: Type.Integer({ minimum: 0 }),
      limit: Type.Integer({ minimum: 1, maximum: REPORT_PREVIEW_LIMIT }),
      returned: Type.Integer({ minimum: 0, maximum: REPORT_PREVIEW_LIMIT }),
    },
    closed,
  );
  // MCP tool output schemas must themselves be JSON Schema objects. Keep the
  // discriminant required and branch-specific fields optional at this wire
  // boundary; the handler still returns one complete ready or failed shape.
  const outputSchema = Type.Object(
    {
      status: Type.Union([Type.Literal("ready"), Type.Literal("failed")]),
      report: Type.Optional(
        Type.Object(
          {
            title: Type.String(),
            view: Type.Union([
              Type.Literal("table"),
              Type.Literal("chart"),
              Type.Literal("overview"),
            ]),
            dataFrameId: Type.String({ format: "uuid" }),
            schema: Type.Array(frameFieldSchema, {
              maxItems: REPORT_SCHEMA_LIMIT,
            }),
            rows: Type.Array(Type.Record(Type.String(), Type.Any()), {
              maxItems: REPORT_PREVIEW_LIMIT,
            }),
            withheld: withheldSchema,
            columnCount: Type.Integer({ minimum: 0 }),
            totalCount: Type.Integer({ minimum: 0 }),
            page: pageSchema,
            freshness: Type.Object(
              {
                state: Type.Union([
                  Type.Literal("fresh"),
                  Type.Literal("snapshot"),
                  Type.Literal("stale"),
                ]),
                fetchedAt: Type.Optional(Type.Number()),
              },
              closed,
            ),
          },
          closed,
        ),
      ),
      code: Type.Optional(Type.String()),
      message: Type.Optional(Type.String()),
    },
    closed,
  );

  return {
    name: "render_data_frame",
    title: "Render DashFrame report",
    description:
      "Use this when the user should see a DashFrame report inline. First " +
      "materialize or locate a server-owned DataFrame with fetch_data, " +
      "run_insight, or another data tool, then pass its dataFrameId here. " +
      "Returns a bounded report preview and remains useful as structured data " +
      "when the host cannot render MCP Apps.",
    inputSchema,
    outputSchema,
    annotations: READ_ONLY_ANNOTATIONS,
    _meta: {
      ui: {
        resourceUri: REPORT_APP_URI,
        visibility: ["model", "app"],
      },
      "openai/outputTemplate": REPORT_APP_URI,
      "openai/widgetAccessible": true,
      "openai/toolInvocation/invoking": "Preparing report…",
      "openai/toolInvocation/invoked": "Report ready",
    },
    async execute(args) {
      const checked = validateToolArgs(inputSchema, args);
      if (!checked.ok) throw new Error(checked.error.message);
      const { dataFrameId, view = "table" } = checked.value as {
        dataFrameId: string;
        title?: string;
        view?: "table" | "chart" | "overview";
      };
      const [entryResponse, pageResponse] = await Promise.all([
        app.execute(
          "getDataFrameEntry",
          { id: dataFrameId },
          { principal: context.principal },
        ),
        app.execute(
          "queryDataFrame",
          {
            dataFrameId,
            offset: 0,
            limit: REPORT_INITIAL_PAGE_LIMIT,
            audience: "agent",
          },
          { principal: context.principal },
        ),
      ]);
      const rawPage = frameEntry(pageResponse) ?? {};
      const page = readyFramePage(withReadableDates(rawPage));
      if (page === null) return frameFailure(rawPage);
      const entry = frameEntry(entryResponse);
      if (entry === null) {
        return frameFailure({ code: "FRAME_NOT_FOUND" });
      }
      const freshness = frameFreshness(entry);
      const title = frameTitle((checked.value as { title?: unknown }).title);
      // The report shows only what the agent may see; `withheld` names the rest.
      const visible = page.schema.filter((field) => !field.restricted);
      const schema = visible.slice(0, REPORT_SCHEMA_LIMIT);
      const report = {
        status: "ready" as const,
        report: {
          title,
          view,
          dataFrameId,
          schema,
          rows: boundedFrameRows(schema, page.rows),
          ...(page.withheld ? { withheld: page.withheld } : {}),
          columnCount: visible.length,
          totalCount: page.totalCount,
          page: page.page,
          freshness,
        },
      };
      return {
        content: [
          {
            type: "text",
            text:
              `${title}: ${String(page.totalCount)} rows across ` +
              `${visible.length} columns. ` +
              "The structured result contains a bounded preview; use " +
              "query_data_frame for additional pages." +
              (page.withheld ? ` ${page.withheld}` : ""),
          },
        ],
        structuredContent: report,
      };
    },
  };
}

function createDataTools(
  app: ApplicationOperations,
  context: McpRequestContext,
): McpTool[] {
  const closed = { additionalProperties: false };
  const filter = Type.Object(
    {
      id: Type.Optional(Type.String()),
      field: Type.String({
        minLength: 1,
        description:
          "A field id or column name, which filters rows before they are added up, or metric_<metric id> with - written as _, which filters the totals. The column name of a metric's source filters its total; use the field id to filter its rows. Unknown fields fail with FETCH_INVALID_REFERENCE.",
      }),
      operator: Type.Union([
        Type.Literal("eq"),
        Type.Literal("ne"),
        Type.Literal("gt"),
        Type.Literal("gte"),
        Type.Literal("lt"),
        Type.Literal("lte"),
        Type.Literal("contains"),
        Type.Literal("in"),
        Type.Literal("between"),
      ]),
      value: Type.Any(),
    },
    closed,
  );
  const insight = Type.Object(
    {
      baseTableId: Type.String({ minLength: 1 }),
      selectedFields: Type.Array(Type.String({ minLength: 1 }), {
        description:
          "Field ids of the base table, a joined table, or the base Insight's outputs (not column names). Unknown ids fail with FETCH_INVALID_REFERENCE.",
      }),
      metrics: Type.Array(
        Type.Object(
          {
            id: Type.String(),
            name: Type.String(),
            sourceTable: Type.String(),
            columnName: Type.Optional(Type.String()),
            aggregation: Type.Union(
              AGGREGATIONS.map((value) => Type.Literal(value)),
            ),
          },
          closed,
        ),
      ),
      filters: Type.Optional(Type.Array(filter)),
      sorts: Type.Optional(
        Type.Array(
          Type.Object(
            {
              field: Type.String({
                description:
                  "A result column: field_<field id> or the column name of a selected field, or metric_<metric id> (not the bare metric id), with - written as _. Unknown columns fail with FETCH_INVALID_REFERENCE.",
              }),
              direction: Type.Union([
                Type.Literal("asc"),
                Type.Literal("desc"),
              ]),
            },
            closed,
          ),
        ),
      ),
      joins: Type.Optional(
        Type.Array(
          Type.Object(
            {
              type: Type.Union(
                ["inner", "left", "right", "full"].map((value) =>
                  Type.Literal(value),
                ),
              ),
              rightTableId: Type.String(),
              leftKey: Type.String(),
              rightKey: Type.String(),
            },
            closed,
          ),
        ),
      ),
    },
    closed,
  );
  const savedRuntime = Type.Object(
    {
      filters: Type.Optional(Type.Record(Type.String(), Type.Any())),
      sort: Type.Optional(
        Type.Array(
          Type.Object(
            {
              fieldId: Type.String(),
              direction: Type.Union([
                Type.Literal("asc"),
                Type.Literal("desc"),
              ]),
            },
            closed,
          ),
          { maxItems: 1 },
        ),
      ),
      limit: Type.Optional(Type.Integer({ minimum: 1 })),
    },
    closed,
  );
  const queryOutputSchema = Type.Object(
    {
      status: Type.Union([Type.Literal("ready"), Type.Literal("failed")]),
      schema: Type.Optional(Type.Array(frameFieldSchema)),
      rows: Type.Optional(Type.Array(Type.Record(Type.String(), Type.Any()))),
      totalCount: Type.Optional(Type.Integer({ minimum: 0 })),
      withheld: withheldSchema,
      page: Type.Optional(
        Type.Object(
          {
            offset: Type.Integer({ minimum: 0 }),
            limit: Type.Integer({ minimum: 1, maximum: DATA_QUERY_MAX_LIMIT }),
            returned: Type.Integer({
              minimum: 0,
              maximum: DATA_QUERY_MAX_LIMIT,
            }),
          },
          closed,
        ),
      ),
      code: Type.Optional(Type.String()),
      message: Type.Optional(Type.String()),
    },
    {
      ...closed,
      oneOf: [
        Type.Object(
          {
            status: Type.Literal("ready"),
            schema: Type.Array(frameFieldSchema),
            rows: Type.Array(Type.Record(Type.String(), Type.Any())),
            totalCount: Type.Integer({ minimum: 0 }),
            withheld: withheldSchema,
            page: Type.Object(
              {
                offset: Type.Integer({ minimum: 0 }),
                limit: Type.Integer({
                  minimum: 1,
                  maximum: DATA_QUERY_MAX_LIMIT,
                }),
                returned: Type.Integer({
                  minimum: 0,
                  maximum: DATA_QUERY_MAX_LIMIT,
                }),
              },
              closed,
            ),
          },
          closed,
        ),
        Type.Object(
          {
            status: Type.Literal("failed"),
            code: Type.String(),
            message: Type.String(),
          },
          closed,
        ),
      ],
    },
  );
  return [
    dataTool(
      app,
      context,
      "fetch_data",
      "Materialize an ephemeral Insight result from an already configured DashFrame source. Selected or sorting columns not marked Safe are left out, and `withheld` names them. Returns reusable frame metadata only, never rows or credentials.",
      Type.Object(
        {
          insight,
          groupDates: Type.Optional(
            Type.Array(
              Type.Object(
                {
                  fieldId: Type.String({
                    description: "A date field in selectedFields.",
                  }),
                  by: Type.Union(
                    DATE_GROUP_NAMES.map((value) => Type.Literal(value)),
                  ),
                },
                closed,
              ),
              {
                maxItems: 5,
                description: `Adds the metrics up per period of a date field. ${DATE_GROUP_HELP} Every selected column must be marked Safe.`,
              },
            ),
          ),
        },
        closed,
      ),
      materializationOutputSchema,
      "fetchData",
    ),
    dataTool(
      app,
      context,
      "run_insight",
      "Materialize a saved Insight under its distinct authorization and durable-generation lifecycle. A run with runtime controls returns a temporary frame and leaves the Insight's current result unchanged. Selected or sorting columns not marked Safe are left out, and `withheld` names them. Returns reusable frame metadata only, never rows or credentials.",
      Type.Object(
        {
          insightId: Type.String({ format: "uuid" }),
          runtime: Type.Optional(savedRuntime),
        },
        closed,
      ),
      materializationOutputSchema,
      "runInsight",
    ),
    dataTool(
      app,
      context,
      "query_data_frame",
      "Read one bounded page from a project-owned DataFrame. Columns not marked Safe, and results computed, grouped, filtered, joined or sorted by them, are withheld; the answer names the columns to ask for with request_column_review. Accepts no SQL, table name, provider, credential, or paging token.",
      Type.Object(
        {
          dataFrameId: Type.String({ format: "uuid" }),
          offset: Type.Optional(
            Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
          ),
          limit: Type.Optional(
            Type.Integer({ minimum: 1, maximum: DATA_QUERY_MAX_LIMIT }),
          ),
          sort: Type.Optional(
            Type.Array(
              Type.Object(
                {
                  fieldId: Type.String({ minLength: 1 }),
                  direction: Type.Union([
                    Type.Literal("asc"),
                    Type.Literal("desc"),
                  ]),
                },
                closed,
              ),
              { maxItems: 5 },
            ),
          ),
        },
        closed,
      ),
      queryOutputSchema,
      "queryDataFrame",
    ),
    renderDataFrameTool(app, context),
  ];
}

/** One entry of the write tool's batch, as the agent supplies it. */
interface DraftBatchCommandInput {
  type: string;
  args: Record<string, unknown>;
}

const MCP_DENIED_DRAFT_COMMANDS = new Set(["SetDataSourceConfig"]);

function isMcpDraftSafeCommand(name: string): boolean {
  return DRAFT_SAFE_COMMANDS.has(name) && !MCP_DENIED_DRAFT_COMMANDS.has(name);
}

function draftSafeCommandList(): string {
  return [...DRAFT_SAFE_COMMANDS]
    .filter((name) => isMcpDraftSafeCommand(name))
    .sort()
    .join(", ");
}

export function draftSafeCommandNames(): string[] {
  return [...DRAFT_SAFE_COMMANDS]
    .filter((name) => isMcpDraftSafeCommand(name))
    .sort();
}

const REPORT_DRAFT_EXAMPLE = JSON.stringify(
  {
    intent: "Show which products bring in the most revenue, as you asked",
    commands: [
      {
        type: "CreateInsight",
        args: {
          id: "11111111-1111-4111-8111-111111111111",
          name: "Revenue by product",
          source: {
            sourceType: "dataTable",
            sourceId: "22222222-2222-4222-8222-222222222222",
          },
          selectedFields: ["33333333-3333-4333-8333-333333333333"],
          metrics: [
            {
              id: "44444444-4444-4444-8444-444444444444",
              name: "Revenue",
              sourceTable: "22222222-2222-4222-8222-222222222222",
              columnName: "amount",
              aggregation: "sum",
            },
          ],
        },
      },
      {
        type: "SetInsightSort",
        args: {
          id: "11111111-1111-4111-8111-111111111111",
          sorts: [
            {
              field: "metric_44444444_4444_4444_8444_444444444444",
              direction: "desc",
            },
          ],
        },
      },
      {
        type: "CreateVisualization",
        args: {
          id: "55555555-5555-4555-8555-555555555555",
          name: "Revenue by product",
          insightId: "11111111-1111-4111-8111-111111111111",
          visualizationType: "barY",
          spec: { mark: "bar" },
          encoding: {
            x: "field:33333333-3333-4333-8333-333333333333",
            y: "metric:44444444-4444-4444-8444-444444444444",
            xType: "nominal",
            yType: "quantitative",
          },
        },
      },
      {
        type: "CreateDashboard",
        args: {
          id: "66666666-6666-4666-8666-666666666666",
          name: "Sales report",
          description: "Draft for human review.",
        },
      },
      {
        type: "AddDashboardItem",
        args: {
          dashboardId: "66666666-6666-4666-8666-666666666666",
          item: {
            id: "77777777-7777-4777-8777-777777777777",
            type: "visualization",
            visualizationId: "55555555-5555-4555-8555-555555555555",
            x: 0,
            y: 0,
            width: 8,
            height: 6,
          },
        },
      },
      {
        type: "AddDashboardItem",
        args: {
          dashboardId: "66666666-6666-4666-8666-666666666666",
          item: {
            id: "88888888-8888-4888-8888-888888888888",
            type: "markdown",
            content: "## Summary\nRevenue is led by the top product.",
            x: 8,
            y: 0,
            width: 4,
            height: 6,
          },
        },
      },
    ],
  },
  null,
  2,
);

function mcpCommandSummary(name: string, fallback: string): string {
  if (name === "CreateDataSource") {
    return "Create a credential-free data source.";
  }
  return fallback;
}

function renderMcpCommandGuide(): string {
  const lines = [
    "# Command vocabulary (primary reference)",
    "Each command is applied by name. Credential setup is intentionally",
    "excluded from this MCP surface.",
    "",
  ];
  let group = "";
  for (const entry of COMMAND_GUIDE) {
    if (!isMcpDraftSafeCommand(entry.name)) continue;
    if (entry.group !== group) {
      group = entry.group;
      lines.push(`## ${group}`);
    }
    const credentialFields = new Set(
      CREDENTIAL_COMMAND_ARG_FIELDS[entry.name] ?? [],
    );
    const args = Object.entries(entry.args)
      .filter(
        ([name]) =>
          !credentialFields.has(
            name.replace(/\?$/, "") as "apiKey" | "connectionString",
          ),
      )
      .map(([name, description]) => `${name}: ${description}`)
      .join(", ");
    const summary = mcpCommandSummary(entry.name, entry.summary);
    lines.push(`- ${entry.name} — ${summary}`);
    lines.push(`  args: { ${args} }`);
    if (entry.name in CREDENTIAL_COMMAND_ARG_FIELDS) {
      lines.push(
        "  note: Credential fields and secret references are rejected. Configure " +
          "credentials in DashFrame's trusted UI or provider OAuth flow.",
      );
    } else if (entry.notes) {
      lines.push(`  note: ${entry.notes}`);
    }
  }
  return lines.join("\n");
}

/**
 * The write tool's description carries the whole command vocabulary inline.
 * An MCP client sees tool descriptions and nothing else before it calls, so a
 * guide behind a second round trip is a guide the agent will not read.
 */
function draftBatchDescription(mode: McpMode): string {
  const continuity =
    mode === "stateless"
      ? [
          "draft, never commit. Carry the returned draftId forward: pass it on later",
          "draft_batch calls to append, and on read tools to see the draft overlay.",
        ]
      : [
          "draft, never commit. The server carries the returned draftId for this",
          "session, so later writes and reads continue against the same overlay.",
        ];
  return [
    "Append a batch of draft-safe DashFrame commands to a DashFrame draft.",
    "Nothing here reaches canonical state; only a person can publish the draft.",
    "To add an Insight, chart or dashboard, propose_insight, propose_chart and",
    "propose_dashboard are simpler. To adjust an Insight or chart that exists,",
    "so are propose_insight_change and propose_chart_change. Use this for every",
    "other change.",
    "State the draft's purpose in `intent`: it titles the draft for the person",
    "who reviews it, so say what changes for them and why, not which steps ran.",
    "To fix or remove steps already in a draft, or to continue one a person sent",
    `back, use ${LIST_DRAFTS_TOOL_NAME}, ${READ_DRAFT_TOOL_NAME} and ${REVISE_DRAFT_TOOL_NAME}.`,
    "The batch is atomic: if any command fails, none of its commands are saved.",
    "An existing draft stays unchanged; a failed first batch creates no draftId.",
    "After a command validation failure, correct and resubmit the entire batch",
    "as a new operation without the rejected operationId.",
    "If the outcome is unconfirmed, retry the unchanged batch with the returned",
    "operationId. It may already be saved; do not submit it as a new operation.",
    "Each chart the batch creates or changes is counted against the published",
    "data and listed in `charts`. too_dense means people see a notice instead of",
    "the chart: use the counts given to pick a date grouping, chart type or",
    "narrower insight. unchecked means its data could not be read yet.",
    ...continuity,
    "",
    "Each entry is { type, args } where `type` is a command NAME from the guide",
    "below (not a registry path).",
    `Allowed here: ${draftSafeCommandList()}.`,
    "",
    "Refused at this boundary — do not retry these, they will never succeed:",
    "- DeleteNode. Deletion includes host resource cleanup. Ask a person to delete.",
    "- GetOrCreateDataSource. Use CreateDataSource without credential fields;",
    "  the get-or-create path predates the current draft treatment.",
    "- SetDataSourceConfig. Its open-ended connector config cannot prove that",
    "  nested values are credential-free, so configuration stays in DashFrame.",
    "- Credential material in CreateDataSource. The",
    "  ChatGPT plugin never accepts credentials. Configure them in DashFrame's",
    "  trusted UI or provider OAuth flow, then retry without credential fields.",
    "- Marking a field `cleared`, or changing an existing field's columnName.",
    "  Sensitivity decides what agents may read, so a person sets it. Ask with",
    "  request_column_review.",
    "- Lifecycle procedures (publishDraft, commitBatch, discardDraft). These are",
    "  not commands and are not on this surface at all.",
    "  Publishing is a person's decision.",
    "",
    renderMcpCommandGuide(),
    "",
    "# Complete sorted-chart report example",
    "Replace the example source, field, names, text, and UUIDs with real values.",
    "Sorts use result column identifiers; chart encodings use field:/metric: refs.",
    REPORT_DRAFT_EXAMPLE,
  ].join("\n");
}

function containsCredentialMaterial(value: unknown): boolean {
  if (isSecretRef(value)) return true;
  if (Array.isArray(value)) return value.some(containsCredentialMaterial);
  if (typeof value !== "object" || value === null) return false;
  return Object.entries(value).some(
    ([key, child]) =>
      /api.?key|connection.?string|password|secret|token|auth.?ref/i.test(
        key,
      ) || containsCredentialMaterial(child),
  );
}

/**
 * Sensitivity decides what agents may read, so an agent never proposes to lift
 * it, nor to give a cleared field another column's values.
 */
function changesAgentAccess(
  type: string,
  args: Record<string, unknown>,
): boolean {
  const clears = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(clears);
    if (typeof value !== "object" || value === null) return false;
    return Object.entries(value).some(
      ([key, child]) =>
        (key === "sensitivity" && child === "cleared") || clears(child),
    );
  };
  const updates = args.updates;
  return (
    clears(args) ||
    (type === "UpdateField" &&
      typeof updates === "object" &&
      updates !== null &&
      ["id", "columnName", "tableId"].some((key) =>
        Object.hasOwn(updates, key),
      ))
  );
}

/**
 * The MCP-only policy gate, applied to command NAMES before anything is
 * lowered to a registry path. `draftBatch` itself only checks path membership,
 * so this is the layer that denies `DeleteNode` and `GetOrCreateDataSource`.
 */
function assertDraftSafeBatch(
  commands: readonly DraftBatchCommandInput[],
  toolName: string,
): void {
  for (const { type, args } of commands) {
    if (!isMcpDraftSafeCommand(type)) {
      throw new Error(
        `${toolName}: command "${type}" is not draft-safe. ` +
          `Use one of: ${draftSafeCommandList()}.`,
      );
    }
    if (!(type in COMMAND_PATHS)) {
      throw new Error(
        `${toolName}: command "${type}" is not a known DashFrame ` +
          "command name.",
      );
    }
    if (type === "CreateVisualization" || type === "SetChartType") {
      const chartType = args.visualizationType;
      if (
        typeof chartType !== "string" ||
        !Object.hasOwn(CHART_TYPE_METADATA, chartType)
      ) {
        throw new Error(
          `${toolName}: unsupported visualizationType ` +
            `${JSON.stringify(chartType)}. Use one of: ` +
            `${Object.keys(CHART_TYPE_METADATA).join(", ")}.`,
        );
      }
    }
    if (changesAgentAccess(type, args)) {
      throw new Error(
        `${DRAFT_BATCH_TOOL_NAME}: an agent cannot mark a column as not ` +
          "sensitive or point an existing field at another column. Call " +
          "request_column_review to ask a person.",
      );
    }
    // A table origin's definition passes connector-specific keys through, so
    // it is scanned on every command that carries one.
    if (
      (type in CREDENTIAL_COMMAND_ARG_FIELDS &&
        containsCredentialMaterial(args)) ||
      containsCredentialMaterial(args.origin)
    ) {
      throw new Error(
        `${toolName}: credential material is not accepted through ` +
          "MCP. Configure the source credential in DashFrame's trusted UI or " +
          "provider OAuth flow, then retry without credential fields.",
      );
    }
  }
}

/**
 * Lower command names to the registry envelopes `draftBatch` expects.
 * `assertKnownCommandPaths` runs afterwards as defence in depth: the
 * name-level allow-list above is the primary gate, but if `COMMAND_PATHS` ever
 * drifts from the registry, the server's own vocabulary check still fires.
 */
function lowerCommands(
  commands: readonly DraftBatchCommandInput[],
  toolName: string,
): Command[] {
  const lowered = commands.map(({ type, args }) =>
    cmd(type as CommandName, args as CommandPayloads[CommandName]),
  );
  assertKnownCommandPaths(lowered, toolName);
  return lowered;
}

/**
 * The reader is deliberately a forwarder: each read snapshots the current
 * handle, whether caller-supplied in stateless mode or retained by a stateful
 * session, rather than binding a handle when tools are listed.
 */
function createDelegatingReader(
  app: ApplicationOperations,
  draftId: string | undefined,
): GraphReader {
  return new Proxy({} as GraphReader, {
    get(_target, property: keyof GraphReader) {
      return async (...args: unknown[]) => {
        const reader = createAssistantReadHost({
          app,
          ...(draftId === undefined ? {} : { draftId }),
        });
        const method = reader[property] as (...values: unknown[]) => unknown;
        return method.apply(reader, args);
      };
    },
  });
}

async function assertDraftOpen(
  app: ApplicationOperations,
  context: McpRequestContext,
  draftId: string | undefined,
): Promise<void> {
  if (draftId !== undefined && !(await isDraftOpen(app, context, draftId)))
    throw new Error(
      `${DRAFT_UNAVAILABLE}: a person published or discarded it, or the id is wrong. Leave draftId out to work with what is published.`,
    );
}

async function isDraftOpen(
  app: ApplicationOperations,
  context: McpRequestContext,
  draftId: string,
): Promise<boolean> {
  const listed = await app.execute(
    "listDrafts",
    {},
    { principal: context.principal },
  );
  const drafts = listed as Array<{ draftId: string }>;
  return drafts.some((draft) => draft.draftId === draftId);
}

/** Cap on the id line; a whole-graph `find_nodes` can return a lot. */
const MAX_SURFACED_REFS = 50;

/**
 * Collect every `{ ref: { kind, id }, name }` the read layer produced, in
 * encounter order, deduped.
 */
function collectRefs(
  value: unknown,
  out: Map<string, { kind: string; id: string; name?: string }>,
): void {
  if (Array.isArray(value)) {
    for (const item of value) collectRefs(item, out);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  const record = value as Record<string, unknown>;
  const ref = record.ref as { kind?: unknown; id?: unknown } | undefined;
  if (typeof ref?.kind === "string" && typeof ref.id === "string") {
    const key = `${ref.kind}:${ref.id}`;
    if (!out.has(key)) {
      out.set(key, {
        kind: ref.kind,
        id: ref.id,
        ...(typeof record.name === "string" ? { name: record.name } : {}),
      });
    }
  }
  for (const nested of Object.values(record)) collectRefs(nested, out);
}

/**
 * The read tools narrate results by name, and put the ids only in `details`.
 * Keep the ids in text as a compatibility fallback for clients that do not
 * surface structured output even though every MCP tool now declares a schema.
 */
function refLine(details: unknown): string | null {
  const refs = new Map<string, { kind: string; id: string; name?: string }>();
  collectRefs(details, refs);
  if (refs.size === 0) return null;
  const shown = [...refs.values()].slice(0, MAX_SURFACED_REFS);
  const rendered = shown
    .map((ref) =>
      ref.name === undefined
        ? `${ref.kind} ${ref.id}`
        : `${ref.name} — ${ref.kind} ${ref.id}`,
    )
    .join("; ");
  const omitted = refs.size - shown.length;
  return omitted > 0
    ? `Ids: ${rendered}; and ${omitted} more.`
    : `Ids: ${rendered}`;
}

function toMcpTool(
  tool: AssistantTool,
  isReadTool: boolean,
  mode: McpMode,
  app: ApplicationOperations,
  context: McpRequestContext,
  resolveDraft: (named: string | undefined) => Promise<string | undefined>,
): McpTool {
  const inputSchema = isReadTool
    ? {
        ...tool.parameters,
        properties: {
          ...(tool.parameters as { properties: Record<string, TSchema> })
            .properties,
          draftId: Type.Optional(
            Type.String({
              description:
                "Draft id from draft_batch. Pass it to read through that " +
                "draft's overlay; " +
                (mode === "stateless"
                  ? "omit to read canonical state."
                  : "omit to read through this session's draft, if any."),
            }),
          ),
        },
      }
    : tool.parameters;
  return {
    name: tool.name,
    description: tool.description,
    inputSchema,
    outputSchema: outputSchemaForAssistantTool(tool.name, isReadTool),
    annotations: isReadTool
      ? READ_ONLY_ANNOTATIONS
      : {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
    async execute(args) {
      const isReadArgs =
        isReadTool &&
        typeof args === "object" &&
        args !== null &&
        !Array.isArray(args);
      if (
        isReadArgs &&
        Object.hasOwn(args, "draftId") &&
        typeof (args as Record<string, unknown>).draftId !== "string"
      ) {
        throw new Error(
          "Tool argument validation failed: /draftId must be string",
        );
      }
      const named = isReadArgs
        ? (args as { draftId?: string }).draftId
        : undefined;
      const toolArgs = isReadArgs
        ? (() => {
            const rest = { ...(args as Record<string, unknown>) };
            delete rest.draftId;
            return rest;
          })()
        : args;
      const checked = validateToolArgs(tool.parameters, toolArgs);
      if (!checked.ok) throw new Error(checked.error.message);
      const requestDraftId = isReadTool ? await resolveDraft(named) : undefined;
      const executionTool = isReadTool
        ? (Object.values(
            createReadTools(
              createDelegatingReader(
                app.forPrincipal(checkedPrincipal(context.principal)),
                requestDraftId,
              ),
            ),
          ).find((candidate) => candidate.name === tool.name) as AssistantTool)
        : tool;
      const result = await executionTool.execute(
        crypto.randomUUID(),
        checked.value as never,
      );
      // A person can close the exact captured handle during the read. Refuse
      // that result instead of falling through to canonical or a replacement.
      if (isReadTool) await assertDraftOpen(app, context, requestDraftId);
      const ids = isReadTool ? refLine(result.details) : null;
      return {
        content:
          ids === null
            ? result.content
            : [...result.content, { type: "text" as const, text: ids }],
        ...(typeof result.details === "object" && result.details !== null
          ? { structuredContent: result.details as Record<string, unknown> }
          : {}),
      };
    },
  };
}

/**
 * The charts these commands touched, the notes the draft leaves behind, and
 * what the agent must fix in them.
 */
async function draftReport(
  app: ApplicationOperations,
  context: McpRequestContext,
  draftId: string,
  batch: readonly DraftBatchCommandInput[],
) {
  const charts = await checkDraftedCharts(
    app,
    { principal: context.principal, draftId },
    draftedChartIds(batch),
  );
  const dense = charts.flatMap(({ code, message }) =>
    code && message ? [`${code}: ${message}`] : [],
  );
  const outdatedNotes = await draftOutdatedNotes(app, {
    principal: context.principal,
    draftId,
  });
  return {
    charts,
    outdatedNotes,
    notes: [
      ...dense,
      ...(dense.length
        ? [
            "The draft is saved. Fix these charts with SetChartEncoding or SetChartType on the same draft; do not create them again.",
          ]
        : []),
      ...outdatedNoteLines(outdatedNotes),
    ],
  };
}

function untitledDraftNote(): string {
  return `This draft has no stated intent. Add one with ${REVISE_DRAFT_TOOL_NAME} before you hand it over.`;
}

function checkedPrincipal(principal: unknown) {
  if (!isPrincipal(principal)) throw new Error("Unauthorized");
  return principal;
}

export function createMcpTools(
  app: ApplicationOperations,
  context: McpRequestContext,
  mode: McpMode,
): McpTool[] {
  let statefulAppendTail: Promise<void> = Promise.resolve();
  async function serializeStatefulAppend<T>(run: () => Promise<T>): Promise<T> {
    const current = statefulAppendTail.catch(() => {}).then(run);
    statefulAppendTail = current.then(
      () => undefined,
      () => undefined,
    );
    return current;
  }
  /** Stateless calls carry their draft themselves; only a session remembers. */
  function sessionDraftId(): string | undefined {
    return mode === "stateful" ? context.draftId : undefined;
  }
  async function recoverClosedStatefulDraft<T extends { draftId: string }>(
    error: unknown,
    rememberedDraftId: string | undefined,
    append: (draftId: string | undefined) => Promise<T>,
  ): Promise<T> {
    if (
      mode !== "stateful" ||
      rememberedDraftId === undefined ||
      !(error instanceof Error) ||
      !error.message.includes(DRAFT_UNAVAILABLE)
    ) {
      throw error;
    }
    context.draftId = undefined;
    const result = await append(undefined);
    context.draftId = result.draftId;
    return result;
  }
  async function reviseDraft(revision: DraftRevision) {
    const { replaceSteps, commands, ...rest } = revision;
    const added = [...replaceSteps, ...commands];
    assertDraftSafeBatch(added, REVISE_DRAFT_TOOL_NAME);
    const lowered = lowerCommands(added, REVISE_DRAFT_TOOL_NAME);
    const result = (await app.execute(
      "amendDraft",
      {
        ...rest,
        replacements: replaceSteps.map(({ step }, index) => ({
          commandIndex: step,
          command: lowered[index],
        })),
        commands: lowered.slice(replaceSteps.length),
      },
      { principal: context.principal },
    )) as { draftId: string; commandCount: number; logSignature: string };
    const { charts, notes } = await draftReport(
      app,
      context,
      result.draftId,
      added,
    );
    return { ...result, charts, notes };
  }
  /** A named draft as given; otherwise the session's own while it is open. */
  async function resolveDraft(
    named: string | undefined,
  ): Promise<string | undefined> {
    if (named !== undefined) {
      await assertDraftOpen(app, context, named);
      return named;
    }
    const remembered = sessionDraftId();
    if (remembered === undefined) return undefined;
    if (await isDraftOpen(app, context, remembered)) return remembered;
    // A person published or discarded it, so the session goes on from what is
    // published.
    if (context.draftId === remembered) context.draftId = undefined;
    return undefined;
  }
  const stageProposal: SharedToolPort["stageDraft"] = async (request) => {
    const append = async () => {
      const draftId = request.draftId ?? sessionDraftId();
      const batch = {
        commands: request.commands,
        operationId: crypto.randomUUID(),
        ...(request.intent === undefined ? {} : { intent: request.intent }),
        ...(context.agent ? { agent: context.agent } : {}),
        ...(draftId === undefined ? {} : { draftId }),
      };
      const result = (await confirmed(() =>
        app.execute("draftBatch", batch, { principal: context.principal }),
      )) as { draftId: string };
      if (mode === "stateful") context.draftId = result.draftId;
      return { ...result, isNew: draftId === undefined };
    };
    const { draftId, isNew } = await (
      mode === "stateful" ? serializeStatefulAppend(append) : append()
    ).catch((error: unknown) => {
      throw unconfirmedProposal(error);
    });
    const { notes } = await draftReport(
      app,
      context,
      draftId,
      request.commands.map(({ path, args }) => ({
        type: commandNameOf(path),
        args: args as Record<string, unknown>,
      })),
    );
    return {
      draftId,
      ...reviewLink(context, draftId),
      warnings:
        isNew && request.intent === undefined
          ? [...notes, untitledDraftNote()]
          : notes,
    };
  };
  const readTools = Object.values(
    createReadTools(createDelegatingReader(app, undefined)),
  ) as AssistantTool[];

  const draftCommandSchema = Type.Object({
    type: Type.String({
      enum: draftSafeCommandNames(),
      description:
        `Draft-safe DashFrame command name from the ${DRAFT_BATCH_TOOL_NAME} ` +
        "guide. Not a registry path.",
    }),
    args: Type.Record(Type.String(), Type.Any(), {
      description:
        "Arguments for that command. Credential-bearing commands and " +
        "credential fields are not available through this plugin.",
    }),
  });

  const writeTool = defineToolHandler({
    name: DRAFT_BATCH_TOOL_NAME,
    description: draftBatchDescription(mode),
    label: "Draft batch",
    executionMode: "sequential",
    parameters: Type.Object({
      operationId: Type.Optional(
        Type.String({
          format: "uuid",
          description:
            "Retry ID from an unconfirmed result. Reuse it with the unchanged " +
            "batch and draftId; omit for a new operation.",
        }),
      ),
      intent: Type.Optional(draftIntentSchema),
      draftId: Type.Optional(
        Type.String({
          description:
            "Draft id returned by an earlier draft_batch call. " +
            (mode === "stateless"
              ? "Omit to open a new draft."
              : "Omit to continue this session's draft, or open one."),
        }),
      ),
      commands: Type.Array(draftCommandSchema, {
        minItems: 1,
        description: "One or more draft-safe artifact commands.",
      }),
    }),
    async execute(_toolCallId, params) {
      const batch = params.commands as DraftBatchCommandInput[];
      assertDraftSafeBatch(batch, DRAFT_BATCH_TOOL_NAME);
      const commands = lowerCommands(batch, DRAFT_BATCH_TOOL_NAME);
      let operationId = params.operationId ?? crypto.randomUUID();

      const append = async (
        draftId: string | undefined,
      ): Promise<{ draftId: string }> => {
        const response = await app.execute(
          "draftBatch",
          {
            commands,
            operationId,
            ...(params.intent === undefined ? {} : { intent: params.intent }),
            ...(draftId === undefined ? {} : { draftId }),
            ...(context.agent ? { agent: context.agent } : {}),
          },
          { principal: context.principal },
        );
        return response as { draftId: string };
      };

      let continued = false;
      const performAppend = async () => {
        const draftId = params.draftId ?? sessionDraftId();
        try {
          const result = await append(draftId);
          continued = draftId !== undefined;
          if (mode === "stateful") context.draftId = result.draftId;
          return result;
        } catch (error) {
          // A remembered stateful handle is server-owned session state. Once a
          // person closes it, the next write starts a new owned draft. Stateless
          // caller-supplied handles never receive this fallback.
          if (params.draftId !== undefined) throw error;
          return recoverClosedStatefulDraft(error, draftId, (newDraftId) => {
            // The rejected append was durably cancelled. A new target is a
            // different request and must not reuse that operation identity.
            operationId = crypto.randomUUID();
            return append(newDraftId);
          });
        }
      };
      const result =
        mode === "stateful"
          ? await serializeStatefulAppend(performAppend)
          : await performAppend();
      const { charts, notes, outdatedNotes } = await draftReport(
        app,
        context,
        result.draftId,
        batch,
      );
      const untitled = !continued && params.intent === undefined;
      return {
        content: [
          {
            type: "text" as const,
            text: [
              `Appended ${commands.length} command(s) to draft ${result.draftId}.`,
              ...notes,
              ...(untitled ? [untitledDraftNote()] : []),
            ].join("\n"),
          },
        ],
        details: {
          draftId: result.draftId,
          commandCount: commands.length,
          ...reviewLink(context, result.draftId),
          ...(charts.length ? { charts } : {}),
          ...(outdatedNotes.length ? { outdatedNotes } : {}),
        },
      };
    },
  });

  /**
   * Answers a repeated drafting call with what the first one saved. A batch
   * with an operationId says itself what it repeats, and a revision names the
   * draft version it changes.
   */
  function once(tool: McpTool): McpTool {
    const { recentProposals } = context;
    if (
      !recentProposals ||
      tool.annotations?.readOnlyHint !== false ||
      tool.annotations.idempotentHint ||
      tool.name === REVISE_DRAFT_TOOL_NAME
    )
      return tool;
    return {
      ...tool,
      async execute(args) {
        const named = typeof args === "object" && args ? args : {};
        if ("operationId" in named) return tool.execute(args);
        const result = await recentProposals.run(
          { principal: context.principal, tool: tool.name, args },
          async (draftId) => {
            // A session that has moved on to another draft means that one now.
            const current = "draftId" in named ? draftId : context.draftId;
            if (current !== undefined && current !== draftId) return null;
            if (!(await isDraftOpen(app, context, draftId))) return null;
            return draftSteps(app, context.principal, draftId);
          },
          () => tool.execute(args),
        );
        // The session that comes back continues the draft the lost one opened.
        const draftId = result.structuredContent?.draftId;
        if (mode === "stateful" && typeof draftId === "string")
          context.draftId = draftId;
        return result;
      },
    };
  }

  const dataTools = createDataTools(app, context);
  const queryDataFrame = dataTools.find(
    ({ name }) => name === "query_data_frame",
  )!;
  return [
    ...createSharedMcpTools({
      app,
      context,
      resolveDraft,
      stageDraft: stageProposal,
    }),
    ...readTools.map((tool) =>
      toMcpTool(tool, true, mode, app, context, resolveDraft),
    ),
    ...dataTools,
    ...createViewTools(app, context, queryDataFrame.execute),
    createWaitTool(app, context),
    ...createDraftReviewTools({
      app,
      context,
      names: {
        list: LIST_DRAFTS_TOOL_NAME,
        read: READ_DRAFT_TOOL_NAME,
        revise: REVISE_DRAFT_TOOL_NAME,
        batch: DRAFT_BATCH_TOOL_NAME,
      },
      commandSchema: draftCommandSchema,
      chartsSchema: draftedChartsSchema,
      revise: (revision) =>
        mode === "stateful"
          ? serializeStatefulAppend(async () => {
              const result = await reviseDraft(revision);
              // Later batches in this session continue the revised draft.
              context.draftId = result.draftId;
              return result;
            })
          : reviseDraft(revision),
    }),
    toMcpTool(
      writeTool as AssistantTool,
      false,
      mode,
      app,
      context,
      resolveDraft,
    ),
  ].map(once);
}
