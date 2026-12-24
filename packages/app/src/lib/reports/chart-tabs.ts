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
  /** Only supplied by the server snapshot used to render this chart. */
  revision?: number;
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
  /** The chart type a new chart lands as; `undefined` clears it. */
  setChartType: (
    reportId: string,
    tabId: string,
    chartType: VisualizationType | undefined,
  ) => void;
  /** The chart is now saved on the report. */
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

/** The session remembers open tabs, never permission to edit an insight. */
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
        setChartType: (reportId, tabId, chartType) =>
          update(reportId, (tabs) =>
            tabs.map((tab) => {
              if (tab.id !== tabId || tab.insightId === undefined) return tab;
              if (chartType) return { ...tab, chartType };
              const { chartType: _cleared, ...rest } = tab;
              return rest;
            }),
          ),
        land: (reportId, tabId) =>
          update(reportId, (tabs) =>
            tabs.map((tab) => (tab.id === tabId ? { id: tabId } : tab)),
          ),
      };
    },
    {
      name: "dashframe:report-chart-tabs",
      version: 1,
      // Old records were only browser-local guesses. Keep saved tabs, never
      // replay a pending close or send a legacy insight id for deletion.
      migrate: (previous) => {
        const { tabsByReport } = previous as Pick<
          ReportChartTabsState,
          "tabsByReport"
        >;
        return {
          tabsByReport: Object.fromEntries(
            Object.entries(tabsByReport).map(([report, tabs]) => [
              report,
              tabs.filter((tab) => !tab.insightId),
            ]),
          ),
        };
      },
      storage: createJSONStorage(() => safeSessionStorage),
    },
  ),
);

/** Only server rows can supply an unfinished tab's identity and edit version.
 * A fresh session offers these charts on the report, without reopening tabs
 * the user deliberately closed. A URL can also open one directly.
 */
export function resolveChartTabs(
  stored: readonly ChartTab[],
  urlChartId: string | null,
  chartIds: ReadonlySet<string> | null,
  unfinished: readonly ChartTab[] = [],
): ChartTab[] {
  const pending = new Map(unfinished.map((tab) => [tab.id, tab]));
  const requested = [...stored];
  if (urlChartId && !requested.some((tab) => tab.id === urlChartId))
    requested.push({ id: urlChartId });
  return requested.flatMap((tab): ChartTab[] => {
    if (chartIds?.has(tab.id)) return [{ id: tab.id }];
    const current = pending.get(tab.id);
    if (current) return [{ ...current, chartType: tab.chartType }];
    return !chartIds && !tab.insightId && stored.includes(tab) ? [tab] : [];
  });
}

export async function startNewChartTab(
  reportId: string,
  createInsight: (
    reportId: string,
  ) => Promise<{ insightId: string; chartId: string } | null>,
): Promise<string | null> {
  const result = await createInsight(reportId);
  if (!result) return null;
  useReportChartTabs
    .getState()
    .open(reportId, { id: result.chartId, insightId: result.insightId });
  return result.chartId;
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
  return `Used in ${count} dashboard${count === 1 ? "" : "s"}`;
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
    sentences.push("It will be removed from this dashboard.");
  } else if (onThisReport) {
    sentences.push(
      `It will be removed from ${reportCount} dashboards, including this one.`,
    );
  } else if (reportCount > 0) {
    sentences.push(
      `It will be removed from ${reportCount} other dashboard${reportCount === 1 ? "" : "s"}.`,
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

const REPORT_COLUMNS = 12;
/** Half the report wide. */
export const NEW_CHART_SIZE = { width: 6, height: 6 } as const;

type TileRect = Pick<DashboardItem, "x" | "y" | "width" | "height">;

/** Tiles sharing a grid column. */
const sharesColumn = (a: TileRect, b: TileRect) =>
  a.x < b.x + b.width && b.x < a.x + a.width;

/**
 * Tiles at the rows the grid draws them: each slides up to the one above it.
 * The grid does this on screen without saving, so saved rows go stale once a
 * tile is removed.
 */
function drawnTiles<T extends TileRect>(tiles: readonly T[]): T[] {
  const drawn: T[] = [];
  for (const tile of [...tiles].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const above = drawn.filter((other) => sharesColumn(other, tile));
    const y = Math.max(0, ...above.map((other) => other.y + other.height));
    drawn.push({ ...tile, y });
  }
  return drawn;
}

/** The first free space, reading top to bottom, left to right. */
function firstFreeSpace(
  tiles: readonly TileRect[],
  size: Pick<TileRect, "width" | "height">,
): Pick<TileRect, "x" | "y"> {
  const ascending = (a: number, b: number) => a - b;
  // A free space always starts at the edge of the report or of a tile.
  const rows = [0, ...tiles.map((tile) => tile.y + tile.height)].sort(
    ascending,
  );
  const columns = [0, ...tiles.map((tile) => tile.x + tile.width)]
    .filter((x) => x + size.width <= REPORT_COLUMNS)
    .sort(ascending);
  for (const y of rows) {
    const x = columns.find((left) =>
      tiles.every(
        (tile) =>
          !sharesColumn(tile, { ...size, x: left, y }) ||
          y + size.height <= tile.y ||
          tile.y + tile.height <= y,
      ),
    );
    if (x !== undefined) return { x, y };
  }
  // The last row is below every tile, so this is reached only by a tile wider
  // than the report.
  return { x: 0, y: rows[rows.length - 1]! };
}

/**
 * Adds a tile in the first free space the user sees, so a second half-width
 * chart sits beside the first. Tiles whose saved row is stale are saved where
 * they are drawn, as a drag does, so none of them moves.
 */
export function buildAddTileCommands(
  dashboardId: string,
  items: readonly Pick<DashboardItem, "id" | keyof TileRect>[],
  tile: Omit<DashboardItem, "x" | "y">,
): Command[] {
  const drawn = drawnTiles(items);
  const savedRows = new Map(items.map((item) => [item.id, item.y]));
  return [
    ...drawn
      .filter((item) => item.y !== savedRows.get(item.id))
      .map((item) =>
        cmd("UpdateDashboardItem", {
          dashboardId: dashboardId as UUID,
          itemId: item.id,
          updates: { y: item.y },
        }),
      ),
    cmd("AddDashboardItem", {
      dashboardId: dashboardId as UUID,
      item: { ...tile, ...firstFreeSpace(drawn, tile) },
    }),
  ];
}

/**
 * Lands a new chart: its visualization, plotting the insight's first field
 * against its first metric, and its tile in the report's first free space — in
 * one batch, so the report never shows a tile without its chart.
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
    ...buildAddTileCommands(report.id, report.items, {
      id: crypto.randomUUID() as UUID,
      type: "visualization",
      visualizationId: chartId as UUID,
      ...NEW_CHART_SIZE,
    }),
  ];
}
