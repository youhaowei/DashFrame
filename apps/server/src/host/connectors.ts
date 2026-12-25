import {
  makeBigQueryConnector,
  type BigQueryConnectorConfig,
} from "@dashframe/connector-bigquery";
import {
  GoogleAuthorizationError,
  makeGa4Connector,
  type Ga4ReportVersion,
  type GoogleOAuthTokenBundle,
} from "@dashframe/connector-ga4";
import { makeNotionConnector } from "@dashframe/connector-notion";
import { makePostgresConnector } from "@dashframe/connector-postgres";
import { makeRestConnector } from "@dashframe/connector-rest";
import { requestPublic } from "@dashframe/connector-rest/src/public-request";
import type { SecretResolver as BoundSecretResolver } from "@dashframe/engine";
import { inspectArrowIpc } from "@dashframe/engine-server/arrow-data-path";
import { CREDENTIAL_CLASS } from "@dashframe/server-core";
import type {
  DataSourceRow,
  DataTableRow,
} from "@dashframe/convex-backend/model";
import type { Field, Metric, UUID } from "@dashframe/types";
import {
  CONNECTOR_SIGN_IN_EXPIRED,
  getFieldSensitivity,
} from "@dashframe/types";
import {
  isSecretRef,
  type SecretRef,
  type SecretVault,
} from "@wystack/secret-vault";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { requireUser, type HostContext } from "./context";
import { hostOperation } from "./operation";
import { stableInput } from "./local-ingest";
import { ImportPublicationRejectedError } from "./metadata";
import { hostedReadLimits } from "./data-fetch/hosted-limits";
import { publishWithConfirmation } from "./data-fetch/publisher";
import { parseStoredDataTableState } from "@dashframe/convex-backend/codecs";

type DataSourceConfig = {
  apiKey?: string;
  connectionString?: string;
  defaultSchema?: string;
  sourceBindingVersion?: string;
};
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
const reviewedFieldsInputSchema = z.array(
  z
    .object({
      id: z.string().min(1),
      name: z.string().min(1),
      tableId: z.string().uuid().optional(),
      columnName: z.string().min(1).optional(),
      type: z.enum(["string", "number", "boolean", "date", "unknown"]),
      isIdentifier: z.boolean().optional(),
      isReference: z.boolean().optional(),
      sensitivity: z.enum(["unclassified", "sensitive", "cleared"]).optional(),
      sensitivityReason: z.string().optional(),
      sensitivitySource: z.enum(["user", "classifier"]).optional(),
    })
    .strict(),
);

function parseReviewedFieldsInput(value: unknown): unknown {
  return value === undefined
    ? undefined
    : reviewedFieldsInputSchema.parse(value);
}

function mintBoundResolver(
  vault: SecretVault | undefined,
  ref: string | undefined,
  label: string,
): BoundSecretResolver {
  if (vault == null) {
    throw new Error(
      `[connector-factory] no vault injected — cannot resolve credential for ${label}`,
    );
  }
  if (!ref || !isSecretRef(ref)) {
    throw new Error(
      `[connector-factory] ${label} has no valid SecretRef in config — ` +
        `set the API key`,
    );
  }
  const secretRef = ref as SecretRef;
  // Pre-bind vault.withSecret to this one ref. The connector calls
  // `this.auth(use => ...)` and never sees the vault or ref itself.
  return <T>(use: (plaintext: string) => Promise<T>) =>
    vault.withSecret(secretRef, use);
}

export async function notionConnectorFor(
  ctx: HostContext,
  dataSourceId: UUID,
): Promise<
  ReturnType<typeof makeNotionConnector> & { sourceRevision: number }
> {
  const vault = ctx.vault;
  const row = (await ctx.metadata.getDataSource(dataSourceId)) as
    | DataSourceRow
    | undefined;
  if (!row) throw new Error(`DataSource ${dataSourceId} not found`);
  if (row.kind !== "notion") {
    throw new Error(`DataSource ${dataSourceId} is not a notion source`);
  }
  const config = (row.config ?? {}) as DataSourceConfig;
  const auth = mintBoundResolver(
    vault,
    config.apiKey,
    `DataSource(${dataSourceId})`,
  );
  return Object.assign(makeNotionConnector(auth), {
    sourceRevision: row.revision,
  });
}

type NotionDatabase = { id: string; title: string };

export const listNotionDatabases = hostOperation({
  input: z.object({ dataSourceId: z.string().uuid() }).strict(),
  run: async (ctx, { dataSourceId }): Promise<NotionDatabase[]> => {
    const connector = await notionConnectorFor(ctx, dataSourceId);
    const databases = await connector.connect();
    return databases.map((db) => ({ id: db.id, title: db.name }));
  },
});

type NotionQueryResult = {
  dataFrameId?: UUID;
  fieldIds: string[];
  fields: Field[];
  rowCount: number;
};

async function connectorTableBinding(
  ctx: HostContext,
  dataSourceId: UUID,
  tableId: UUID,
): Promise<DataTableRow> {
  const table = (await ctx.metadata.getDataTable(tableId)) as
    | DataTableRow
    | undefined;
  if (!table) throw new Error(`DataTable ${tableId} not found`);
  if (table.dataSourceId !== dataSourceId) {
    throw new Error(
      `DataTable ${tableId} does not belong to DataSource ${dataSourceId}`,
    );
  }
  return table;
}

async function requireConnectorMaterializationPermission(
  ctx: HostContext,
  snapshot: boolean | undefined,
): Promise<void> {
  if (snapshot) requireUser(ctx);
}

const CONNECTOR_INSPECTION_ROW_LIMIT = 100;

function connectorQueryOptions(
  limit: number | undefined,
  snapshot: boolean | undefined,
): { pagination: { offset: number; limit: number } } | undefined {
  const requestedLimit =
    limit !== undefined && Number.isInteger(limit) && limit > 0
      ? limit
      : undefined;
  const effectiveLimit = snapshot
    ? requestedLimit
    : (requestedLimit ?? CONNECTOR_INSPECTION_ROW_LIMIT);
  return effectiveLimit === undefined
    ? undefined
    : { pagination: { offset: 0, limit: effectiveLimit } };
}

function approvedFieldsForSnapshot(
  value: unknown,
  fieldIds: readonly string[],
  resultFields: readonly Field[],
): Field[] {
  if (
    resultFields.some((field) => getFieldSensitivity(field) === "sensitive")
  ) {
    throw new Error("Sensitive remote columns cannot be imported");
  }
  if (!Array.isArray(value)) {
    throw new Error("Reviewed fields are required before import");
  }
  const byColumn = new Map<string, Field>();
  for (const candidate of value) {
    if (!isRecord(candidate) || typeof candidate.id !== "string") {
      throw new Error("Reviewed fields are invalid");
    }
    const field = candidate as unknown as Field;
    if (getFieldSensitivity(field) !== "cleared") {
      throw new Error("Every remote column must be reviewed before import");
    }
    const column = field.columnName ?? field.name;
    if (typeof column !== "string" || !column) {
      throw new Error("Reviewed fields are invalid");
    }
    byColumn.set(column, field);
  }
  if (
    resultFields.length !== fieldIds.length ||
    resultFields.some((field, index) => field.id !== fieldIds[index]) ||
    byColumn.size !== resultFields.length ||
    resultFields.some((field) => !byColumn.has(field.columnName ?? field.name))
  ) {
    throw new Error("Reviewed fields do not match the remote result");
  }
  return resultFields.map((field) => {
    const approved = byColumn.get(field.columnName ?? field.name)!;
    return {
      ...field,
      sensitivity: approved.sensitivity,
      sensitivityReason: approved.sensitivityReason,
    };
  });
}

type ConnectorQueryResult = {
  arrowBuffer: string;
  fieldIds: string[];
  fields: Field[];
  rowCount: number;
};

async function runConnectorQuery(
  ctx: HostContext,
  input: {
    connectorKind: "notion" | "postgres" | "googleAnalytics";
    dataSourceId: UUID;
    table: DataTableRow;
    sourceRevision: number | (() => number);
    pagination: ReturnType<typeof connectorQueryOptions>;
    snapshot: boolean | undefined;
    reviewedFields: unknown;
    query: () => Promise<ConnectorQueryResult>;
  },
): Promise<ConnectorQueryResult & { dataFrameId?: UUID }> {
  if (!input.snapshot) return input.query();
  const claimedSourceRevision =
    typeof input.sourceRevision === "function"
      ? input.sourceRevision()
      : input.sourceRevision;
  const operationId = randomUUID();
  const requestHash = createHash("sha256")
    .update(
      stableInput({
        kind: "connector-snapshot",
        connectorKind: input.connectorKind,
        dataSourceId: input.dataSourceId,
        tableId: input.table.id,
        remoteTable: input.table.table,
        expectedDataFrameId: input.table.dataFrameId ?? null,
        expectedDataSourceRevision: claimedSourceRevision,
        pagination: input.pagination ?? null,
        approvedFields: input.reviewedFields ?? null,
      }),
    )
    .digest("hex");
  const identity = { operationId, requestHash };
  let claim;
  try {
    claim = await ctx.metadata.beginLocalImport({
      ...identity,
      claimKind: "connector-snapshot",
    });
  } catch (error) {
    // A hosted mutation may commit and lose only its response. Recover the
    // exact identity before any remote work so a retry cannot strand a claim.
    try {
      claim = await ctx.metadata.getLocalImport(identity);
    } catch {
      throw error;
    }
    if (!claim) throw error;
  }
  try {
    const result = await input.query();
    const dataFrameId = await persistConnectorFrame(ctx, {
      ...result,
      dataSourceId: input.dataSourceId,
      tableId: input.table.id as UUID,
      expectedDataFrameId: input.table.dataFrameId ?? null,
      expectedDataSourceRevision:
        typeof input.sourceRevision === "function"
          ? input.sourceRevision()
          : input.sourceRevision,
      expectedRemoteTable: input.table.table,
      approvedFields: approvedFieldsForSnapshot(
        input.reviewedFields,
        result.fieldIds,
        result.fields,
      ),
      claim: { ...claim, ...identity },
    });
    return { ...result, dataFrameId };
  } catch (error) {
    if (await ctx.metadata.cancelLocalImport(identity).catch(() => false))
      await ctx.cleanupResources?.();
    throw error;
  }
}

export const queryNotionDatabase = hostOperation({
  input: z
    .object({
      dataSourceId: z.string().uuid(),
      databaseId: z.string(),
      tableId: z.string().uuid(),
      // Optional cap on rows fetched for preview. Inspection defaults to a small
      // server-side bound; an approved snapshot remains unbounded when omitted.
      limit: z.number().int().optional(),
      snapshot: z.boolean().optional(),
      approvedFields: z.unknown().optional(),
    })
    .strict(),
  run: async (
    ctx,
    { dataSourceId, databaseId, tableId, limit, snapshot, approvedFields },
  ): Promise<NotionQueryResult> => {
    const reviewedFields = parseReviewedFieldsInput(approvedFields);
    const connector = await notionConnectorFor(ctx, dataSourceId);
    const table = await connectorTableBinding(ctx, dataSourceId, tableId);
    if (databaseId !== table.table) {
      throw new Error(
        `DataTable ${tableId} is bound to remote resource ${table.table}`,
      );
    }
    await requireConnectorMaterializationPermission(ctx, snapshot);
    const pagination = connectorQueryOptions(limit, snapshot);
    // query() resolves the apiKey via the bound resolver internally and returns
    // a serializable result — no credential in scope here, no DataFrame built.
    const { dataFrameId, ...result } = await runConnectorQuery(ctx, {
      connectorKind: "notion",
      dataSourceId,
      table,
      sourceRevision: connector.sourceRevision,
      pagination,
      snapshot,
      reviewedFields,
      query: () => connector.query(table.table, tableId, pagination),
    });
    return {
      ...(dataFrameId ? { dataFrameId } : {}),
      fieldIds: result.fieldIds,
      fields: result.fields,
      rowCount: result.rowCount,
    };
  },
});

export async function postgresConnectorFor(
  ctx: HostContext,
  dataSourceId: UUID,
): Promise<
  ReturnType<typeof makePostgresConnector> & { sourceRevision: number }
> {
  const vault = ctx.vault;
  const row = (await ctx.metadata.getDataSource(dataSourceId)) as
    | DataSourceRow
    | undefined;
  if (!row) throw new Error(`DataSource ${dataSourceId} not found`);
  if (row.kind !== "postgres") {
    throw new Error(`DataSource ${dataSourceId} is not a postgres source`);
  }
  const config = (row.config ?? {}) as DataSourceConfig;
  // connectionString holds the SecretRef (same vault slot as Notion's apiKey).
  const auth = mintBoundResolver(
    vault,
    config.connectionString,
    `DataSource(${dataSourceId})`,
  );
  // connectionStringRef is for introspection only; the bound `auth` resolver
  // is the actual credential source. Pass the ref as-is — never coerce to "".
  //
  // Sink guard: defaultSchema flows into quoteIdentifier() in connect(); verify
  // it's a string before passing it through (config is an untyped JSON blob).
  const defaultSchema =
    typeof config.defaultSchema === "string" ? config.defaultSchema : undefined;
  return Object.assign(
    makePostgresConnector(auth, {
      connectionStringRef: config.connectionString,
      defaultSchema,
    }),
    { sourceRevision: row.revision },
  );
}

type PostgresQueryResult = {
  dataFrameId?: UUID;
  fieldIds: string[];
  fields: Field[];
  rowCount: number;
};

export const listPostgresTables = hostOperation({
  input: z.object({ dataSourceId: z.string().uuid() }).strict(),
  run: async (
    ctx,
    { dataSourceId },
  ): Promise<{ id: string; title: string }[]> => {
    const connector = await postgresConnectorFor(ctx, dataSourceId);
    const tables = await connector.connect();
    return tables.map((t) => ({ id: t.id, title: t.name }));
  },
});

export const queryPostgresTable = hostOperation({
  input: z
    .object({
      dataSourceId: z.string().uuid(),
      /** "schema.table" ref from listPostgresTables, or a user SELECT statement */
      databaseId: z.string(),
      tableId: z.string().uuid(),
      /** Optional cap on rows fetched for the preview. */
      limit: z.number().int().optional(),
      snapshot: z.boolean().optional(),
      approvedFields: z.unknown().optional(),
    })
    .strict(),
  run: async (
    ctx,
    { dataSourceId, databaseId, tableId, limit, snapshot, approvedFields },
  ): Promise<PostgresQueryResult> => {
    const reviewedFields = parseReviewedFieldsInput(approvedFields);
    const connector = await postgresConnectorFor(ctx, dataSourceId);
    const table = await connectorTableBinding(ctx, dataSourceId, tableId);
    if (databaseId !== table.table) {
      throw new Error(
        `DataTable ${tableId} is bound to remote resource ${table.table}`,
      );
    }
    await requireConnectorMaterializationPermission(ctx, snapshot);
    const pagination = connectorQueryOptions(limit, snapshot);
    const { dataFrameId, ...result } = await runConnectorQuery(ctx, {
      connectorKind: "postgres",
      dataSourceId,
      table,
      sourceRevision: connector.sourceRevision,
      pagination,
      snapshot,
      reviewedFields,
      query: () => connector.query(table.table, tableId, pagination),
    });
    return {
      ...(dataFrameId ? { dataFrameId } : {}),
      fieldIds: result.fieldIds,
      fields: result.fields,
      rowCount: result.rowCount,
    };
  },
});

export async function bigQueryConnectorFor(
  ctx: HostContext,
  dataSourceId: UUID,
): Promise<ReturnType<typeof makeBigQueryConnector>> {
  const row = (await ctx.metadata.getDataSource(dataSourceId)) as
    | DataSourceRow
    | undefined;
  if (!row) throw new Error(`DataSource ${dataSourceId} not found`);
  if (row.kind !== "bigquery") {
    throw new Error(`DataSource ${dataSourceId} is not a BigQuery source`);
  }
  const config = (row.config ?? {}) as DataSourceConfig &
    BigQueryConnectorConfig;
  const auth = mintBoundResolver(
    ctx.vault,
    config.apiKey,
    `DataSource(${dataSourceId})`,
  );
  // The stored config is untyped JSON; only strings reach the connector.
  const setting = (key: keyof BigQueryConnectorConfig) =>
    typeof config[key] === "string" ? config[key] : undefined;
  return makeBigQueryConnector(auth, {
    projectId: setting("projectId"),
    dataset: setting("dataset"),
    dailyTables: setting("dailyTables"),
  });
}

export const listBigQueryTables = hostOperation({
  input: z.object({ dataSourceId: z.string().uuid() }).strict(),
  run: async (
    ctx,
    { dataSourceId },
  ): Promise<{ id: string; title: string }[]> => {
    const connector = await bigQueryConnectorFor(ctx, dataSourceId);
    const tables = await connector.connect();
    return tables.map((table) => ({ id: table.id, title: table.name }));
  },
});

export async function restConnectorFor(
  ctx: HostContext,
  dataSourceId: UUID,
): Promise<ReturnType<typeof makeRestConnector>> {
  const row = (await ctx.metadata.getDataSource(dataSourceId)) as
    | DataSourceRow
    | undefined;
  if (!row) throw new Error(`DataSource ${dataSourceId} not found`);
  if (row.kind !== "rest") {
    throw new Error(`DataSource ${dataSourceId} is not a REST source`);
  }
  const { endpoint } = (row.config ?? {}) as { endpoint?: unknown };
  return makeRestConnector(requestPublic, {
    endpoint: typeof endpoint === "string" ? endpoint : "",
  });
}

export const listRestTables = hostOperation({
  input: z.object({ dataSourceId: z.string().uuid() }).strict(),
  run: async (
    ctx,
    { dataSourceId },
  ): Promise<{ id: string; title: string; description: string }[]> => {
    const connector = await restConnectorFor(ctx, dataSourceId);
    const lists = await connector.connect({ signal: ctx.requestSignal });
    return lists.map(({ id, name, description }) => ({
      id,
      title: name,
      description,
    }));
  },
});

export async function ga4ConnectorFor(
  ctx: HostContext,
  dataSourceId: UUID,
  reportVersion?: Ga4ReportVersion,
): Promise<ReturnType<typeof makeGa4Connector> & { sourceRevision: number }> {
  const vault = ctx.vault;
  const row = (await ctx.metadata.getDataSource(dataSourceId)) as
    | DataSourceRow
    | undefined;
  if (!row) throw new Error(`DataSource ${dataSourceId} not found`);
  if (row.kind !== "googleAnalytics") {
    throw new Error(
      `DataSource ${dataSourceId} is not a Google Analytics source`,
    );
  }
  const config = (row.config ?? {}) as DataSourceConfig;
  const persistedReportVersion =
    config.sourceBindingVersion === "v2" ? "v2" : "v1";
  const auth = mintBoundResolver(
    vault,
    config.apiKey,
    `DataSource(${dataSourceId})`,
  );
  // Client credentials come from server config on every call rather than from
  // the stored bundle, so rotating the OAuth client is a config change instead
  // of a re-write of every connected source's vault entry.
  const oauthClient = ctx.googleOAuth;
  let sourceRevision = row.revision;
  let sourceConfig: unknown = row.config;
  const connector = makeGa4Connector(auth, {
    reportVersion: reportVersion ?? persistedReportVersion,
    ...(oauthClient
      ? {
          oauthClient: {
            clientId: oauthClient.clientId,
            clientSecret: oauthClient.clientSecret,
          },
        }
      : {}),
    persistTokenBundle: async (bundle) => {
      const written = await persistGa4TokenBundle(
        ctx,
        dataSourceId,
        vault,
        bundle,
        { revision: sourceRevision, config: sourceConfig },
      );
      sourceRevision = written.revision;
      sourceConfig = written.config;
    },
  });
  Object.defineProperty(connector, "sourceRevision", {
    get: () => sourceRevision,
  });
  return connector as typeof connector & { sourceRevision: number };
}

async function persistGa4TokenBundleLocked(
  ctx: HostContext,
  dataSourceId: UUID,
  vault: SecretVault | undefined,
  bundle: GoogleOAuthTokenBundle,
  expected: { revision: number; config: unknown },
  preceding: { revision: number; config: unknown } | null,
): Promise<{ revision: number; config: unknown }> {
  if (!vault) throw new Error("TARGET_NOT_READY");
  const current = await ctx.metadata.getDataSource(dataSourceId);
  if (!current) throw new Error("TARGET_NOT_READY");
  const currentState = { revision: current.revision, config: current.config };
  const isExpectedState = (state: { revision: number; config: unknown }) =>
    currentState.revision === state.revision &&
    stableInput(currentState.config ?? {}) === stableInput(state.config ?? {});
  if (!isExpectedState(expected) && (!preceding || !isExpectedState(preceding)))
    throw new Error("DataSource config changed");

  const config = { ...((current.config ?? {}) as DataSourceConfig) };
  const previous = config.apiKey;
  const next = await vault.store(JSON.stringify(bundle), {
    class: CREDENTIAL_CLASS.ConnectorKey,
    locatorHint: `apiKey-${dataSourceId}`,
  });
  config.apiKey = next;
  // An uncertain network outcome can already be committed. Leave the new
  // secret available until reconciliation can prove it is unreferenced.
  let replaceError: Error | undefined;
  try {
    await ctx.metadata.replaceDataSourceConfig({
      id: dataSourceId,
      expectedRevision: current.revision,
      expectedConfig: current.config,
      config,
    });
  } catch (error) {
    replaceError =
      error instanceof Error
        ? error
        : new Error("DataSource config replacement failed", { cause: error });
  }
  let written: DataSourceRow | null;
  try {
    written = await ctx.metadata.getDataSource(dataSourceId);
  } catch (error) {
    throw replaceError ?? error;
  }
  if (
    !written ||
    written.revision !== current.revision + 1 ||
    stableInput(written.config ?? {}) !== stableInput(config)
  ) {
    // oxlint-disable-next-line no-throw-literal -- normalized to Error above; preserve the original failure identity
    if (replaceError) throw replaceError;
    throw new Error("DataSource config changed");
  }
  if (isSecretRef(previous) && previous !== next) {
    try {
      await vault.delete(previous);
    } catch {
      console.warn("[GA4Connector] obsolete credential cleanup failed");
    }
  }
  return { revision: written.revision, config: written.config };
}

type Ga4TokenWriteState = { revision: number; config: unknown };
const ga4TokenWrites = new Map<UUID, Promise<Ga4TokenWriteState | null>>();

export async function persistGa4TokenBundle(
  ctx: HostContext,
  dataSourceId: UUID,
  vault: SecretVault | undefined,
  bundle: GoogleOAuthTokenBundle,
  expected: { revision: number; config: unknown },
  options: { replacesGrant?: boolean } = {},
): Promise<{ revision: number; config: unknown }> {
  const previous = ga4TokenWrites.get(dataSourceId) ?? Promise.resolve(null);
  // Chained on a tail that settles either way. A persist failure is non-fatal
  // to the request that hit it (see `accessTokenFor`), so it must not reject
  // every write queued behind it — that would turn one storage hiccup into a
  // permanently broken refresh path for the source.
  const result = previous.then((preceding) =>
    persistGa4TokenBundleLocked(
      ctx,
      dataSourceId,
      vault,
      bundle,
      expected,
      preceding,
    ),
  );
  // Drop the entry once this is the last write outstanding, or the map grows a
  // permanent entry per source connected in the process's lifetime. Folded
  // into the stored tail rather than chained separately so the cleanup runs
  // before anything queued behind this write reads the map.
  // Only clears its own entry: a writer that queued behind this one has
  // already replaced the map value, and deleting that would let a third writer
  // start from an empty chain and race the one still running.
  const forget = () => {
    if (ga4TokenWrites.get(dataSourceId) === tail) {
      ga4TokenWrites.delete(dataSourceId);
    }
  };
  const tail = result.then(
    (written) => {
      forget();
      // A refresh queued behind a new sign-in still carries the old grant.
      // Passing on this write's state would let it overwrite the new one.
      return options.replacesGrant ? null : written;
    },
    () => {
      forget();
      return null;
    },
  );
  ga4TokenWrites.set(dataSourceId, tail);
  return result;
}

export const listGa4Properties = hostOperation({
  input: z.object({ dataSourceId: z.string().uuid() }).strict(),
  run: async (
    ctx,
    { dataSourceId },
  ): Promise<{ id: string; title: string }[]> => {
    const row = (await ctx.metadata.getDataSource(dataSourceId)) as
      | DataSourceRow
      | undefined;
    const apiKey = (row?.config as DataSourceConfig | undefined)?.apiKey;
    // A Google Analytics source without a stored grant (e.g. its credential
    // was removed) needs the same fix as a revoked one: sign in again.
    if (row?.kind === "googleAnalytics" && (!apiKey || !isSecretRef(apiKey))) {
      throw new Error(CONNECTOR_SIGN_IN_EXPIRED);
    }
    const connector = await ga4ConnectorFor(ctx, dataSourceId);
    let properties: Awaited<ReturnType<typeof connector.connect>>;
    try {
      properties = await connector.connect();
    } catch (error) {
      if (error instanceof GoogleAuthorizationError) {
        throw new Error(CONNECTOR_SIGN_IN_EXPIRED, { cause: error });
      }
      throw error;
    }
    return properties.map((property) => ({
      id: property.id,
      title: property.name,
    }));
  },
});

type Ga4QueryResult = {
  dataFrameId?: UUID;
  fieldIds: string[];
  fields: Field[];
  rowCount: number;
};

export const queryGa4Property = hostOperation({
  input: z
    .object({
      dataSourceId: z.string().uuid(),
      tableId: z.string().uuid(),
      limit: z.number().int().optional(),
      snapshot: z.boolean().optional(),
      approvedFields: z.unknown().optional(),
    })
    .strict(),
  run: async (
    ctx,
    { dataSourceId, tableId, limit, snapshot, approvedFields },
  ): Promise<Ga4QueryResult> => {
    const reviewedFields = parseReviewedFieldsInput(approvedFields);
    const connector = await ga4ConnectorFor(ctx, dataSourceId);
    const table = await connectorTableBinding(ctx, dataSourceId, tableId);
    await requireConnectorMaterializationPermission(ctx, snapshot);
    const pagination = connectorQueryOptions(limit, snapshot);
    const { dataFrameId, ...result } = await runConnectorQuery(ctx, {
      connectorKind: "googleAnalytics",
      dataSourceId,
      table,
      sourceRevision: () => connector.sourceRevision,
      pagination,
      snapshot,
      reviewedFields,
      query: () => connector.query(table.table, tableId, pagination),
    });
    return {
      ...(dataFrameId ? { dataFrameId } : {}),
      fieldIds: result.fieldIds,
      fields: result.fields,
      rowCount: result.rowCount,
    };
  },
});

function withCanonicalFieldOwnership(
  fields: readonly Field[],
  tableId: UUID,
): Field[] {
  return fields.map((field) => ({ ...field, tableId }));
}

export const prepareRemoteDataTable = hostOperation({
  input: z.object({ id: z.string().uuid() }).strict(),
  userOnly: true,
  run: async (ctx, { id }): Promise<{ fields: Field[] }> => {
    const table = (await ctx.metadata.getDataTable(id)) as
      | DataTableRow
      | undefined;
    if (!table) throw new Error(`DataTable ${id} not found`);
    const source = (await ctx.metadata.getDataSource(table.dataSourceId)) as
      | DataSourceRow
      | undefined;
    if (!source) throw new Error(`DataSource ${table.dataSourceId} not found`);

    const pagination = { pagination: { offset: 0, limit: 1 } };
    let result = null;
    let metrics: Metric[] | undefined;
    if (source.kind === "notion") {
      result = await (
        await notionConnectorFor(ctx, source.id)
      ).query(table.table, table.id, pagination);
    } else if (source.kind === "postgres") {
      result = await (
        await postgresConnectorFor(ctx, source.id)
      ).query(table.table, table.id, pagination);
    } else if (source.kind === "bigquery") {
      result = await (
        await bigQueryConnectorFor(ctx, source.id)
      ).query(table.table, table.id, pagination);
    } else if (source.kind === "rest") {
      // Its columns come from the records themselves, so it reads all of them,
      // within the same limits as the fetches that follow.
      result = await (
        await restConnectorFor(ctx, source.id)
      ).query(table.table, table.id, {
        ...hostedReadLimits(ctx),
        signal: ctx.requestSignal,
      });
    } else if (source.kind === "googleAnalytics") {
      const connector = await ga4ConnectorFor(ctx, source.id);
      result = await connector.query(table.table, table.id, pagination);
      const measures = connector.defaultMeasures(id);
      if (measures.length) metrics = measures;
    }
    if (!result) {
      throw new Error(`DataSource ${source.id} is not a remote connector`);
    }

    const discoveredFields = withCanonicalFieldOwnership(result.fields, id);
    parseStoredDataTableState(
      { sourceSchema: null, fields: discoveredFields, metrics: metrics ?? [] },
      `Data table ${id} discovered fields`,
    );
    const preparedFields = await ctx.metadata.prepareRemoteDataTable({
      id,
      dataSourceId: table.dataSourceId,
      table: table.table,
      fields: discoveredFields,
      ...(metrics ? { metrics } : {}),
    });
    return { fields: preparedFields };
  },
});
async function persistConnectorFrame(
  ctx: HostContext,
  args: {
    arrowBuffer: string;
    dataSourceId: UUID;
    tableId: UUID;
    fieldIds: string[];
    approvedFields: Field[];
    rowCount: number;
    expectedDataFrameId: string | null;
    expectedDataSourceRevision: number;
    expectedRemoteTable: string;
    claim: {
      frameId: string;
      fetchedAt: number;
      operationId: string;
      requestHash: string;
    };
  },
): Promise<UUID> {
  requireUser(ctx);
  const storage = ctx.dataFrameStorage;
  if (!storage) throw new Error("TARGET_NOT_READY");
  const arrow = new Uint8Array(Buffer.from(args.arrowBuffer, "base64"));
  const inspected = inspectArrowIpc(arrow);
  const fields = withCanonicalFieldOwnership(args.approvedFields, args.tableId);
  parseStoredDataTableState(
    { sourceSchema: null, fields, metrics: [] },
    "Connector fields",
  );
  const names = fields.map((field) => field.columnName ?? field.name);
  if (
    inspected.rowCount !== args.rowCount ||
    inspected.fieldNames.length !== names.length ||
    inspected.fieldNames.some((name, index) => name !== names[index])
  ) {
    throw new Error("Connector Arrow schema does not match reviewed fields");
  }
  const table = await connectorTableBinding(
    ctx,
    args.dataSourceId,
    args.tableId,
  );
  if (table.table !== args.expectedRemoteTable)
    throw new Error("SOURCE_BINDING_CHANGED");
  const id = args.claim.frameId as UUID;
  const now = args.claim.fetchedAt;
  await storage.save(id, arrow);
  // Immutable files remain available after a lost commit acknowledgement.
  // An unconfirmed operation may leave an orphan; a missing operation record
  // cannot justify deletion while the publication could still be in flight.
  const publicationRequest = {
    dataTableId: table.id,
    dataSourceId: args.dataSourceId,
    expectedDataFrameId: args.expectedDataFrameId,
    expectedDataSourceRevision: args.expectedDataSourceRevision,
    frameRow: {
      id,
      storage: { type: "file", key: id },
      fieldIds: args.fieldIds,
      name: table.name,
      sourceId: args.dataSourceId,
      definitionId: args.tableId,
      rowCount: args.rowCount,
      columnCount: fields.length,
      lastRefreshedAt: now,
      analysis: {
        schema: fields.map((field) => ({
          id: field.id,
          name: field.columnName ?? field.name,
          type: field.type,
        })),
      },
    },
    tableUpdate: { fields, dataFrameId: id, lastFetchedAt: now },
  } satisfies Omit<
    Parameters<HostContext["metadata"]["commitImportedFrame"]>[0],
    "operationId" | "requestHash"
  >;
  const publication = {
    ...publicationRequest,
    operationId: args.claim.operationId,
    requestHash: args.claim.requestHash,
  } satisfies Parameters<HostContext["metadata"]["commitImportedFrame"]>[0];
  await publishWithConfirmation(
    ctx.metadata,
    `local-import:${args.claim.operationId}`,
    publicationRequest,
    async () => {
      try {
        await ctx.metadata.commitImportedFrame(publication);
      } catch (error) {
        if (error instanceof ImportPublicationRejectedError) {
          // Cancellation below durably queues cleanup. Preserve the
          // authoritative publication rejection if eager deletion fails.
          await storage.delete(id).catch(() => undefined);
        }
        throw error;
      }
    },
    (error) => error instanceof ImportPublicationRejectedError,
  );
  return id;
}
