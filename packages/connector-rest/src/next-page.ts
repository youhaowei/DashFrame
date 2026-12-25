import type { RestResponse } from "./types.js";
import { resolveUrl } from "./endpoint.js";
import { valueAt } from "./records.js";

/** Where APIs commonly put the address of the next page. */
const NEXT_PATHS = [
  ["next"],
  ["links", "next"],
  ["links", "next", "href"],
  ["_links", "next", "href"],
  ["info", "next"],
  ["meta", "next"],
  ["@odata.nextLink"],
];

/**
 * Splits a `Link` header on the commas between entries. A comma inside `<...>`
 * belongs to the address.
 */
function splitLinkEntries(header: string): string[] {
  const entries: string[] = [];
  let inside = false;
  let start = 0;
  for (let i = 0; i < header.length; i++) {
    if (header[i] === "<") inside = true;
    else if (header[i] === ">") inside = false;
    else if (header[i] === "," && !inside) {
      entries.push(header.slice(start, i));
      start = i + 1;
    }
  }
  entries.push(header.slice(start));
  return entries;
}

function linkHeaderNext(header: string): string | undefined {
  for (const entry of splitLinkEntries(header)) {
    const open = entry.indexOf("<");
    const close = entry.indexOf(">", open + 1);
    if (open === -1 || close === -1) continue;
    // `rel` holds space-separated words, so `nextpage` is not `next`.
    const rel = /;\s*rel\s*=\s*(?:"([^"]*)"|([^\s;,]+))/i.exec(
      entry.slice(close + 1),
    );
    const words = (rel?.[1] ?? rel?.[2] ?? "").toLowerCase().split(/\s+/);
    if (words.includes("next")) return entry.slice(open + 1, close);
  }
  return undefined;
}

function bodyNext(data: unknown, path: readonly string[]): string | undefined {
  // The link sits at the root or beside the list, so try each parent of it.
  for (let depth = Math.max(0, path.length - 1); depth >= 0; depth--) {
    const parent = path.slice(0, depth);
    for (const candidate of NEXT_PATHS) {
      const value = valueAt(data, [...parent, ...candidate]);
      // Anything else, such as a bare cursor, is not an address.
      if (
        typeof value === "string" &&
        /^(?:https?:\/\/|\.{0,2}\/|\?)/i.test(value)
      )
        return value;
    }
  }
  return undefined;
}

/** The next page an API itself points to, or nothing on the last page. */
export function nextPage(
  response: RestResponse,
  data: unknown,
  path: readonly string[],
  current: URL,
): URL | undefined {
  const raw =
    (response.link && linkHeaderNext(response.link)) || bodyNext(data, path);
  if (!raw) return undefined;
  const next = resolveUrl(raw, current);
  // Servers behind a proxy often write http links to their own https address.
  if (current.protocol === "https:" && next.host === current.host)
    next.protocol = "https:";
  return next;
}
