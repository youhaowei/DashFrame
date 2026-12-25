// Host only: the one place that opens a connection to an address someone typed.
import { get as httpGet, type IncomingMessage } from "node:http";
import { get as httpsGet } from "node:https";
import { isIP } from "node:net";
import { checkedAddress } from "./checked-address.js";
import { restFailure } from "./failures.js";
import { PrivateAddressError } from "./private-host.js";
import type { RestRequest } from "./types.js";

export async function openChecked(
  url: URL,
  allowed: ReadonlySet<string>,
  signal: AbortSignal,
): Promise<IncomingMessage> {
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
        // Some public APIs, GitHub's among them, refuse a missing user agent.
        headers: {
          host: url.host,
          accept: "application/json",
          "user-agent": "DashFrame",
        },
        ...(tls && !isIP(host) ? { servername: host } : {}),
        signal,
        agent: false,
      },
      resolve,
    ).on("error", reject);
  });
}

export async function readBody(
  response: IncomingMessage,
  maxBytes: number,
): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of response) {
    bytes += chunk.length;
    if (bytes > maxBytes) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Every hop resolves the host once, refuses it if any answer is not a public
 * address, and connects to the address it checked. The operator's private
 * exceptions (`DASHFRAME_REST_ALLOWED_HOSTS`) do not apply here: they are for
 * embeds the operator configured, not for whatever a person types.
 */
export const requestPublic: RestRequest = async (url, { signal, maxBytes }) => {
  let response: IncomingMessage;
  try {
    response = await openChecked(url, new Set(), signal);
  } catch (error) {
    if (error instanceof PrivateAddressError)
      throw restFailure("REST_ADDRESS_PRIVATE", error);
    throw error;
  }
  try {
    const status = response.statusCode ?? 0;
    const { location, link } = response.headers;
    // Only a successful answer is worth reading.
    const body =
      status === 200 ? await readBody(response, maxBytes) : Buffer.alloc(0);
    if (!body) throw restFailure("REST_TOO_LARGE");
    return {
      status,
      location,
      link: Array.isArray(link) ? link.join(", ") : link,
      body,
    };
  } finally {
    response.destroy();
  }
};
