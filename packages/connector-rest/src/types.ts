import type { Field, QueryOptions } from "@dashframe/engine";

export interface RestConnectorConfig {
  /** Public http(s) address that answers GET with JSON. */
  endpoint: string;
}

export interface RestResponse {
  status: number;
  /** Redirect target, when the server sent one. */
  location?: string;
  /** The `Link` header, which may name the next page. */
  link?: string;
  body: Uint8Array;
}

/**
 * Sends one GET without following redirects. The connector never reaches the
 * network itself: the host passes `requestPublic`, which refuses private
 * addresses, and the browser has no request at all.
 */
export type RestRequest = (
  url: URL,
  options: { signal: AbortSignal; maxBytes: number },
) => Promise<RestResponse>;

export interface RestQueryOptions extends QueryOptions {
  /** Columns saved at import. A refresh returns exactly these. */
  fields?: readonly Field[];
}
