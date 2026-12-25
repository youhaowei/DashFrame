/**
 * BigQueryConnector — reads BigQuery tables with a service account key.
 *
 * Rows come from `tabledata.list`, never from a query job. A `SELECT *` bills
 * every byte of the table even with a LIMIT, which a preview or a refresh would
 * repeat; listing rows starts no job, and the account needs only the BigQuery
 * Data Viewer role. The cost is that views cannot be read, so only tables are
 * offered.
 *
 * Exports such as Google Analytics write one table a day (`events_20260131`).
 * Those are offered as one `events_*` resource that reads the most recent ones.
 */
import {
  RemoteApiConnector,
  type ConnectorQueryResult,
  type FormField,
  type QueryOptions,
  type RemoteDatabase,
  type SecretResolver,
  type UUID,
  type ValidationResult,
} from "@dashframe/engine";
import { mintAccessToken, parseServiceAccountKey } from "./service-account.js";
import {
  columnsFrom,
  fieldsFrom,
  rowReader,
  toResult,
  type BigQueryField,
  type BigQueryRow,
  type Column,
} from "./values.js";

const API = "https://bigquery.googleapis.com/bigquery/v2";
const REQUEST_TIMEOUT_MS = 60_000;
/** Bounds one JSON page held in memory; wide event rows reach several KB. */
const MAX_RESPONSE_BYTES = 64 * 1024 * 1024;
const DEFAULT_BATCH_ROWS = 2_048;
const DEFAULT_DAILY_TABLES = 30;
const MAX_DAILY_TABLES = 3_650;

export interface BigQueryConnectorConfig {
  /** Project that holds the data; the key's own project when absent. */
  projectId?: string;
  /** Only offer this dataset; every dataset of the project when absent. */
  dataset?: string;
  /** How many of the most recent daily tables a `name_*` resource reads. */
  dailyTables?: string;
}

export interface BigQueryConnectorDependencies {
  fetch?: typeof fetch;
  now?: () => number;
}

export interface BigQueryBatchOptions {
  signal?: AbortSignal;
  batchRows?: number;
  /** Largest Arrow batch to yield; wider pages are split. */
  maxBatchBytes?: number;
}

interface Session {
  projectId: string;
  get<T>(path: string, params?: Record<string, string>): Promise<T>;
}

const DAILY_TABLE =
  /^(.+_)((?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))$/;

function dailyTableLimit(value: string | undefined): number {
  const text = value?.trim();
  if (!text) return DEFAULT_DAILY_TABLES;
  const days = /^\d+$/.test(text) ? Number(text) : 0;
  if (days < 1 || days > MAX_DAILY_TABLES)
    throw new Error(
      `Enter a whole number of days from 1 to ${MAX_DAILY_TABLES}.`,
    );
  return days;
}

async function readJson(response: Response, maxBytes: number) {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  // Leaving the loop early cancels the body.
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    bytes += chunk.byteLength;
    if (bytes > maxBytes) throw new Error("SOURCE_RESULT_TOO_LARGE");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

export class BigQueryConnector extends RemoteApiConnector {
  readonly id = "bigquery";
  readonly name = "BigQuery";
  readonly description = "Connect to BigQuery tables (read-only).";
  readonly icon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3h10l5 9-5 9H7l-5-9z"/><circle cx="11.5" cy="11.5" r="3.5"/><path d="m14 14 3 3"/></svg>`;

  readonly #config: BigQueryConnectorConfig;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;

  constructor(
    auth: SecretResolver,
    config: BigQueryConnectorConfig = {},
    dependencies: BigQueryConnectorDependencies = {},
  ) {
    super(auth);
    this.#config = config;
    this.#fetch = dependencies.fetch ?? fetch;
    this.#now = dependencies.now ?? Date.now;
  }

  getFormFields(): FormField[] {
    return [
      {
        name: "apiKey",
        label: "Service account key",
        type: "password",
        placeholder: '{ "type": "service_account", … }',
        hint: "Paste the whole JSON key file. The service account needs the BigQuery Data Viewer role.",
        required: true,
      },
      {
        name: "projectId",
        label: "Project ID",
        type: "text",
        hint: "Leave empty to use the project in the key.",
      },
      {
        name: "dataset",
        label: "Dataset",
        type: "text",
        placeholder: "analytics_123456789",
        hint: "Leave empty to list tables from every dataset.",
      },
      {
        name: "dailyTables",
        label: "Days to load from daily tables",
        type: "text",
        placeholder: String(DEFAULT_DAILY_TABLES),
        hint: "For exports that write one table a day, such as Google Analytics events.",
      },
    ];
  }

  validate(formData: Record<string, unknown>): ValidationResult {
    const errors: Record<string, string> = {};
    const text = (name: string) => String(formData[name] ?? "").trim();
    try {
      if (!text("apiKey")) throw new Error("Service account key is required.");
      parseServiceAccountKey(text("apiKey"));
    } catch (error) {
      errors.apiKey = (error as Error).message;
    }
    try {
      dailyTableLimit(text("dailyTables"));
    } catch (error) {
      errors.dailyTables = (error as Error).message;
    }
    return Object.keys(errors).length
      ? { valid: false, errors }
      : { valid: true };
  }

  async #open(signal?: AbortSignal): Promise<Session> {
    const requestSignal = () => {
      const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      return signal ? AbortSignal.any([signal, timeout]) : timeout;
    };
    // Only the short-lived read-only token leaves the credential lease.
    const { token, projectId } = await this.auth(async (raw) => {
      const key = parseServiceAccountKey(raw);
      return {
        token: await mintAccessToken(
          key,
          this.#fetch,
          this.#now(),
          requestSignal(),
        ),
        projectId: this.#config.projectId?.trim() || key.projectId,
      };
    });
    return {
      projectId,
      get: async <T>(path: string, params: Record<string, string> = {}) => {
        const response = await this.#fetch(
          `${API}/projects/${encodeURIComponent(projectId)}/${path}?${new URLSearchParams(params)}`,
          {
            headers: { Authorization: `Bearer ${token}` },
            redirect: "error",
            signal: requestSignal(),
          },
        );
        if (!response.ok)
          throw new Error(
            `[BigQueryConnector] Request failed (${response.status})`,
          );
        return (await readJson(response, MAX_RESPONSE_BYTES)) as T;
      },
    };
  }

  /** Offers every readable table, with daily tables folded into one entry. */
  async connect(): Promise<RemoteDatabase[]> {
    const session = await this.#open();
    const days = dailyTableLimit(this.#config.dailyTables);
    const dataset = this.#config.dataset?.trim();
    const datasets = dataset ? [dataset] : await listDatasets(session);
    const resources = new Map<string, string>();
    for (const datasetId of datasets) {
      for (const table of await listTables(session, datasetId)) {
        const prefix = DAILY_TABLE.exec(table)?.[1];
        if (prefix)
          resources.set(
            `${datasetId}.${prefix}*`,
            `${datasetId}.${prefix}* (last ${days} days)`,
          );
        else resources.set(`${datasetId}.${table}`, `${datasetId}.${table}`);
      }
    }
    return [...resources].map(([id, name]) => ({ id, name }));
  }

  /** Streams every row of a resource, one listed page at a time. */
  async *queryBatches(
    resource: string,
    tableId: UUID,
    options: BigQueryBatchOptions = {},
  ): AsyncGenerator<ConnectorQueryResult> {
    const source = await this.#source(resource, options.signal);
    const fields = fieldsFrom(source.columns, tableId);
    let yielded = false;
    for await (const rows of source.pages(
      options.batchRows ?? DEFAULT_BATCH_ROWS,
    )) {
      options.signal?.throwIfAborted();
      yield* splitToFit(
        rows,
        source.columns,
        fields,
        options.maxBatchBytes ?? Infinity,
      );
      yielded = true;
    }
    // An empty table still has a schema to publish.
    if (!yielded) yield toResult([], source.columns, fields);
  }

  async query(
    resource: string,
    tableId: UUID,
    options: QueryOptions = {},
  ): Promise<ConnectorQueryResult> {
    const { offset = 0, limit = Infinity } = options.pagination ?? {};
    const { maxRows = Infinity, maxBytes = Infinity } = options;
    const wanted = offset + limit;
    const source = await this.#source(resource, options.signal);
    const rows: unknown[][] = [];
    let textBytes = 0;
    for await (const page of source.pages(
      Math.min(wanted, DEFAULT_BATCH_ROWS),
    )) {
      // Text alone is a lower bound of the result, so a wide table stops here
      // instead of filling memory before the exact check below.
      textBytes += textBytesOf(
        page.slice(
          Math.max(0, offset - rows.length),
          Math.max(0, wanted - rows.length),
        ),
      );
      for (const row of page) rows.push(row);
      if (rows.length > maxRows || textBytes > maxBytes)
        throw new Error("SOURCE_RESULT_TOO_LARGE");
      if (rows.length >= wanted) break;
    }
    const result = toResult(
      rows.slice(offset, wanted),
      source.columns,
      fieldsFrom(source.columns, tableId),
    );
    if (Buffer.byteLength(result.arrowBuffer, "base64") > maxBytes)
      throw new Error("SOURCE_RESULT_TOO_LARGE");
    return result;
  }

  async #source(resource: string, signal?: AbortSignal) {
    const dot = resource.indexOf(".");
    if (dot <= 0 || dot === resource.length - 1)
      throw new Error("[BigQueryConnector] Expected a dataset.table resource");
    const dataset = resource.slice(0, dot);
    const name = resource.slice(dot + 1);
    const session = await this.#open(signal);
    // Newest first, so the current schema decides the columns.
    const tables = name.endsWith("*")
      ? (await listTables(session, dataset))
          .filter((table) => DAILY_TABLE.exec(table)?.[1] === name.slice(0, -1))
          .sort()
          .reverse()
          .slice(0, dailyTableLimit(this.#config.dailyTables))
      : [name];
    const [newest] = tables;
    if (!newest) throw new Error("[BigQueryConnector] No daily tables found");
    const newestSchema = await tableSchema(session, dataset, newest);
    const columns = columnsFrom(newestSchema);
    return {
      columns,
      pages: async function* (pageRows: number) {
        for (const table of tables) {
          const schema =
            table === newest
              ? newestSchema
              : await tableSchema(session, dataset, table);
          yield* tablePages(session, dataset, table, schema, columns, pageRows);
        }
      },
    };
  }
}

function textBytesOf(rows: readonly unknown[][]): number {
  let bytes = 0;
  for (const row of rows)
    for (const value of row)
      if (typeof value === "string") bytes += Buffer.byteLength(value);
  return bytes;
}

const tablePath = (dataset: string, table = "") =>
  `datasets/${encodeURIComponent(dataset)}/tables/${encodeURIComponent(table)}`;

async function* pagesOf<T extends { nextPageToken?: string }>(
  session: Session,
  path: string,
): AsyncGenerator<T> {
  let pageToken: string | undefined;
  do {
    const page: T = await session.get<T>(path, {
      maxResults: "1000",
      ...(pageToken ? { pageToken } : {}),
    });
    yield page;
    pageToken = page.nextPageToken;
  } while (pageToken);
}

async function listDatasets(session: Session): Promise<string[]> {
  const ids: string[] = [];
  for await (const page of pagesOf<{
    nextPageToken?: string;
    datasets?: { datasetReference: { datasetId: string } }[];
  }>(session, "datasets"))
    for (const { datasetReference } of page.datasets ?? [])
      ids.push(datasetReference.datasetId);
  return ids;
}

async function listTables(
  session: Session,
  dataset: string,
): Promise<string[]> {
  const ids: string[] = [];
  for await (const page of pagesOf<{
    nextPageToken?: string;
    tables?: { type?: string; tableReference: { tableId: string } }[];
  }>(session, `datasets/${encodeURIComponent(dataset)}/tables`))
    for (const { type, tableReference } of page.tables ?? [])
      if (type === "TABLE") ids.push(tableReference.tableId);
  return ids;
}

async function tableSchema(
  session: Session,
  dataset: string,
  table: string,
): Promise<BigQueryField[]> {
  const { schema } = await session.get<{
    schema?: { fields?: BigQueryField[] };
  }>(tablePath(dataset, table));
  if (!schema?.fields?.length)
    throw new Error("[BigQueryConnector] The table has no columns");
  return schema.fields;
}

async function* tablePages(
  session: Session,
  dataset: string,
  table: string,
  schema: readonly BigQueryField[],
  columns: readonly Column[],
  pageRows: number,
): AsyncGenerator<unknown[][]> {
  const read = rowReader(schema, columns);
  let pageToken: string | undefined;
  do {
    // The API may return a short page, so only a missing token ends the table.
    const page: { rows?: BigQueryRow[]; pageToken?: string } =
      await session.get(`${tablePath(dataset, table)}/data`, {
        maxResults: String(pageRows),
        "formatOptions.useInt64Timestamp": "true",
        ...(pageToken ? { pageToken } : {}),
      });
    if (page.rows?.length) yield page.rows.map(read);
    pageToken = page.pageToken;
  } while (pageToken);
}

function* splitToFit(
  rows: unknown[][],
  columns: readonly Column[],
  fields: ReturnType<typeof fieldsFrom>,
  maxBytes: number,
): Generator<ConnectorQueryResult> {
  const result = toResult(rows, columns, fields);
  if (
    rows.length <= 1 ||
    Buffer.byteLength(result.arrowBuffer, "base64") <= maxBytes
  ) {
    yield result;
    return;
  }
  const half = Math.ceil(rows.length / 2);
  yield* splitToFit(rows.slice(0, half), columns, fields, maxBytes);
  yield* splitToFit(rows.slice(half), columns, fields, maxBytes);
}

export function makeBigQueryConnector(
  auth: SecretResolver,
  config?: BigQueryConnectorConfig,
  dependencies?: BigQueryConnectorDependencies,
): BigQueryConnector {
  return new BigQueryConnector(auth, config, dependencies);
}
