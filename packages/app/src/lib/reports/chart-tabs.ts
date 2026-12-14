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
import { releaseChartLock, requestChartLock } from "./new-chart-locks";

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
   * create is sent, so the report opens on it; a create a reload interrupted
   * is found on the server once it commits (see `newCharts.ts`).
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
 * tabs and their order, while a fresh session opens each report on its own.
 * A new chart with no tile yet is also kept on the server, as its starter's
 * unfinished chart, so it outlives the session; see `reconcileNewChartTab`.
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
 * The tabs a report shows. The chart in the URL is always open. A saved chart
 * that no longer exists drops out once the charts have loaded (`chartIds` is
 * `null` until then); a new chart stays until it lands or is closed, and
 * shows only while `isWorkable` says this page may work on it. A closed new
 * chart whose close is still settling is not shown.
 */
export function resolveChartTabs(
  stored: readonly ChartTab[],
  urlChartId: string | null,
  chartIds: ReadonlySet<string> | null,
  isWorkable: (tab: ChartTab) => boolean,
): ChartTab[] {
  const tabs = stored.flatMap((tab): ChartTab[] => {
    // Closed: the report is only settling what the new chart left behind.
    if (tab.closing) return [];
    if (tab.insightId !== undefined && !isWorkable(tab)) return [];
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
 * `createInsight` creates the insight as the caller's unfinished chart with
 * this tab's id. The tab is stored before the report opens on it, since a
 * link to a chart the report does not know opens the report instead, and its
 * lock is asked for first, so this page is the one working on it. The report
 * marks it created once the server lists it. A create that failed here but
 * committed anyway comes back that way too.
 */
export async function startNewChartTab(
  reportId: string,
  createInsight: (insightId: UUID, chartId: UUID) => Promise<unknown>,
): Promise<string | null> {
  const insightId = crypto.randomUUID() as UUID;
  const tabId = crypto.randomUUID() as UUID;
  const tabs = useReportChartTabs.getState();
  requestChartLock(tabId);
  tabs.open(reportId, { id: tabId, insightId, creating: true });
  chartCreating.start(tabId);
  if (await createInsight(insightId, tabId)) return tabId;
  chartCreating.finish(tabId);
  tabs.close(reportId, tabId);
  releaseChartLock(tabId);
  return null;
}

export type NewChartTabStep =
  /**
   * Wait: a write is in flight, the data to decide on has not loaded, or the
   * chart is not this page's to work on.
   */
  | "wait"
  /** It is the caller's: ask for its lock before showing it. */
  | "lock"
  /** A tab an older version left, not marked as anyone's: try to claim it. */
  | "claim"
  /** Its insight exists: the tab can show it. */
  | "created"
  /** Its chart is on the report: it is a saved chart now. */
  | "landed"
  /** Drop the record: nothing of the new chart is left to discard. */
  | "remove"
  /** Discard the insight, then drop the record. */
  | "discard";

/**
 * What to do next with a new chart's tab, from what the server has. `mine`
 * holds the insights of the caller's unfinished charts on this report: the
 * server marks a new chart's insight as its starter's in the same write that
 * creates it, and clears the mark in the one that lands or discards it. Never
 * decides from a list that has not loaded (`null`): an empty list before the
 * load would read a landed chart as unlanded, and discard it.
 */
export function reconcileNewChartTab(
  tab: ChartTab,
  context: {
    mine: ReadonlySet<string> | null;
    insightIds: ReadonlySet<string> | null;
    visualizations: readonly { id: string }[] | null;
    landing: boolean;
    held: boolean;
  },
): NewChartTabStep {
  const { mine, insightIds, visualizations } = context;
  if (tab.insightId === undefined || !mine) return "wait";
  const isMine = mine.has(tab.insightId);
  // It landed: the page reloaded before the tab heard back, or this is a
  // copy of a page (a duplicated tab) that went on to finish it.
  const landed = !!visualizations?.some(
    (visualization) => visualization.id === tab.id,
  );
  // A create not listed yet may still commit — sent from here, or from a
  // page that has since gone — so it is never taken for a failure here. Only
  // the page that sent it, hearing it fail, drops the tab.
  if (tab.creating) {
    if (isMine) return "created";
    return landed && !context.landing ? "landed" : "wait";
  }
  if (isMine && !context.held) return "lock";
  if (context.landing || !insightIds || !visualizations) return "wait";
  if (landed) return "landed";
  if (isMine) return tab.closing ? "discard" : "wait";
  // Not the caller's unfinished chart (any more): nothing here to discard.
  if (tab.closing || !insightIds.has(tab.insightId)) return "remove";
  return "claim";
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
