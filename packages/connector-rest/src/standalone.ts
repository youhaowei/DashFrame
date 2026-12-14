// Server-only, operator-provisioned GETs. No author-provided headers, methods,
// URL templates, credentials or pagination. The ordinary connector has no
// access to this capability (including when hosted).
import { get as httpGet, type IncomingMessage } from "node:http";
import { get as httpsGet } from "node:https";
import { isIP } from "node:net";
import type { UUID } from "@dashframe/engine";
import {
  flattenObject,
  jsonToDataFrame,
  type JsonValue,
} from "@dashframe/json";
import { extractRows } from "./connector.js";
import { checkedAddress } from "./checked-address.js";
export { parseAllowedHosts } from "./checked-address.js";
async function requestPage(
  url: URL,
  allowed: ReadonlySet<string>,
  signal: AbortSignal,
) {
  const address = await checkedAddress(url, allowed, signal);
  const tls = url.protocol === "https:";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const port = url.port || (tls ? "443" : "80");
  // Dial the checked IP, never a second DNS lookup. Preserve Host and TLS
  // identity, and don't reuse a pooled socket from another resolution.
  return new Promise<IncomingMessage>((resolve, reject) => {
    const get = tls ? httpsGet : httpGet;
    get(
      {
        hostname: address,
        port,
        path: url.pathname + url.search,
        headers: { host: url.host, accept: "application/json" },
        ...(tls && !isIP(host) ? { servername: host } : {}),
        signal,
        agent: false,
      },
      resolve,
    ).on("error", reject);
  });
}

export async function fetchStandaloneTable(
  endpoint: string,
  tableId: UUID,
  allowed: ReadonlySet<string>,
  signal?: AbortSignal,
) {
  let url = new URL(endpoint);
  const timeout = AbortSignal.timeout(15000);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  for (let hop = 0; hop <= 5; hop++) {
    const response = await requestPage(url, allowed, deadline);
    try {
      const status = response.statusCode ?? 0;
      if (
        [301, 302, 303, 307, 308].includes(status) &&
        response.headers.location
      ) {
        const next = new URL(response.headers.location, url);
        if (url.protocol === "https:" && next.protocol !== "https:")
          throw new Error("Insecure REST redirect");
        url = next;
        continue;
      }
      return await readTable(response, tableId);
    } finally {
      response.destroy();
    }
  }
  throw new Error("Too many REST redirects");
}

async function readTable(response: IncomingMessage, tableId: UUID) {
  if (response.statusCode !== 200) throw new Error("REST request failed");
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of response) {
    bytes += chunk.length;
    if (bytes > 8 * 1024 * 1024) throw new Error("REST response too large");
    chunks.push(chunk);
  }
  const rows = extractRows(
    JSON.parse(Buffer.concat(chunks).toString("utf8")),
    "",
  );
  if (
    !rows.every(
      (row) => row !== null && typeof row === "object" && !Array.isArray(row),
    )
  )
    throw new Error("Expected REST records");
  const records = rows as JsonValue[];
  checkTableSize(records);
  // Match the original JSON import's column order, inference and Arrow types.
  return jsonToDataFrame(records, tableId);
}

// JSON import fills missing keys with null. Bound the dense result before
// allocating it, using the importer's own paths for nested objects and arrays.
function checkTableSize(rows: JsonValue[]) {
  const columns = new Set<string>();
  for (const row of rows) {
    for (const key of Object.keys(flattenObject(row))) {
      columns.add(key);
      if (columns.size > 1024 || columns.size * rows.length > 1_000_000)
        throw new Error("REST table too large after flattening");
    }
  }
}
