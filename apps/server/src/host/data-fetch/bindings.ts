/** Server-only Source Binding resolution for live data fetches. */
import { GoogleAuthorizationError } from "@dashframe/connector-ga4";
import { isRestFailure } from "@dashframe/connector-rest/src/failures";
import {
  CONNECTOR_SIGN_IN_EXPIRED,
  MAX_LOCAL_ARROW_BYTES,
  type Field,
  type UUID,
} from "@dashframe/types";
import { Table, tableFromIPC, tableToIPC } from "apache-arrow";

import type { HostContext } from "../context";
import {
  bigQueryConnectorFor,
  ga4ConnectorFor,
  notionConnectorFor,
  postgresConnectorFor,
  restConnectorFor,
} from "../connectors";

import { DEFAULT_TRANSFER_LIMITS } from "./transfer";
import { STREAM_BATCH_BYTES, STREAM_BATCH_ROWS } from "./streaming";

/** A revoked or expired Google grant is the user's to fix, so it gets a name. */
function remoteFailureCode(error: unknown): string {
  return error instanceof GoogleAuthorizationError
    ? CONNECTOR_SIGN_IN_EXPIRED
    : "FETCH_EXECUTION_FAILED";
}

const SOURCE_BINDING_VERSION = "v1";
const GA4_ACQUISITION_BINDING_VERSION = "v2";
/** GA4 supports offset windows; other adapters own their provider pagination. */
const GA4_PAGE_SIZE = 10_000;
const HOSTED_REMOTE_MAX_BYTES = Math.floor(MAX_LOCAL_ARROW_BYTES / 4);

import type {
  DataSourceRow as SourceRow,
  DataTableRow as TableRow,
  DataFrameRow as FrameRow,
} from "@dashframe/convex-backend/model";

export type SourceBinding = Readonly<{
  connectorKind: string;
  sourceBindingVersion: string;
  dataSourceId: UUID;
  table: Pick<
    TableRow,
    "id" | "table" | "fields" | "dataSourceId" | "dataFrameId"
  >;
}>;

export type LiveSourceResult = {
  arrowBuffer: string;
  fieldIds: string[];
  fields: Field[];
  rowCount: number;
  provenance: Pick<SourceBinding, "connectorKind" | "sourceBindingVersion">;
};

type BindingAdapter = (
  ctx: HostContext,
  binding: SourceBinding,
) => Promise<LiveSourceResult>;

/** Exact kind+version registry; adding a connector never widens RPC input. */
const sourceBindingRegistry = new Map<string, BindingAdapter>();

function bindingKey(kind: string, version: string): string {
  return `${kind}:${version}`;
}

/** Resolves only persisted IDs; caller-provided provider identity never enters. */
export async function resolveSourceBinding(
  ctx: HostContext,
  tableId: UUID,
): Promise<SourceBinding> {
  const table = (await ctx.metadata.getDataTable(tableId)) as
    | TableRow
    | undefined;
  if (!table || !table.table) throw new Error("TARGET_NOT_READY");
  const source = (await ctx.metadata.getDataSource(table.dataSourceId)) as
    | SourceRow
    | undefined;
  if (!source) throw new Error("TARGET_NOT_READY");
  const config = source.config;
  if (config !== null && (typeof config !== "object" || Array.isArray(config)))
    throw new Error("TARGET_NOT_READY");
  const configuredVersion = (
    config as { sourceBindingVersion?: unknown } | null
  )?.sourceBindingVersion;
  const version = configuredVersion ?? SOURCE_BINDING_VERSION;
  if (typeof version !== "string") throw new Error("TARGET_NOT_READY");
  if (!sourceBindingRegistry.has(bindingKey(source.kind, version)))
    throw new Error("TARGET_NOT_READY");
  return {
    connectorKind: source.kind,
    sourceBindingVersion: version,
    dataSourceId: source.id,
    table,
  };
}

type QueryConnector = {
  query: (
    resource: string,
    tableId: UUID,
    options?: {
      pagination?: { offset: number; limit: number };
      maxBytes?: number;
      maxRows?: number;
      /** Columns saved at import, for sources that declare none of their own. */
      fields?: readonly Field[];
      signal?: AbortSignal;
    },
  ) => Promise<{
    arrowBuffer: string;
    fieldIds: string[];
    fields: Field[];
    rowCount: number;
  }>;
};

function assertHostedRemoteResult(
  result: Awaited<ReturnType<QueryConnector["query"]>>,
) {
  if (result.rowCount > GA4_PAGE_SIZE)
    throw new Error("SOURCE_RESULT_TOO_LARGE");
  if (Buffer.byteLength(result.arrowBuffer, "base64") > HOSTED_REMOTE_MAX_BYTES)
    throw new Error("SOURCE_RESULT_TOO_LARGE");
}

/**
 * Runs a persisted remote binding to exhaustion. The connector factory is
 * server-owned, so provider identity and credentials never cross this seam.
 */
async function fetchPagedRemoteBinding(
  ctx: HostContext,
  binding: SourceBinding,
  kind: "googleAnalytics" | "notion" | "postgres",
  connectorFor: (ctx: HostContext, sourceId: UUID) => Promise<QueryConnector>,
  expectedVersion = SOURCE_BINDING_VERSION,
): Promise<LiveSourceResult> {
  if (
    binding.connectorKind !== kind ||
    binding.sourceBindingVersion !== expectedVersion
  )
    throw new Error("TARGET_NOT_READY");
  try {
    const connector = await connectorFor(ctx, binding.dataSourceId);
    if (ctx.workspaceOwnerId !== undefined) {
      // One sentinel row distinguishes a complete 10,000-row result from a
      // truncated prefix without retaining an unbounded sequence of pages.
      const result = await connector.query(
        binding.table.table,
        binding.table.id,
        {
          pagination: { offset: 0, limit: GA4_PAGE_SIZE + 1 },
          signal: ctx.requestSignal,
        },
      );
      pageSignature(result);
      assertHostedRemoteResult(result);
      return {
        ...result,
        provenance: {
          connectorKind: binding.connectorKind,
          sourceBindingVersion: binding.sourceBindingVersion,
        },
      };
    }
    const pages: Array<Awaited<ReturnType<QueryConnector["query"]>>> = [];
    let offset = 0;
    let expectedStructure: string | undefined;
    let expectedPopulatedArrowSchema: string | undefined;
    for (;;) {
      const page = await connector.query(
        binding.table.table,
        binding.table.id,
        {
          pagination: { offset, limit: GA4_PAGE_SIZE },
          signal: ctx.requestSignal,
        },
      );
      pageSignature(page);
      [expectedStructure, expectedPopulatedArrowSchema] =
        assertCompatiblePageStructure(
          page,
          expectedStructure,
          expectedPopulatedArrowSchema,
        );
      pages.push(page);
      // A short page, including an empty page after an exact multiple, is the
      // provider's completion signal. Never publish an accumulated prefix.
      if (page.rowCount < GA4_PAGE_SIZE) break;
      offset += GA4_PAGE_SIZE;
    }
    return {
      ...combinePages(pages),
      provenance: {
        connectorKind: binding.connectorKind,
        sourceBindingVersion: binding.sourceBindingVersion,
      },
    };
  } catch (error) {
    // The thrown message is a sanitised code so provider text and credential
    // details never reach a client payload (`toFetchFailure` builds every
    // client-facing message from the code alone); the original error is kept
    // as `cause` for server-side diagnosis only.
    throw new Error(
      error instanceof Error &&
        (error.message === "TARGET_NOT_READY" ||
          error.message === "SOURCE_SCHEMA_CHANGED")
        ? error.message
        : remoteFailureCode(error),
      { cause: error },
    );
  }
}

/**
 * Notion exhausts its source inside one connector query. Hosted PostgreSQL
 * and BigQuery read one bounded window and reject results above its row ceiling instead
 * of paginating. Keep provider-specific continuation ownership below this seam.
 */
async function fetchExhaustiveRemoteBinding(
  ctx: HostContext,
  binding: SourceBinding,
  kind: "bigquery" | "notion" | "postgres" | "rest",
  connectorFor: (ctx: HostContext, sourceId: UUID) => Promise<QueryConnector>,
): Promise<LiveSourceResult> {
  if (
    binding.connectorKind !== kind ||
    binding.sourceBindingVersion !== SOURCE_BINDING_VERSION
  )
    throw new Error("TARGET_NOT_READY");
  try {
    const connector = await connectorFor(ctx, binding.dataSourceId);
    const common = {
      signal: ctx.requestSignal,
      ...(kind === "rest" ? { fields: binding.table.fields as Field[] } : {}),
    };
    const hostedRemoteOptions =
      ctx.workspaceOwnerId !== undefined
        ? {
            // One sentinel row distinguishes an exact 10,000-row result from
            // a truncated prefix while the connector transaction is open.
            pagination: { offset: 0, limit: GA4_PAGE_SIZE + 1 },
            maxRows: GA4_PAGE_SIZE,
            // JSON text is only a prebuffer proxy for Arrow/in-memory size.
            // Keep a conservative quarter-budget before the shared host reads rows.
            maxBytes: HOSTED_REMOTE_MAX_BYTES,
            ...common,
          }
        : undefined;
    const result = await connector.query(
      binding.table.table,
      binding.table.id,
      hostedRemoteOptions ?? common,
    );
    pageSignature(result);
    if (hostedRemoteOptions) assertHostedRemoteResult(result);
    return {
      ...result,
      provenance: {
        connectorKind: binding.connectorKind,
        sourceBindingVersion: binding.sourceBindingVersion,
      },
    };
  } catch (error) {
    throw new Error(
      error instanceof Error &&
        (error.message === "TARGET_NOT_READY" ||
          error.message === "SOURCE_SCHEMA_CHANGED" ||
          isRestFailure(error.message))
        ? error.message
        : "FETCH_EXECUTION_FAILED",
      { cause: error },
    );
  }
}

/** Credential refinement stays inside ga4ConnectorFor. */
export async function fetchGa4Binding(
  ctx: HostContext,
  binding: SourceBinding,
): Promise<LiveSourceResult> {
  return fetchPagedRemoteBinding(
    ctx,
    binding,
    "googleAnalytics",
    ga4ConnectorFor,
  );
}

/** New acquisition sources opt into the expanded report without migrating v1. */
export async function fetchGa4AcquisitionBinding(
  ctx: HostContext,
  binding: SourceBinding,
): Promise<LiveSourceResult> {
  return fetchPagedRemoteBinding(
    ctx,
    binding,
    "googleAnalytics",
    (innerCtx, sourceId) => ga4ConnectorFor(innerCtx, sourceId, "v2"),
    GA4_ACQUISITION_BINDING_VERSION,
  );
}

export async function fetchNotionBinding(
  ctx: HostContext,
  binding: SourceBinding,
): Promise<LiveSourceResult> {
  return fetchExhaustiveRemoteBinding(
    ctx,
    binding,
    "notion",
    notionConnectorFor,
  );
}

export async function fetchPostgresBinding(
  ctx: HostContext,
  binding: SourceBinding,
): Promise<LiveSourceResult> {
  return fetchExhaustiveRemoteBinding(
    ctx,
    binding,
    "postgres",
    postgresConnectorFor,
  );
}

export async function fetchBigQueryBinding(
  ctx: HostContext,
  binding: SourceBinding,
): Promise<LiveSourceResult> {
  return fetchExhaustiveRemoteBinding(
    ctx,
    binding,
    "bigquery",
    bigQueryConnectorFor,
  );
}

export async function fetchRestBinding(
  ctx: HostContext,
  binding: SourceBinding,
): Promise<LiveSourceResult> {
  return fetchExhaustiveRemoteBinding(ctx, binding, "rest", restConnectorFor);
}

type LocalFrame = {
  id: UUID;
  fieldIds: string[];
  fields: Field[];
  rowCount: number;
};

/**
 * Proves the table's current local/Convex generation is a stored frame owned by
 * this binding's source and table, without reading its bytes.
 */
export async function verifyLocalBinding(
  ctx: HostContext,
  binding: SourceBinding,
): Promise<LocalFrame> {
  return withLocalBindingErrors(() => verifiedLocalFrame(ctx, binding));
}

/** Reads only the table's prepared, server-owned current source generation. */
export async function fetchLocalBinding(
  ctx: HostContext,
  binding: SourceBinding,
): Promise<LiveSourceResult> {
  return withLocalBindingErrors(async () => {
    const { id, fieldIds, fields, rowCount } = await verifiedLocalFrame(
      ctx,
      binding,
    );
    const arrow = await ctx.dataFrameStorage!.load(id);
    if (!arrow) throw new Error("TARGET_NOT_READY");
    const encoded = Buffer.from(arrow).toString("base64");
    pageSignature({
      arrowBuffer: encoded,
      fieldIds,
      fields,
      rowCount,
    });
    return {
      arrowBuffer: encoded,
      fieldIds,
      fields,
      rowCount,
      provenance: {
        connectorKind: binding.connectorKind,
        sourceBindingVersion: binding.sourceBindingVersion,
      },
    };
  });
}

async function verifiedLocalFrame(
  ctx: HostContext,
  binding: SourceBinding,
): Promise<LocalFrame> {
  if (
    !(
      (binding.connectorKind === "convex" &&
        binding.sourceBindingVersion === "convex-v1") ||
      (binding.connectorKind === "local" &&
        binding.sourceBindingVersion === SOURCE_BINDING_VERSION)
    ) ||
    !binding.table.dataFrameId ||
    !ctx.dataFrameStorage
  )
    throw new Error("TARGET_NOT_READY");
  const frame = (await ctx.metadata.getDataFrame(binding.table.dataFrameId)) as
    | FrameRow
    | undefined;
  const storage = frame?.storage as { type?: unknown; key?: unknown } | null;
  if (
    !frame ||
    frame.id !== binding.table.dataFrameId ||
    frame.sourceId !== binding.dataSourceId ||
    frame.definitionId !== binding.table.id ||
    storage?.type !== "file" ||
    storage.key !== frame.id
  )
    throw new Error("TARGET_NOT_READY");
  const fieldIds = frame.fieldIds;
  const fields = binding.table.fields;
  const rowCount = frame.rowCount;
  // Same metadata rules `pageSignature` applies on a cold load, so a warm reuse
  // accepts exactly the generations a cold read of the same bytes would.
  assertFrameFields(fieldIds, fields);
  if (
    typeof rowCount !== "number" ||
    !Number.isSafeInteger(rowCount) ||
    rowCount < 0
  )
    throw new Error("FETCH_EXECUTION_FAILED");
  return { id: frame.id as UUID, fieldIds, fields, rowCount };
}

async function withLocalBindingErrors<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new Error(
      error instanceof Error && error.message === "TARGET_NOT_READY"
        ? error.message
        : "FETCH_EXECUTION_FAILED",
      { cause: error },
    );
  }
}

function isField(value: unknown): value is Field {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Field).id === "string" &&
    typeof (value as Field).name === "string" &&
    typeof (value as Field).tableId === "string"
  );
}

/** A frame's field ids must be unique and name the table's fields in order. */
function assertFrameFields(
  fieldIds: unknown,
  fields: unknown,
): asserts fields is Field[] {
  if (
    !Array.isArray(fieldIds) ||
    !fieldIds.every((id) => typeof id === "string") ||
    new Set(fieldIds).size !== fieldIds.length ||
    !Array.isArray(fields) ||
    fields.length !== fieldIds.length ||
    !fields.every(isField) ||
    fields.some((field, index) => field.id !== fieldIds[index])
  )
    throw new Error("FETCH_EXECUTION_FAILED");
}

function pageSignature(page: {
  arrowBuffer: string;
  fieldIds: string[];
  fields: Field[];
  rowCount: number;
}): string {
  const table = tableFromIPC(Buffer.from(page.arrowBuffer, "base64"));
  if (
    !Number.isSafeInteger(page.rowCount) ||
    page.rowCount < 0 ||
    table.numRows !== page.rowCount
  )
    throw new Error("FETCH_EXECUTION_FAILED");
  assertFrameFields(page.fieldIds, page.fields);
  if (
    table.schema.fields.length !== page.fields.length ||
    table.schema.fields.some(
      (field, index) =>
        field.name !==
        (page.fields[index]?.columnName ?? page.fields[index]?.name),
    )
  )
    throw new Error("FETCH_EXECUTION_FAILED");
  return JSON.stringify({
    fieldIds: page.fieldIds,
    fields: page.fields,
    schema: table.schema.fields.map((field) => ({
      name: field.name,
      nullable: field.nullable,
      type: field.type.toString(),
      metadata: Array.from(field.metadata ?? []).sort(([a], [b]) =>
        a.localeCompare(b),
      ),
    })),
  });
}

/** Provider pages may mint fresh Field ids; only stable result structure may drift-check. */
function pageStructureSignature(page: {
  arrowBuffer: string;
  fields: Field[];
}): string {
  return JSON.stringify({
    fields: page.fields.map((field) => ({
      name: field.columnName ?? field.name,
      type: field.type,
    })),
  });
}

function populatedArrowSchemaSignature(page: { arrowBuffer: string }): string {
  const table = tableFromIPC(Buffer.from(page.arrowBuffer, "base64"));
  return JSON.stringify(
    table.schema.fields.map((field) => ({
      name: field.name,
      nullable: field.nullable,
      type: field.type.toString(),
      metadata: Array.from(field.metadata ?? []).sort(([a], [b]) =>
        a.localeCompare(b),
      ),
    })),
  );
}

function assertCompatiblePageStructure(
  page: { arrowBuffer: string; fields: Field[]; rowCount: number },
  expectedStructure: string | undefined,
  expectedPopulatedArrowSchema: string | undefined,
): [string, string | undefined] {
  const structure = pageStructureSignature(page);
  if (expectedStructure !== undefined && structure !== expectedStructure)
    throw new Error("SOURCE_SCHEMA_CHANGED");
  if (page.rowCount === 0)
    return [expectedStructure ?? structure, expectedPopulatedArrowSchema];

  // Arrow infers Null vectors for a terminal empty page. That is not provider
  // schema drift; populated pages must still agree exactly.
  const arrowSchema = populatedArrowSchemaSignature(page);
  if (
    expectedPopulatedArrowSchema !== undefined &&
    arrowSchema !== expectedPopulatedArrowSchema
  )
    throw new Error("SOURCE_SCHEMA_CHANGED");
  return [
    expectedStructure ?? structure,
    expectedPopulatedArrowSchema ?? arrowSchema,
  ];
}

function combinePages(
  pages: Array<{
    arrowBuffer: string;
    fieldIds: string[];
    fields: Field[];
    rowCount: number;
  }>,
): Omit<LiveSourceResult, "provenance"> {
  const first = pages[0];
  if (!first) throw new Error("FETCH_EXECUTION_FAILED");
  // A provider's terminal empty page may carry Arrow's inferred Null schema.
  // It contributes no rows, so exclude it when populated pages establish the
  // result schema. Preserve an all-empty result's first page as its schema.
  const dataPages = pages.some((page) => page.rowCount > 0)
    ? pages.filter((page) => page.rowCount > 0)
    : [first];
  const tables = dataPages.map((page) =>
    tableFromIPC(Buffer.from(page.arrowBuffer, "base64")),
  );
  const arrow = tableToIPC(
    new Table(tables[0]!.schema, ...tables.flatMap((table) => table.batches)),
  );
  return {
    arrowBuffer: Buffer.from(arrow).toString("base64"),
    fieldIds: first.fieldIds,
    fields: first.fields,
    rowCount: pages.reduce((total, page) => total + page.rowCount, 0),
  };
}

sourceBindingRegistry.set(
  bindingKey("googleAnalytics", SOURCE_BINDING_VERSION),
  fetchGa4Binding,
);
sourceBindingRegistry.set(
  bindingKey("googleAnalytics", GA4_ACQUISITION_BINDING_VERSION),
  fetchGa4AcquisitionBinding,
);
sourceBindingRegistry.set(
  bindingKey("notion", SOURCE_BINDING_VERSION),
  fetchNotionBinding,
);
sourceBindingRegistry.set(
  bindingKey("postgres", SOURCE_BINDING_VERSION),
  fetchPostgresBinding,
);
sourceBindingRegistry.set(
  bindingKey("bigquery", SOURCE_BINDING_VERSION),
  fetchBigQueryBinding,
);
sourceBindingRegistry.set(
  bindingKey("rest", SOURCE_BINDING_VERSION),
  fetchRestBinding,
);
sourceBindingRegistry.set(
  bindingKey("local", SOURCE_BINDING_VERSION),
  fetchLocalBinding,
);

sourceBindingRegistry.set(bindingKey("convex", "convex-v1"), fetchLocalBinding);
/** Dispatches a resolved persisted binding; callers never select an adapter. */
export async function fetchSourceBinding(
  ctx: HostContext,
  binding: SourceBinding,
): Promise<LiveSourceResult> {
  const adapter = sourceBindingRegistry.get(
    bindingKey(binding.connectorKind, binding.sourceBindingVersion),
  );
  if (!adapter) throw new Error("TARGET_NOT_READY");
  return adapter(ctx, binding);
}

/**
 * Relays a connector's batches after checking each one against the table's
 * persisted columns and the run's batch limit.
 */
async function* relayBatches(
  binding: SourceBinding,
  batches: AsyncIterable<Omit<LiveSourceResult, "provenance">>,
  signal: AbortSignal | undefined,
  batchBytes: number,
): AsyncGenerator<Uint8Array> {
  let structure: string | undefined;
  let physical: string | undefined;
  const persisted = JSON.stringify({
    fields: (binding.table.fields as Field[]).map((field) => ({
      name: field.columnName ?? field.name,
      type: field.type,
    })),
  });
  try {
    for await (const batch of batches) {
      signal?.throwIfAborted();
      // Measure decoded size without allocating it, using this run's batch limit.
      if (Buffer.byteLength(batch.arrowBuffer, "base64") > batchBytes)
        throw new Error("FETCH_BATCH_BYTES_EXCEEDED");
      pageSignature(batch);
      [structure, physical] = assertCompatiblePageStructure(
        batch,
        structure,
        physical,
      );
      if (structure !== persisted) throw new Error("SOURCE_SCHEMA_CHANGED");
      yield new Uint8Array(Buffer.from(batch.arrowBuffer, "base64"));
    }
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    const code = error instanceof Error ? error.message : "";
    throw new Error(
      [
        "SOURCE_SCHEMA_CHANGED",
        "SOURCE_VALUE_UNSUPPORTED",
        "SOURCE_RESULT_TOO_LARGE",
        "FETCH_BATCH_BYTES_EXCEEDED",
      ].includes(code)
        ? code
        : "FETCH_EXECUTION_FAILED",
      { cause: error },
    );
  }
}

/** PostgreSQL's live path pulls one cursor batch; preview query() stays bounded. */
export async function* streamPostgresBinding(
  ctx: HostContext,
  binding: SourceBinding,
  signal?: AbortSignal,
  batchBytes = DEFAULT_TRANSFER_LIMITS.batchBytes,
): AsyncGenerator<Uint8Array> {
  if (
    binding.connectorKind !== "postgres" ||
    binding.sourceBindingVersion !== SOURCE_BINDING_VERSION
  )
    throw new Error("TARGET_NOT_READY");
  const connector = await postgresConnectorFor(ctx, binding.dataSourceId);
  yield* relayBatches(
    binding,
    connector.queryBatches(binding.table.table, binding.table.id, {
      signal,
      batchRows: 2048,
    }),
    signal,
    batchBytes,
  );
}

/** BigQuery's live path lists one page of rows at a time. */
export async function* streamBigQueryBinding(
  ctx: HostContext,
  binding: SourceBinding,
  signal?: AbortSignal,
  batchBytes = DEFAULT_TRANSFER_LIMITS.batchBytes,
): AsyncGenerator<Uint8Array> {
  if (
    binding.connectorKind !== "bigquery" ||
    binding.sourceBindingVersion !== SOURCE_BINDING_VERSION
  )
    throw new Error("TARGET_NOT_READY");
  const connector = await bigQueryConnectorFor(ctx, binding.dataSourceId);
  yield* relayBatches(
    binding,
    connector.queryBatches(binding.table.table, binding.table.id, {
      signal,
      maxBatchBytes: batchBytes,
    }),
    signal,
    batchBytes,
  );
}

/** Pull one bounded GA4 page only after the consumer accepts the previous one. */
export async function* streamGa4Binding(
  ctx: HostContext,
  binding: SourceBinding,
): AsyncIterable<Uint8Array> {
  if (
    binding.connectorKind !== "googleAnalytics" ||
    ![SOURCE_BINDING_VERSION, GA4_ACQUISITION_BINDING_VERSION].includes(
      binding.sourceBindingVersion,
    )
  )
    throw new Error("TARGET_NOT_READY");
  try {
    ctx.requestSignal?.throwIfAborted();
    const connector = await ga4ConnectorFor(
      ctx,
      binding.dataSourceId,
      binding.sourceBindingVersion === "v2" ? "v2" : "v1",
    );
    const persisted = JSON.stringify({
      fields: (binding.table.fields as Field[]).map((field) => ({
        name: field.columnName ?? field.name,
        type: field.type,
      })),
    });
    let structure: string | undefined;
    let arrowSchema: string | undefined;
    for (let offset = 0; ; offset += STREAM_BATCH_ROWS) {
      ctx.requestSignal?.throwIfAborted();
      const page = await connector.query(
        binding.table.table,
        binding.table.id,
        {
          pagination: { offset, limit: STREAM_BATCH_ROWS },
          signal: ctx.requestSignal,
          maxResponseBytes: STREAM_BATCH_BYTES,
        },
      );
      ctx.requestSignal?.throwIfAborted();
      if (
        Buffer.byteLength(page.arrowBuffer, "base64") > STREAM_BATCH_BYTES ||
        page.rowCount > STREAM_BATCH_ROWS
      )
        throw new Error("SOURCE_RESULT_TOO_LARGE");
      pageSignature(page);
      [structure, arrowSchema] = assertCompatiblePageStructure(
        page,
        structure,
        arrowSchema,
      );
      if (structure !== persisted) throw new Error("SOURCE_SCHEMA_CHANGED");
      if (page.rowCount > 0 || offset === 0)
        yield new Uint8Array(Buffer.from(page.arrowBuffer, "base64"));
      if (page.rowCount < STREAM_BATCH_ROWS) break;
    }
  } catch (error) {
    ctx.requestSignal?.throwIfAborted();
    throw new Error(
      error instanceof Error &&
        [
          "TARGET_NOT_READY",
          "SOURCE_SCHEMA_CHANGED",
          "SOURCE_RESULT_TOO_LARGE",
        ].includes(error.message)
        ? error.message
        : remoteFailureCode(error),
      { cause: error },
    );
  }
}
