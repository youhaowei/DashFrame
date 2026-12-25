import { stable, type Json, type ObjectValue } from "./values";

/** A stored value, or undefined where the row has no such key. */
type Part = Json | undefined;

const isObject = (value: Part): value is ObjectValue =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const same = (a: Part, b: Part) => stable(a) === stable(b);

/** The key each entry of a list is known by: its id, or itself for a list of ids. */
function entryKey(entry: Json): string | undefined {
  if (typeof entry === "string") return entry;
  return isObject(entry) && typeof entry.id === "string" ? entry.id : undefined;
}
/** A list as entries by key, or null when its entries have no unique keys. */
function keyed(value: Part): Map<string, Json> | null {
  if (!Array.isArray(value)) return null;
  const entries = new Map<string, Json>();
  for (const entry of value) {
    const key = entryKey(entry);
    if (key === undefined || entries.has(key)) return null;
    entries.set(key, entry);
  }
  return entries;
}

/**
 * Take one publish back out of `current`: what the publish changed (`before`
 * to `after`) returns to `before`, and what changed since stays. Objects merge
 * by key and lists of identified entries merge by id, so a tile added after
 * the publish survives. Where a later edit touched the same value the publish
 * did, `before` wins and `onOverwrite` is told the path of the edit it drops.
 */
export function revertPart(
  before: Part,
  after: Part,
  current: Part,
  path: string[],
  onOverwrite: (path: string[]) => void,
): Part {
  if (same(before, after)) return current;
  if (same(current, after) || same(current, before)) return before;
  if (isObject(before) && isObject(after) && isObject(current)) {
    const out: ObjectValue = {};
    for (const key of new Set([
      ...Object.keys(current),
      ...Object.keys(before),
    ])) {
      const value = revertPart(
        before[key],
        after[key],
        current[key],
        [...path, key],
        onOverwrite,
      );
      if (value !== undefined) out[key] = value;
    }
    return out;
  }
  const lists = [keyed(before), keyed(after), keyed(current)] as const;
  if (lists[0] && lists[1] && lists[2])
    return revertList(lists[0], lists[1], lists[2], path, onOverwrite);
  onOverwrite(path);
  return before;
}

function revertList(
  before: Map<string, Json>,
  after: Map<string, Json>,
  current: Map<string, Json>,
  path: string[],
  onOverwrite: (path: string[]) => void,
): Json[] {
  const kept = new Map<string, Json>();
  for (const [key, entry] of current) {
    const was = before.get(key),
      published = after.get(key);
    if (was === undefined && published !== undefined) {
      if (!same(entry, published)) onOverwrite(path);
      continue;
    }
    const value =
      was === undefined || published === undefined
        ? entry
        : revertPart(was, published, entry, path, onOverwrite);
    kept.set(key, value as Json);
  }
  // The publish may also have reordered the list. Put the old order back
  // unless someone has reordered it since.
  const order = (list: Map<string, Json>, among: Map<string, Json>) =>
    [...list.keys()].filter((key) => among.has(key));
  let keys = [...kept.keys()];
  const shared = order(before, after).filter((key) => kept.has(key));
  const sharedSet = new Map(shared.map((key) => [key, null]));
  if (same(order(kept, sharedSet), order(after, sharedSet))) {
    const next = shared.values();
    keys = keys.map((key) =>
      sharedSet.has(key) ? (next.next().value as string) : key,
    );
  }
  [...before.keys()].forEach((key, index) => {
    if (after.has(key) || current.has(key)) return;
    kept.set(key, before.get(key)!);
    keys.splice(Math.min(index, keys.length), 0, key);
  });
  return keys.map((key) => kept.get(key)!);
}
