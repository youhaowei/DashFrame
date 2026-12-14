import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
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

// System lookup cannot be cancelled. Stop waiting at the same deadline as
// the HTTP request, and never dial an address returned after cancellation.
async function resolveAddresses(host: string, signal: AbortSignal) {
  signal.throwIfAborted();
  if (isIP(host)) return [{ address: host }];
  let cancel: () => void;
  const aborted = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
  });
  try {
    return await Promise.race([lookup(host, { all: true }), aborted]);
  } finally {
    signal.removeEventListener("abort", cancel!);
  }
}

export async function checkedAddress(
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
  const addresses = await resolveAddresses(host, signal);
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
  return first.address;
}
