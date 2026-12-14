// Server-only, operator-provisioned GETs. No author-provided headers, methods,
// URL templates, credentials or pagination. The ordinary connector has no
// access to this capability (including when hosted).
import { lookup } from "node:dns/promises";
import { get as httpGet, type IncomingMessage } from "node:http";
import { get as httpsGet } from "node:https";
import { isIP } from "node:net";
import type { UUID } from "@dashframe/engine";
import { jsonToDataFrame } from "@dashframe/json";
import { extractRows } from "./connector.js";
import { isPrivateHost } from "./private-host.js";

export function parseAllowedHosts(value = ""): ReadonlySet<string> {
  const hosts = new Set<string>();
  if (!value.trim()) return hosts;
  for (const entry of value.split(",")) {
    const host = entry.trim().toLowerCase();
    const port = host.slice(host.lastIndexOf(":") + 1);
    const url = new URL("https://" + host);
    if (
      !/^[1-9]\d*$/.test(port) ||
      host !== url.hostname + ":" + port ||
      !/^[a-z0-9.:[\]-]+$/.test(host)
    )
      throw new Error("Expected an exact REST host:port");
    hosts.add(host);
  }
  return hosts;
}

function checkAddress(
  host: string,
  port: string,
  allowed: ReadonlySet<string>,
) {
  const key = isIP(host) === 6 ? `[${host}]:${port}` : `${host}:${port}`;
  if (isPrivateHost(host) && !allowed.has(key))
    throw new Error("REST private host or port is not allowed");
}

async function requestPage(
  url: URL,
  allowed: ReadonlySet<string>,
  signal: AbortSignal,
) {
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error("Invalid REST endpoint");
  const tls = url.protocol === "https:";
  const port = url.port || (tls ? "443" : "80");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  checkAddress(host, port, allowed);
  const addresses = isIP(host)
    ? [{ address: host }]
    : await lookup(host, { all: true });
  for (const { address } of addresses) {
    // An arbitrary DNS alias cannot inherit an exception for an IP literal.
    if (
      !isIP(host) &&
      isPrivateHost(address) &&
      !allowed.has(host + ":" + port)
    )
      throw new Error("REST private host or port is not allowed");
    checkAddress(address, port, allowed);
  }
  const first = addresses[0];
  if (!first) throw new Error("No REST address");
  signal.throwIfAborted();
  // Dial the checked IP, never a second DNS lookup. Preserve Host and TLS
  // identity, and don't reuse a pooled socket from another resolution.
  return new Promise<IncomingMessage>((resolve, reject) => {
    const get = tls ? httpsGet : httpGet;
    get(
      {
        hostname: first.address,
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
  // Match the original JSON import's column order, inference and Arrow types.
  return jsonToDataFrame(
    rows as Parameters<typeof jsonToDataFrame>[0],
    tableId,
  );
}
