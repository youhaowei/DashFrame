import { create } from "zustand";

/**
 * Which new charts this page may work on. A new chart can be open in more
 * than one page of this browser at once: a reload's old page has not gone
 * yet, a duplicated tab copied the session, another tab opened the report
 * and was offered the chart back from the server. Only the page holding the
 * chart's Web Lock shows it or writes to it; another page asking waits in the
 * lock's queue and gets it when the holder closes. The browser releases a
 * closed page's locks itself, so nothing here waits on a timer.
 *
 * Without Web Locks every page works on the charts it has, as before.
 */
interface NewChartLocksState {
  held: ReadonlySet<string>;
}

export const useNewChartLocks = create<NewChartLocksState>()(() => ({
  held: new Set(),
}));

/** Each requested chart: how to let go of its lock, or stop waiting for it. */
const requests = new Map<string, () => void>();

function lockManager(): LockManager | undefined {
  if (typeof navigator === "undefined") return undefined;
  return (navigator as Navigator & { locks?: LockManager }).locks;
}

function setHeld(chartId: string, held: boolean) {
  useNewChartLocks.setState((state) => {
    if (state.held.has(chartId) === held) return state;
    const next = new Set(state.held);
    if (held) next.add(chartId);
    else next.delete(chartId);
    return { held: next };
  });
}

/** Asks for the chart's lock: held now, or once the page holding it closes. */
export function requestChartLock(chartId: string): void {
  if (requests.has(chartId)) return;
  const locks = lockManager();
  if (!locks) {
    requests.set(chartId, () => setHeld(chartId, false));
    setHeld(chartId, true);
    return;
  }
  const abort = new AbortController();
  let release = () => {};
  requests.set(chartId, () => {
    abort.abort();
    release();
  });
  locks
    .request(
      `dashframe:new-chart:${chartId}`,
      { signal: abort.signal },
      () =>
        new Promise<void>((resolve) => {
          release = () => {
            setHeld(chartId, false);
            resolve();
          };
          setHeld(chartId, true);
        }),
    )
    .catch(() => {
      // Stopped waiting: released before it was granted.
    });
}

/** Lets go of the chart's lock, or stops waiting for it. */
export function releaseChartLock(chartId: string): void {
  const release = requests.get(chartId);
  requests.delete(chartId);
  release?.();
}

/** Lets go of every lock, as a closing page does. For tests. */
export function releaseAllChartLocks(): void {
  for (const chartId of Array.from(requests.keys())) releaseChartLock(chartId);
}
