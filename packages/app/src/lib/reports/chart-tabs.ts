import type {
  Command,
  Dashboard,
  DashboardItem,
  Insight,
  UUID,
  Visualization,
  VisualizationType,
} from "@dashframe/types";
import { cmd, fieldEncoding, metricEncoding } from "@dashframe/types";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

/**
 * A chart open as a tab in a report. A saved chart's id is its
 * visualization's. A new chart has no visualization yet: it carries the
 * insight it is being built on, and its id becomes the visualization's when
 * its tile lands on the report — so the URL never changes under it.
 */
export interface ChartTab {
  id: string;
  /** Set while the chart is new and not on the report yet. */
  insightId?: string;
  /**
   * The new chart's insight is being created. The record is stored before the
   * create is sent, so a reload mid-create leaves a tab to reconcile rather
   * than an insight nothing points at.
   */
  creating?: true;
  /**
   * Closed, but a new chart's insight is not settled yet: its landing is in
   * flight, or its discard has not succeeded. Hidden from the strip; the
   * report finishes the close (see `reconcileNewChartTab`).
   */
  closing?: true;
  /**
   * The chart type a picked suggestion plots, which the new chart lands as
   * (a bar when absent). Kept with the tab so a reload between the pick and
   * the landing keeps it.
   */
  chartType?: VisualizationType;
}

interface ReportChartTabsState {
  tabsByReport: Record<string, ChartTab[]>;
  open: (reportId: string, tab: ChartTab) => void;
  /** Takes the tab off the strip for good. */
  close: (reportId: string, tabId: string) => void;
  /** Its insight exists now. */
  created: (reportId: string, tabId: string) => void;
  /** The chart type a new chart lands as; `undefined` clears it. */
  setChartType: (
    reportId: string,
    tabId: string,
    chartType: VisualizationType | undefined,
  ) => void;
  /** Starts (or, after a failed discard, cancels) closing a new chart. */
  setClosing: (reportId: string, tabId: string, closing: boolean) => void;
  /**
   * The new chart's tile is on the report; the tab is a saved chart now — or,
   * when it was closed while landing, the close is done.
   */
  land: (reportId: string, tabId: string) => void;
}

const safeSessionStorage = {
  getItem: (name: string): string | null => {
    if (typeof window === "undefined") return null;
    try {
      return window.sessionStorage.getItem(name);
    } catch {
      return null;
    }
  },
  setItem: (name: string, value: string): void => {
    if (typeof window === "undefined") return;
    try {
      window.sessionStorage.setItem(name, value);
    } catch {
      /* best-effort */
    }
  },
  removeItem: (name: string): void => {
    if (typeof window === "undefined") return;
    try {
      window.sessionStorage.removeItem(name);
    } catch {
      /* best-effort */
    }
  },
};

function withoutFlag(tab: ChartTab, flag: "creating" | "closing"): ChartTab {
  const { [flag]: _dropped, ...rest } = tab;
  return rest;
}

/**
 * The charts open in each report, for this browser session. Closing a tab
 * only takes it off the strip. Kept in session storage so a reload keeps the
 * tabs while a fresh session opens each report on its own — except for new
 * charts with no tile yet, which a later session takes over (see
 * `recoverUnfinishedCharts`).
 */
export const useReportChartTabs = create<ReportChartTabsState>()(
  persist(
    (set) => {
      const update = (
        reportId: string,
        change: (tabs: ChartTab[]) => ChartTab[],
      ) =>
        set((state) => ({
          tabsByReport: {
            ...state.tabsByReport,
            [reportId]: change(state.tabsByReport[reportId] ?? []),
          },
        }));
      return {
        tabsByReport: {},
        open: (reportId, tab) =>
          set((state) => {
            const current = state.tabsByReport[reportId] ?? [];
            if (current.some((open) => open.id === tab.id)) return state;
            return {
              tabsByReport: {
                ...state.tabsByReport,
                [reportId]: [...current, tab],
              },
            };
          }),
        close: (reportId, tabId) =>
          update(reportId, (tabs) => tabs.filter((tab) => tab.id !== tabId)),
        created: (reportId, tabId) =>
          update(reportId, (tabs) =>
            tabs.map((tab) =>
              tab.id === tabId ? withoutFlag(tab, "creating") : tab,
            ),
          ),
        setChartType: (reportId, tabId, chartType) =>
          update(reportId, (tabs) =>
            tabs.map((tab) => {
              if (tab.id !== tabId || tab.insightId === undefined) return tab;
              if (chartType) return { ...tab, chartType };
              const { chartType: _cleared, ...rest } = tab;
              return rest;
            }),
          ),
        setClosing: (reportId, tabId, closing) =>
          update(reportId, (tabs) =>
            tabs.map((tab) => {
              // Only a new chart has an insight to settle before it goes.
              if (tab.id !== tabId || tab.insightId === undefined) return tab;
              return closing
                ? { ...tab, closing: true as const }
                : withoutFlag(tab, "closing");
            }),
          ),
        land: (reportId, tabId) =>
          update(reportId, (tabs) =>
            tabs.flatMap((tab) => {
              if (tab.id !== tabId) return [tab];
              return tab.closing ? [] : [{ id: tab.id }];
            }),
          ),
      };
    },
    {
      name: "dashframe:report-chart-tabs",
      storage: createJSONStorage(() => safeSessionStorage),
    },
  ),
);

/**
 * New charts outlive the session that started them. Their insight is saved
 * the moment they start, but the tab is the only thing that knows about it
 * until the chart reaches the report — and session storage goes when the
 * browser closes or the app quits. So each page also writes its new charts to
 * a ledger in local storage, under a page id kept for the browser tab's life
 * (it survives a reload). A page holds a Web Lock named after its id while it
 * is open; a report opened later takes over the new charts whose page no
 * longer holds its lock — a session that ended — and never those of a page
 * still open in another tab or window. Report ids are unique across projects,
 * so a project only ever takes over its own reports' charts.
 */
interface UnfinishedChart {
  owner: string;
  insightId: string;
  creating?: true;
  closing?: true;
  chartType?: VisualizationType;
}

type UnfinishedLedger = Record<string, Record<string, UnfinishedChart>>;

const LEDGER_KEY = "dashframe:unfinished-charts";
const PAGE_KEY = "dashframe:chart-tabs-page";
const TAKEOVER_LOCK = "dashframe:unfinished-charts";
const pageLock = (pageId: string) => `dashframe:chart-tabs-page:${pageId}`;

function webLocks(): LockManager | undefined {
  if (typeof navigator === "undefined") return undefined;
  return (navigator as Navigator & { locks?: LockManager }).locks;
}

const heldPages = new Set<string>();

/** This page's id, holding its lock while the page is open. */
function currentPage(): string | null {
  if (typeof window === "undefined") return null;
  let pageId = safeSessionStorage.getItem(PAGE_KEY);
  if (!pageId) {
    pageId = crypto.randomUUID();
    safeSessionStorage.setItem(PAGE_KEY, pageId);
    // Unwritable session storage would give every write a new id.
    if (safeSessionStorage.getItem(PAGE_KEY) !== pageId) return null;
  }
  const locks = webLocks();
  if (locks && !heldPages.has(pageId)) {
    heldPages.add(pageId);
    locks
      .request(pageLock(pageId), () => new Promise<never>(() => {}))
      .catch(() => heldPages.delete(pageId));
  }
  return pageId;
}

function readLedger(): UnfinishedLedger {
  try {
    const raw = window.localStorage.getItem(LEDGER_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object"
      ? (parsed as UnfinishedLedger)
      : {};
  } catch {
    return {};
  }
}

function writeLedger(ledger: UnfinishedLedger): void {
  try {
    window.localStorage.setItem(LEDGER_KEY, JSON.stringify(ledger));
  } catch {
    /* best-effort: the session's own tabs still hold the chart */
  }
}

/** The ledger with every report's entries except `pageId`'s. */
function othersEntries(
  ledger: UnfinishedLedger,
  pageId: string,
): UnfinishedLedger {
  const kept: UnfinishedLedger = {};
  for (const [reportId, charts] of Object.entries(ledger)) {
    const others = Object.entries(charts).filter(
      ([, chart]) => chart.owner !== pageId,
    );
    if (others.length > 0) kept[reportId] = Object.fromEntries(others);
  }
  return kept;
}

/** A report's new-chart tabs, as this page's ledger entries. */
function entriesOf(
  tabs: readonly ChartTab[],
  owner: string,
): Record<string, UnfinishedChart> {
  return Object.fromEntries(
    tabs.flatMap((tab) => {
      const { id, insightId, ...flags } = tab;
      return insightId === undefined
        ? []
        : [[id, { owner, insightId, ...flags }]];
    }),
  );
}

/** Rewrites this page's ledger entries from its tabs. */
function recordUnfinishedCharts(tabsByReport: Record<string, ChartTab[]>) {
  const pageId = currentPage();
  if (!pageId) return;
  const before = readLedger();
  const ledger = othersEntries(before, pageId);
  for (const [reportId, tabs] of Object.entries(tabsByReport)) {
    const mine = entriesOf(tabs, pageId);
    if (Object.keys(mine).length > 0)
      ledger[reportId] = { ...ledger[reportId], ...mine };
  }
  if (JSON.stringify(ledger) !== JSON.stringify(before)) writeLedger(ledger);
}

useReportChartTabs.subscribe((state, previous) => {
  if (state.tabsByReport !== previous.tabsByReport)
    recordUnfinishedCharts(state.tabsByReport);
});

/**
 * Opens, as tabs of this page, the report's new charts left by a session that
 * ended. They are reconciled like any new chart's tab: a create that never
 * landed is dropped, a close that never finished is discarded. Without Web
 * Locks nothing is taken over, since a live page could not be told apart.
 */
export async function recoverUnfinishedCharts(reportId: string): Promise<void> {
  const locks = webLocks();
  const pageId = currentPage();
  if (!locks || !pageId) return;
  await locks.request(TAKEOVER_LOCK, async () => {
    const { held = [] } = await locks.query();
    const live = new Set(held.map((lock) => lock.name));
    const charts = readLedger()[reportId] ?? {};
    const store = useReportChartTabs.getState();
    for (const [tabId, chart] of Object.entries(charts)) {
      if (chart.owner === pageId || live.has(pageLock(chart.owner))) continue;
      // Writes the entry back as this page's, inside the takeover lock.
      const { owner: _owner, ...tab } = chart;
      store.open(reportId, { id: tabId, ...tab });
    }
  });
}

/**
 * The tabs a report shows. The chart in the URL is always open. A saved chart
 * that no longer exists drops out once the charts have loaded (`chartIds` is
 * `null` until then); a new chart stays until it lands or is closed. A closed
 * new chart whose close is still settling is not shown.
 */
export function resolveChartTabs(
  stored: readonly ChartTab[],
  urlChartId: string | null,
  chartIds: ReadonlySet<string> | null,
): ChartTab[] {
  const tabs = stored.flatMap((tab): ChartTab[] => {
    // Closed: the report is only settling what the new chart left behind.
    if (tab.closing) return [];
    // A new chart whose chart exists already landed — the page reloaded
    // before the tab heard back. It is a saved chart now.
    if (tab.insightId !== undefined)
      return chartIds?.has(tab.id) ? [{ id: tab.id }] : [tab];
    return !chartIds || chartIds.has(tab.id) ? [tab] : [];
  });
  if (
    urlChartId &&
    !stored.some((tab) => tab.id === urlChartId) &&
    chartIds?.has(urlChartId)
  ) {
    tabs.push({ id: urlChartId });
  }
  return tabs;
}

/**
 * New charts with a write in flight from this page: their insight being
 * created, or their chart and tile landing. Nothing decides a new chart's fate
 * while one is pending — a discard could run before the landing commits and
 * take the landed chart with it. Kept in memory: after a reload nothing is in
 * flight here, and the report reconciles from what the server has.
 */
interface ChartWritesState {
  creating: ReadonlySet<string>;
  landing: ReadonlySet<string>;
}

export const useChartWrites = create<ChartWritesState>()(() => ({
  creating: new Set(),
  landing: new Set(),
}));

function trackWrite(kind: keyof ChartWritesState) {
  const change = (tabId: string, pending: boolean) =>
    useChartWrites.setState((state) => {
      const next = new Set(state[kind]);
      if (pending) next.add(tabId);
      else next.delete(tabId);
      return { [kind]: next };
    });
  return {
    start: (tabId: string) => change(tabId, true),
    finish: (tabId: string) => change(tabId, false),
    isPending: (tabId: string) => useChartWrites.getState()[kind].has(tabId),
  };
}

export const chartCreating = trackWrite("creating");
export const chartLanding = trackWrite("landing");

/**
 * New charts whose insight is being discarded. Module-level so leaving and
 * reopening the report mid-discard does not send the delete twice.
 */
export const chartDiscards = new Set<string>();

/**
 * Starts a new chart as a tab of the report; the tab's id, for the report's
 * URL, or `null` when its insight could not be created (already reported).
 * The tab is recorded before `createInsight` sends anything, so a reload in
 * between leaves a tab for the report to reconcile, never an insight nothing
 * points at; and it is stored before the report opens on it, since a link to
 * a chart the report does not know opens the report instead. The report marks
 * it created once the insight is listed.
 */
export async function startNewChartTab(
  reportId: string,
  createInsight: (insightId: UUID) => Promise<unknown>,
): Promise<string | null> {
  const insightId = crypto.randomUUID() as UUID;
  const tabId = crypto.randomUUID();
  const tabs = useReportChartTabs.getState();
  tabs.open(reportId, { id: tabId, insightId, creating: true });
  chartCreating.start(tabId);
  if (await createInsight(insightId)) return tabId;
  chartCreating.finish(tabId);
  tabs.close(reportId, tabId);
  return null;
}

export type NewChartTabStep =
  /** Wait: a write is in flight, or the data to decide on has not loaded. */
  | "wait"
  /** Its insight exists: the tab can show it. */
  | "created"
  /** Its chart is on the report: it is a saved chart now. */
  | "landed"
  /** Drop the record: nothing of the new chart is left to discard. */
  | "remove"
  /** Discard the insight, then drop the record. */
  | "discard";

/**
 * What to do next with a new chart's tab, from what the server has. Never
 * decides from a list that has not loaded (`null`): an empty list before the
 * load would read a landed chart as unlanded, and discard it.
 */
export function reconcileNewChartTab(
  tab: ChartTab,
  context: {
    insightIds: ReadonlySet<string> | null;
    visualizations: readonly { id: string; insightId: string }[] | null;
    creating: boolean;
    landing: boolean;
  },
): NewChartTabStep {
  const { insightIds, visualizations } = context;
  if (tab.insightId === undefined) return "wait";
  if (tab.creating) {
    if (insightIds?.has(tab.insightId)) return "created";
    if (context.creating || !insightIds) return "wait";
    // The create never reached the server: there is nothing to discard.
    return "remove";
  }
  if (context.landing || !visualizations || !insightIds) return "wait";
  // Its insight is gone (deleted elsewhere): nothing is left to discard.
  if (!insightIds.has(tab.insightId)) return tab.closing ? "remove" : "wait";
  // Any chart on the insight means it is not the tab's alone any more.
  const hasChart = visualizations.some(
    (visualization) => visualization.insightId === tab.insightId,
  );
  if (tab.closing) return hasChart ? "remove" : "discard";
  return visualizations.some((visualization) => visualization.id === tab.id)
    ? "landed"
    : "wait";
}

/**
 * Which tab is open after closing `closingId`: the same one when another tab
 * closed, otherwise its right-hand neighbour, else its left, else the report
 * (`null`).
 */
export function tabAfterClose(
  tabs: readonly ChartTab[],
  closingId: string,
  activeId: string | null,
): string | null {
  if (closingId !== activeId) return activeId;
  const index = tabs.findIndex((tab) => tab.id === closingId);
  if (index === -1) return null;
  return tabs[index + 1]?.id ?? tabs[index - 1]?.id ?? null;
}

/**
 * A new chart goes on the report once it has something to plot: a field to
 * split by and a metric to measure. Before that it stays in its tab, so a
 * report never holds an empty tile.
 */
export function isReadyToLand(
  insight: Pick<Insight, "selectedFields" | "metrics">,
): boolean {
  return (
    insight.selectedFields.length > 0 && (insight.metrics ?? []).length > 0
  );
}

/** The item is a tile of this chart. */
function isTileOf(item: DashboardItem, visualizationId: string): boolean {
  return (
    item.type === "visualization" && item.visualizationId === visualizationId
  );
}

/** How many reports place this chart. */
export function countReportsUsingChart(
  reports: readonly Pick<Dashboard, "items">[],
  visualizationId: string,
): number {
  return reports.filter((report) =>
    report.items.some((item) => isTileOf(item, visualizationId)),
  ).length;
}

export function reportsUsingChartLabel(count: number): string {
  return `Used in ${count} report${count === 1 ? "" : "s"}`;
}

type ChartRef = Pick<Visualization, "id" | "insightId">;

/**
 * A chart's insight goes with it only when the chart is all that is built on
 * it: no other chart plots it and no other insight reads from it. An insight
 * that is not listed is not deleted either; it may already be gone.
 */
function chartOwnsInsight(
  chart: ChartRef,
  visualizations: readonly ChartRef[],
  insights: readonly Pick<Insight, "id" | "source">[],
): boolean {
  return (
    insights.some((insight) => insight.id === chart.insightId) &&
    !visualizations.some(
      (other) => other.id !== chart.id && other.insightId === chart.insightId,
    ) &&
    !insights.some(
      (other) =>
        other.id !== chart.insightId &&
        other.source.sourceType === "insight" &&
        other.source.sourceId === chart.insightId,
    )
  );
}

export interface ChartDeletion {
  /** The chart, then its insight if nothing else is built on it. */
  commands: Command[];
  /** How many reports lose a tile. */
  reportCount: number;
  /** The report the chart is open in is one of them. */
  onThisReport: boolean;
  /** Nothing else is built on the chart's insight, so it is deleted too. */
  deletesInsight: boolean;
}

/**
 * Deletes a saved chart, and its insight when nothing else is built on it.
 *
 * The lists passed in only word the confirm dialog. What is removed is decided
 * on the server when the batch commits: deleting the chart takes its tiles off
 * every report, and the insight goes only if it is still unused then, so a
 * chart saved on it in the meantime is not deleted with it.
 */
export function planChartDeletion(input: {
  chart: ChartRef;
  /** The report the chart is open in. */
  reportId: string;
  /** Every report. */
  reports: readonly Pick<Dashboard, "id" | "items">[];
  visualizations: readonly ChartRef[];
  insights: readonly Pick<Insight, "id" | "source">[];
}): ChartDeletion {
  const { chart } = input;
  const reportIds = input.reports
    .filter((report) => report.items.some((item) => isTileOf(item, chart.id)))
    .map((report) => report.id);
  const deletesInsight = chartOwnsInsight(
    chart,
    input.visualizations,
    input.insights,
  );
  return {
    commands: [
      cmd("DeleteNode", { id: chart.id }),
      ...(deletesInsight
        ? [cmd("DeleteNode", { id: chart.insightId, ifUnused: true })]
        : []),
    ],
    reportCount: reportIds.length,
    onThisReport: reportIds.includes(input.reportId),
    deletesInsight,
  };
}

/** What confirming a chart's deletion removes, for the confirm dialog. */
export function deleteChartDescription(
  name: string,
  deletion: Pick<
    ChartDeletion,
    "reportCount" | "onThisReport" | "deletesInsight"
  >,
): string {
  const { reportCount, onThisReport } = deletion;
  const sentences = [`Are you sure you want to delete "${name}"?`];
  if (reportCount === 1 && onThisReport) {
    sentences.push("It will be removed from this report.");
  } else if (onThisReport) {
    sentences.push(
      `It will be removed from ${reportCount} reports, including this one.`,
    );
  } else if (reportCount > 0) {
    sentences.push(
      `It will be removed from ${reportCount} other report${reportCount === 1 ? "" : "s"}.`,
    );
  }
  if (deletion.deletesInsight) {
    sentences.push(
      "Its insight will be deleted with it, unless something else starts using it first.",
    );
  }
  sentences.push("This action cannot be undone.");
  return sentences.join(" ");
}

/**
 * Tab labels, in tab order. Two tabs with the same name are told apart by
 * number: "Untitled chart", "Untitled chart 2".
 */
export function disambiguateLabels(labels: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return labels.map((label) => {
    const count = (seen.get(label) ?? 0) + 1;
    seen.set(label, count);
    return count === 1 ? label : `${label} ${count}`;
  });
}

/** The row just below a report's lowest tile. */
export function reportBottom(items: readonly DashboardItem[]): number {
  return items.reduce((max, item) => Math.max(max, item.y + item.height), 0);
}

/**
 * Lands a new chart: its visualization, plotting the insight's first field
 * against its first metric, and its tile below the report's others — in one
 * batch, so the report never shows a tile without its chart.
 */
export function buildLandChartCommands(input: {
  chartId: string;
  report: Pick<Dashboard, "id" | "items">;
  insight: Pick<Insight, "id" | "selectedFields" | "metrics">;
  name: string;
  chartType?: VisualizationType;
}) {
  const { chartId, report, insight, name } = input;
  const field = insight.selectedFields[0];
  const metric = (insight.metrics ?? [])[0];
  if (!field || !metric) return [];
  const visualizationType = input.chartType ?? "barY";
  const group = fieldEncoding(field);
  const value = metricEncoding(metric.id);
  return [
    cmd("CreateVisualization", {
      id: chartId as UUID,
      name,
      insightId: insight.id,
      visualizationType,
      spec: {},
      // A horizontal bar puts the groups on the vertical axis.
      encoding:
        visualizationType === "barX"
          ? { x: value, y: group }
          : { x: group, y: value },
    }),
    cmd("AddDashboardItem", {
      dashboardId: report.id,
      item: {
        id: crypto.randomUUID() as UUID,
        type: "visualization",
        visualizationId: chartId as UUID,
        x: 0,
        y: reportBottom(report.items),
        width: 6,
        height: 6,
      },
    }),
  ];
}
