import type { QueryEngine } from "@dashframe/engine";

/** Loads in progress, per load scope and table name. They never reject. */
const loadsInProgress = new WeakMap<object, Map<string, Promise<unknown>>>();

/**
 * Run `load` unless the engine already holds `name`. A frame id always names
 * the same bytes, so a loaded table never goes stale. Every reader of a frame
 * shares `scope`: later callers wait for the first load, and load the frame
 * themselves only if it failed. Undefined means nothing had to be loaded.
 */
export async function loadTableOnce<T>(
  engine: Pick<QueryEngine, "hasTable">,
  scope: object,
  name: string,
  load: () => Promise<T>,
): Promise<T | undefined> {
  if (engine.hasTable(name)) return undefined;
  const loads = loadsInProgress.get(scope) ?? new Map();
  loadsInProgress.set(scope, loads);
  const pending = loads.get(name);
  if (pending) {
    await pending;
    if (engine.hasTable(name)) return undefined;
  }
  const loading = load();
  const settled = loading
    .catch(() => undefined)
    .then(() => {
      if (loads.get(name) === settled) loads.delete(name);
    });
  loads.set(name, settled);
  return loading;
}
