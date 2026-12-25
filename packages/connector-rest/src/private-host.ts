/**
 * SSRF host guard — rejects endpoint hosts that resolve to a private, loopback,
 * link-local, or otherwise non-public address.
 *
 * WHY (guard the sink, not the provenance): a REST endpoint URL is the SSRF
 * vector itself. Whether the URL was authored by a human via the config form or
 * by the assistant, an endpoint pointing at an internal host (cloud metadata at
 * 169.254.169.254, a loopback admin port, an RFC-1918 LAN service) is the same
 * attack surface. The check lives at the connector's fetch sink (and form
 * validation) so every authoring path inherits it — no caller is trusted to have
 * pre-sanitized the host.
 *
 * IMPLEMENTATION: IP classification is delegated to `ipaddr.js`, whose named
 * ranges are battle-tested and auditable — a
 * hand-rolled IPv6 classifier missed the IPv4-mapped hex form (`::ffff:a9fe:a9fe`
 * = 169.254.169.254) that `URL.hostname` normalizes to. For an IPv4-mapped IPv6
 * address we re-classify the embedded IPv4 (so `::ffff:10.0.0.1` is treated as
 * the private 10.0.0.1 it is).
 *
 * SCOPE / LIMITS: this is a SYNCHRONOUS literal-host check. It does NOT resolve
 * DNS. `checked-address.ts` does that at connection time and passes every
 * resolved address through here, so a name that points inside is refused too.
 */

import ipaddr from "ipaddr.js";

export class PrivateAddressError extends Error {
  constructor() {
    super("REST private host or port is not allowed");
  }
}

/**
 * Strip an optional `[...]` bracket wrapper (IPv6 literal hosts in URLs are
 * bracketed, e.g. `http://[::1]/`). `URL.hostname` already removes the brackets,
 * but callers passing a raw host string may include them.
 */
function unbracket(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

/**
 * Strip all trailing dots from a hostname (non-regex, to avoid a backtracking
 * ReDoS lint flag on `\.+$`). `localhost.`, `localhost..` etc. are the same
 * rooted FQDN as `localhost`.
 */
function stripTrailingDots(host: string): string {
  let end = host.length;
  while (end > 0 && host.charCodeAt(end - 1) === 46 /* '.' */) end--;
  return host.slice(0, end);
}

/** Loopback / unspecified hostnames that never address a public host. */
const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "ip6-localhost",
  "ip6-loopback",
]);

/**
 * `unicast` is the only public range. Everything else `ipaddr.js` names is
 * private, reserved, multicast, or a tunnel that can wrap a private address.
 */
function isBlockedRange(addr: ReturnType<typeof ipaddr.parse>): boolean {
  return addr.range() !== "unicast";
}

/** The IPv4 address held in the last 32 bits of an IPv6 address. */
function embeddedIpv4(addr: ipaddr.IPv6): ipaddr.IPv4 {
  return new ipaddr.IPv4(addr.toByteArray().slice(12));
}

/**
 * Classify a parsed IP address as private/internal.
 *
 * For an IPv4-mapped IPv6 address (`::ffff:a.b.c.d`, however `URL` compresses it)
 * we re-classify the embedded IPv4 — `ipaddr.js` reports the wrapper as the
 * generic `ipv4Mapped` range, which would otherwise let a mapped private address
 * through. We also block the deprecated IPv4-compatible form (`::/96`,
 * e.g. `::a00:1`), which `ipaddr.js` reports as `unicast` but still embeds an
 * IPv4 destination.
 */
function isBlockedIp(addr: ReturnType<typeof ipaddr.parse>): boolean {
  if (addr.kind() === "ipv4") return isBlockedRange(addr);
  const v6 = addr as ipaddr.IPv6;
  // NAT64 (64:ff9b::/96) is how an IPv6-only network reaches public IPv4 hosts,
  // so it is judged by the IPv4 address it leads to, like the mapped form.
  if (v6.isIPv4MappedAddress() || v6.range() === "rfc6052")
    return isBlockedRange(embeddedIpv4(v6));
  if (isBlockedRange(v6)) return true;
  // Deprecated IPv4-compatible (::/96, e.g. ::a00:1 = ::10.0.0.1) embeds an IPv4
  // destination but is reported as unicast.
  return (
    v6.parts.slice(0, 6).every((part) => part === 0) &&
    isBlockedRange(embeddedIpv4(v6))
  );
}

/**
 * True if `host` (a URL hostname — IP literal or hostname) addresses a private,
 * loopback, link-local, or reserved destination that must not be reachable from
 * a server-side fetch. Used as the SSRF sink-guard in connector URL validation
 * and at the connector's fetch sink.
 *
 * @param host - A bare hostname or IP literal (e.g. from `new URL(url).hostname`).
 *               IPv6 brackets are tolerated but `URL.hostname` already strips them.
 */
export function isPrivateHost(host: string): boolean {
  // Strip ALL trailing dots: `localhost.` (and the multi-dot `localhost..`,
  // which `new URL()` also accepts) is the same host as `localhost` — a rooted
  // FQDN. Stripping only one dot would let `http://localhost../` slip past the
  // exact-match blocked-hostname set; many resolvers collapse trailing dots and
  // still resolve it to loopback. Also lets a dotted-quad with trailing dots
  // (`127.0.0.1..`) parse as the IP it is.
  const normalized = stripTrailingDots(unbracket(host.trim().toLowerCase()));
  if (normalized.length === 0) return true; // empty host is never a valid public target
  if (BLOCKED_HOSTNAMES.has(normalized)) return true;

  // An IP literal classifies by range; a DNS hostname does not parse as an IP and
  // is treated as public here; `checked-address.ts` checks what it resolves to.
  if (ipaddr.isValid(normalized)) {
    return isBlockedIp(ipaddr.parse(normalized));
  }
  return false;
}
