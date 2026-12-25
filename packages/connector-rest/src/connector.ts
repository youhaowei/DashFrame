/**
 * RestConnector — reads lists of records from a public address that returns
 * JSON.
 *
 * It only sends GET, because a refresh repeats every request. The address is
 * all it needs: the lists in the response are offered as tables, and pages are
 * followed when the API links to the next one.
 *
 * This module also runs in the browser, for the form and its validation. The
 * network comes in through `RestRequest`, which only the host can supply.
 */
import {
  RemoteApiConnector,
  createFieldsFromColumns,
  type ConnectorQueryResult,
  type Field,
  type FormField,
  type RemoteDatabase,
  type UUID,
  type ValidationResult,
} from "@dashframe/engine";
import { tableToIPC } from "apache-arrow";
import { endpointName, parseEndpoint, resolveUrl } from "./endpoint.js";
import { isRestFailure, restFailure } from "./failures.js";
import { nextPage } from "./next-page.js";
import {
  findRecordLists,
  flattenRecord,
  listId,
  parseListId,
  recordsAt,
  toArrow,
  toTable,
} from "./records.js";
import type {
  RestConnectorConfig,
  RestQueryOptions,
  RestRequest,
  RestResponse,
} from "./types.js";

const MAX_REDIRECTS = 5;
const MAX_PAGES = 500;
/** Shared by every page of one read. */
const MAX_BYTES = 32 * 1024 * 1024;
const READ_TIMEOUT_MS = 60_000;
const LISTED_COLUMNS = 4;

interface Page {
  data: unknown;
  response: RestResponse;
  url: URL;
}

/** One read of the source, with a single time and size budget. */
class Reader {
  readonly #request: RestRequest;
  readonly #caller?: AbortSignal;
  readonly #timeout = AbortSignal.timeout(READ_TIMEOUT_MS);
  #bytesLeft = MAX_BYTES;

  constructor(request: RestRequest, signal?: AbortSignal) {
    this.#request = request;
    this.#caller = signal;
  }

  async page(start: URL): Promise<Page> {
    let url = start;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = await this.#send(url);
      if (
        response.status >= 300 &&
        response.status < 400 &&
        response.location
      ) {
        const next = resolveUrl(response.location, url);
        if (url.protocol === "https:" && next.protocol !== "https:")
          throw restFailure("REST_ERROR_RESPONSE");
        url = next;
        continue;
      }
      if (response.status === 401 || response.status === 403)
        throw restFailure("REST_SIGN_IN_REQUIRED");
      if (response.status !== 200) throw restFailure("REST_ERROR_RESPONSE");
      return { data: parseJson(response.body), response, url };
    }
    throw restFailure("REST_ERROR_RESPONSE");
  }

  async #send(url: URL): Promise<RestResponse> {
    const signal = this.#caller
      ? AbortSignal.any([this.#caller, this.#timeout])
      : this.#timeout;
    try {
      signal.throwIfAborted();
      const response = await this.#request(url, {
        signal,
        maxBytes: this.#bytesLeft,
      });
      this.#bytesLeft -= response.body.byteLength;
      return response;
    } catch (error) {
      this.#caller?.throwIfAborted();
      if (this.#timeout.aborted) throw restFailure("REST_TIMED_OUT", error);
      if (error instanceof Error && isRestFailure(error.message)) throw error;
      throw restFailure("REST_UNREACHABLE", error);
    }
  }
}

function parseJson(body: Uint8Array): unknown {
  try {
    // TextDecoder also drops a byte order mark, which JSON.parse rejects.
    return JSON.parse(new TextDecoder().decode(body));
  } catch (error) {
    throw restFailure("REST_NOT_JSON", error);
  }
}

/** Names the columns, so a person can tell the lists apart before importing. */
function describeColumns(record: Record<string, unknown>): string {
  const names = [...new Set(flattenRecord(record).map(([name]) => name))];
  const rest = names.length - LISTED_COLUMNS;
  return (
    names.slice(0, LISTED_COLUMNS).join(", ") +
    (rest > 0 ? `, and ${rest} more` : "")
  );
}

export interface RestList extends RemoteDatabase {
  description: string;
}

export class RestConnector extends RemoteApiConnector {
  readonly id = "rest";
  readonly name = "REST API";
  readonly description = "Read a public web address that returns JSON.";
  readonly icon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>`;

  readonly #request: RestRequest;
  readonly #config: RestConnectorConfig;

  constructor(request: RestRequest, config: RestConnectorConfig) {
    // Public addresses have no credential to resolve.
    super((use) => use(""));
    this.#request = request;
    this.#config = config;
  }

  getFormFields(): FormField[] {
    return [
      {
        name: "endpoint",
        label: "Address",
        type: "text",
        placeholder: "https://api.example.com/v1/orders",
        hint: "A public address that returns JSON. If the API links to more pages, they are loaded too.",
        required: true,
      },
    ];
  }

  validate(formData: Record<string, unknown>): ValidationResult {
    try {
      parseEndpoint(formData.endpoint);
      return { valid: true };
    } catch (error) {
      return { valid: false, errors: { endpoint: (error as Error).message } };
    }
  }

  /** Offers every list of records on the first page. */
  async connect(options: { signal?: AbortSignal } = {}): Promise<RestList[]> {
    const endpoint = parseEndpoint(this.#config.endpoint);
    const { data } = await new Reader(this.#request, options.signal).page(
      endpoint,
    );
    const lists = findRecordLists(data);
    if (lists.length === 0) throw restFailure("REST_NO_RECORDS");
    return lists.map(({ path, records }) => ({
      id: listId(path),
      // A lone list is usually called `data` or `results`, which says nothing.
      name:
        lists.length > 1 && path.length > 0
          ? path.join(".")
          : endpointName(endpoint),
      description: describeColumns(records[0]!),
    }));
  }

  /**
   * Reads every page of one list. The columns depend on all records, so even a
   * limited query reads everything and cuts the rows afterwards.
   */
  async query(
    resource: string,
    tableId: UUID,
    options: RestQueryOptions = {},
  ): Promise<ConnectorQueryResult> {
    const path = parseListId(resource);
    const records = await this.#readAll(path, options);
    if (records.length === 0 && !options.fields)
      throw restFailure("REST_NO_RECORDS");
    const { columns, rows } = toTable(
      records,
      options.fields?.map((field) => ({
        name: field.columnName ?? field.name,
        type: field.type,
      })),
    );
    const { offset = 0, limit = Infinity } = options.pagination ?? {};
    const window = rows.slice(offset, offset + limit);
    const arrow = tableToIPC(toArrow({ columns, rows: window }));
    if (options.maxBytes !== undefined && arrow.byteLength > options.maxBytes)
      throw restFailure("REST_TOO_LARGE");
    const fields: Field[] = options.fields
      ? [...options.fields]
      : createFieldsFromColumns(columns, tableId);
    return {
      arrowBuffer: Buffer.from(arrow).toString("base64"),
      fieldIds: fields.map((field) => field.id),
      fields,
      rowCount: window.length,
    };
  }

  async #readAll(path: readonly string[], options: RestQueryOptions) {
    const reader = new Reader(this.#request, options.signal);
    const records: Record<string, unknown>[] = [];
    const visited = new Set<string>();
    let next: URL | undefined = parseEndpoint(this.#config.endpoint);
    let pages = 0;
    // Some APIs link the last page to itself or back to the first.
    while (next && !visited.has(next.href)) {
      // A partial list would look complete, so stop with an error instead.
      if (pages === MAX_PAGES) throw restFailure("REST_TOO_LARGE");
      pages += 1;
      visited.add(next.href);
      const page: Page = await reader.page(next);
      // The link back may use the address a redirect led to.
      if (page.url.href !== next.href && visited.has(page.url.href)) break;
      visited.add(page.url.href);
      for (const record of recordsAt(page.data, path, pages > 1))
        records.push(record);
      if (options.maxRows !== undefined && records.length > options.maxRows)
        throw restFailure("REST_TOO_LARGE");
      next = nextPage(page.response, page.data, path, page.url);
    }
    return records;
  }
}

/** `request` is `requestPublic` on the host; the browser only reads the form. */
export function makeRestConnector(
  request: RestRequest,
  config: RestConnectorConfig,
): RestConnector {
  return new RestConnector(request, config);
}
