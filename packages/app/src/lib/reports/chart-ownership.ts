import type { UUID, VisualizationType } from "@dashframe/types";
import { create } from "zustand";
import { chartCreating, type ChartTab, useReportChartTabs } from "./chart-tabs";

/**
 * Who may work on each new chart.
 *
 * A new chart's insight is saved the moment the chart starts, but until the
 * chart reaches the report its tab is all that knows about it — and tabs live
 * in session storage, which goes when the browser closes or the app quits.
 * So every new chart also has an entry in local storage, under its own key,
 * naming the page that owns it. Each page (one document: a reload or a
 * duplicated browser tab is a new page) holds a Web Lock named after its id
 * for as long as it is open.
 *
 * Exactly one page owns a new chart, and only that page shows it, changes it,
 * lands it or discards it. A page owns the charts it starts. It takes over a
 * chart — the ones its session storage restored, or those of a report it opens
 * — only when the owner no longer holds its lock, and it never acts on a tab
 * it has not taken. Takeovers run one at a time under one lock; an entry is
 * otherwise written only by its owner, so pages never overwrite each other.
 *
 * Without Web Locks a live page could not be told from a closed one: tabs are
 * trusted as this session stored them, and nothing is taken over.
 */

interface ChartEntry {
  owner: string;
  /** The project, and hosted account, the chart was started in. */
  scope: string;
  reportId: string;
  insightId: string;
  creating?: true;
  closing?: true;
  chartType?: VisualizationType;
}

const ENTRY_PREFIX = "dashframe:new-chart:";
const TAKEOVER_LOCK = "dashframe:new-chart-takeover";
const pageLock = (pageId: string) => `dashframe:page:${pageId}`;

interface ChartOwnershipState {
  /**
   * `pending` until the page knows how it tracks ownership; `ledger` once it
   * holds its lock; `session` where there are no Web Locks.
   */
  mode: "pending" | "ledger" | "session";
  pageId: string | null;
  /**
   * The new charts this page owns, with the scope each was started in
   * (`null` when it was not known: such a chart is not recorded, so it is
   * not recovered either).
   */
  owned: ReadonlyMap<string, string | null>;
  /** Settles once the page's lock is held and its restored tabs are checked. */
  ready: Promise<void> | null;
}

export const useChartOwnership = create<ChartOwnershipState>()(() => ({
  mode: "pending",
  pageId: null,
  owned: new Map(),
  ready: null,
}));

function webLocks(): LockManager | undefined {
  if (typeof navigator === "undefined") return undefined;
  return (navigator as Navigator & { locks?: LockManager }).locks;
}

/** This page works on the new chart `tabId`. */
export function ownsChart(
  state: Pick<ChartOwnershipState, "mode" | "owned">,
  tabId: string,
): boolean {
  return state.mode === "session" || state.owned.has(tabId);
}

function readRaw(tabId: string): string | null {
  try {
    return window.localStorage.getItem(ENTRY_PREFIX + tabId);
  } catch {
    return null;
  }
}

function readEntry(tabId: string): ChartEntry | null {
  try {
    const raw = readRaw(tabId);
    const entry = raw ? (JSON.parse(raw) as Partial<ChartEntry>) : null;
    return entry?.owner && entry.reportId && entry.insightId
      ? (entry as ChartEntry)
      : null;
  } catch {
    return null;
  }
}

function entryIds(): string[] {
  try {
    const ids: string[] = [];
    for (let index = 0; index < window.localStorage.length; index++) {
      const key = window.localStorage.key(index);
      if (key?.startsWith(ENTRY_PREFIX))
        ids.push(key.slice(ENTRY_PREFIX.length));
    }
    return ids;
  } catch {
    return [];
  }
}

function writeEntry(tabId: string, entry: ChartEntry): void {
  try {
    window.localStorage.setItem(ENTRY_PREFIX + tabId, JSON.stringify(entry));
  } catch {
    /* best-effort: this session's tab still holds the chart */
  }
}

function removeEntry(tabId: string): void {
  try {
    window.localStorage.removeItem(ENTRY_PREFIX + tabId);
  } catch {
    /* best-effort */
  }
}

function tabOf(tabId: string, entry: ChartEntry): ChartTab {
  const { insightId, creating, closing, chartType } = entry;
  return {
    id: tabId,
    insightId,
    ...(creating && { creating }),
    ...(closing && { closing }),
    ...(chartType && { chartType }),
  };
}

function entryOf(
  tab: ChartTab,
  owner: string,
  reportId: string,
  scope: string,
): ChartEntry | null {
  if (tab.insightId === undefined) return null;
  const { id: _id, insightId, ...flags } = tab;
  return { owner, scope, reportId, insightId, ...flags };
}

function own(tabId: string, scope: string | null) {
  useChartOwnership.setState((state) => {
    const owned = new Map(state.owned);
    owned.set(tabId, scope);
    return { owned };
  });
}

function disown(tabId: string) {
  useChartOwnership.setState((state) => {
    const owned = new Map(state.owned);
    owned.delete(tabId);
    return { owned };
  });
}

/** Writes `entry` over the chart's entry if it changed and is still its owner's. */
function rewriteEntry(tabId: string, entry: ChartEntry) {
  if (readRaw(tabId) === JSON.stringify(entry)) return;
  // Taken over by another page, or never recorded: not this page's to write.
  if (readEntry(tabId)?.owner !== entry.owner) return;
  writeEntry(tabId, entry);
}

/**
 * Keeps this page's entries in step with its tabs: rewrites an entry when its
 * tab changes and removes it once the tab is no longer a new chart (landed,
 * closed or dropped). Only entries this page still owns are touched.
 */
function syncEntries(tabsByReport: Record<string, ChartTab[]>) {
  const { mode, pageId, owned } = useChartOwnership.getState();
  if (mode !== "ledger" || !pageId) return;
  const live = new Set<string>();
  for (const [reportId, tabs] of Object.entries(tabsByReport)) {
    for (const tab of tabs) {
      if (tab.insightId === undefined || !owned.has(tab.id)) continue;
      live.add(tab.id);
      const scope = owned.get(tab.id);
      const entry = scope && entryOf(tab, pageId, reportId, scope);
      if (entry) rewriteEntry(tab.id, entry);
    }
  }
  releaseSettled(owned, live, pageId);
}

/** Lets go of the owned charts that are no longer new charts here. */
function releaseSettled(
  owned: ReadonlyMap<string, string | null>,
  live: ReadonlySet<string>,
  pageId: string,
) {
  for (const tabId of owned.keys()) {
    if (live.has(tabId)) continue;
    if (readEntry(tabId)?.owner === pageId) removeEntry(tabId);
    disown(tabId);
  }
}

useReportChartTabs.subscribe((state, previous) => {
  if (state.tabsByReport !== previous.tabsByReport)
    syncEntries(state.tabsByReport);
});

async function heldPageLocks(locks: LockManager): Promise<Set<string>> {
  const { held = [] } = await locks.query();
  return new Set(held.flatMap((lock) => (lock.name ? [lock.name] : [])));
}

/** Makes `entry` this page's: its entry, its tab and its ownership. */
function takeOver(tabId: string, entry: ChartEntry, pageId: string) {
  const mine = { ...entry, owner: pageId };
  writeEntry(tabId, mine);
  own(tabId, entry.scope);
  useReportChartTabs.getState().adopt(entry.reportId, tabOf(tabId, mine));
}

/**
 * Settles the new charts session storage restored into this page. Each is
 * this page's only if no open page owns it; one another page owns — a
 * duplicated browser tab's, or one taken over while this session was away —
 * leaves this page as a saved chart's tab would: shown only if a chart with
 * its id exists. A tab with no entry has landed or been discarded elsewhere.
 */
async function checkRestoredCharts(locks: LockManager, pageId: string) {
  await locks.request(TAKEOVER_LOCK, async () => {
    const live = await heldPageLocks(locks);
    const store = useReportChartTabs.getState();
    for (const [reportId, tabs] of Object.entries(store.tabsByReport)) {
      for (const tab of tabs) {
        if (tab.insightId === undefined) continue;
        const entry = readEntry(tab.id);
        if (
          entry &&
          entry.reportId === reportId &&
          !live.has(pageLock(entry.owner))
        )
          takeOver(tab.id, entry, pageId);
        else store.adopt(reportId, { id: tab.id });
      }
    }
  });
}

async function startPage(locks: LockManager): Promise<void> {
  const pageId = crypto.randomUUID();
  // Held, not merely requested, before any other page can be told it is
  // open; and the id is this document's alone, so the request never waits.
  await new Promise<void>((granted, failed) => {
    locks
      .request(pageLock(pageId), () => {
        granted();
        return new Promise<never>(() => {});
      })
      .catch(failed);
  });
  useChartOwnership.setState({ pageId, mode: "ledger" });
  await checkRestoredCharts(locks, pageId);
}

/** Starts this page's ownership once; settles when it is ready. */
export function chartOwnershipReady(): Promise<void> {
  const state = useChartOwnership.getState();
  if (state.ready) return state.ready;
  const locks = typeof window === "undefined" ? undefined : webLocks();
  const ready = locks
    ? startPage(locks).catch((error: unknown) => {
        console.error("Couldn't take ownership of new charts", error);
        useChartOwnership.setState({ mode: "session" });
      })
    : Promise.resolve();
  if (!locks) useChartOwnership.setState({ mode: "session" });
  useChartOwnership.setState({ ready });
  return ready;
}

if (typeof window !== "undefined") void chartOwnershipReady();

/**
 * Takes over the report's new charts left by pages that have closed, if
 * `isCurrent` still holds once the takeover lock is held — the page may have
 * moved to another report, project or account meanwhile.
 */
export async function recoverUnfinishedCharts(
  reportId: string,
  scope: string,
  isCurrent: () => boolean,
): Promise<void> {
  await chartOwnershipReady();
  const { mode, pageId } = useChartOwnership.getState();
  const locks = webLocks();
  if (mode !== "ledger" || !pageId || !locks || !isCurrent()) return;
  await locks.request(TAKEOVER_LOCK, async () => {
    const live = await heldPageLocks(locks);
    if (!isCurrent()) return;
    for (const tabId of entryIds()) {
      const entry = readEntry(tabId);
      if (
        entry &&
        entry.reportId === reportId &&
        entry.scope === scope &&
        entry.owner !== pageId &&
        !live.has(pageLock(entry.owner))
      )
        takeOver(tabId, entry, pageId);
    }
  });
}

/**
 * Starts a new chart as a tab of the report, owned by this page; the tab's
 * id, for the report's URL, or `null` when its insight could not be created
 * (already reported). Its entry is written before `createInsight` sends
 * anything, so a page closed in between leaves a chart to take over, never an
 * insight nothing points at; and the tab is stored before the report opens on
 * it, since a link to a chart the report does not know opens the report
 * instead. The report marks it created once the insight is listed.
 */
export async function startNewChartTab(
  reportId: string,
  scope: string | null,
  createInsight: (insightId: UUID) => Promise<unknown>,
): Promise<string | null> {
  await chartOwnershipReady();
  const insightId = crypto.randomUUID() as UUID;
  const tabId = crypto.randomUUID();
  const tab: ChartTab = { id: tabId, insightId, creating: true };
  const { pageId } = useChartOwnership.getState();
  const entry = pageId && scope && entryOf(tab, pageId, reportId, scope);
  if (entry) writeEntry(tabId, entry);
  own(tabId, scope);
  const tabs = useReportChartTabs.getState();
  tabs.open(reportId, tab);
  chartCreating.start(tabId);
  if (await createInsight(insightId)) return tabId;
  chartCreating.finish(tabId);
  tabs.close(reportId, tabId);
  return null;
}
