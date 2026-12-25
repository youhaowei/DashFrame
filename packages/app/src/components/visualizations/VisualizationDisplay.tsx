import {
  buildChartPresentation,
  resolveReportChartEncoding,
} from "@/lib/insights/chart-presentation";
import { ReportSwitchers } from "./ReportSwitchers";
import {
  currentViewerRuntime,
  reportPresentation,
  reportEncoding,
} from "@/lib/insights/report-runtime";
import {
  ReportDataTable,
  hasReportTable,
  TileResultTable,
} from "./ReportDataTable";
import { queryStatus } from "@/data/query-status";
import { useArtifactList } from "@/data/artifact-lists";
import { useChartEngine } from "@/components/providers/ChartEngineProvider";
import {
  resolveInsightSourceDataTable,
  useInsightPagination,
} from "@/hooks/useInsightPagination";
import {
  useInsightView,
  type UseInsightViewOptions,
} from "@/hooks/useInsightView";
import { resolveInsightAvailableFields } from "@/lib/insights/compute-combined-fields";
import {
  type DashboardRuntimeResolution,
  resolveDashboardRuntime,
} from "@/lib/insights/dashboard-runtime";
import { api } from "@dashframe/convex-backend/api";
import {
  DATE_GRAINS,
  getMetricDisplayLabel,
  reportMeasureFormats,
} from "@dashframe/engine";
import type {
  ChartEncoding,
  DashboardItemOverrides,
  Insight,
  InsightRuntimeInput,
  Visualization,
  VisualizationEncoding,
} from "@dashframe/types";
import { CHART_TYPE_METADATA, parseEncoding } from "@dashframe/types";
import { VirtualTable, type VirtualTableColumnConfig } from "@dashframe/ui";
import {
  Chart,
  useChartDensity,
  useVisualization,
} from "@dashframe/visualization";

import {
  Button,
  ErrorState,
  Spinner,
  Surface,
  Toggle,
} from "@wystack/ui-react";
import {
  ChartIcon,
  DatabaseIcon,
  LayersIcon,
  TableIcon,
} from "@wystack/ui-react/icons";
import { EmbedTableHeight } from "./ReportTableLayout";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import {
  groupAxis,
  type ChartRestyle,
} from "@/lib/visualizations/dense-chart-choices";
import { DenseChartNotice } from "./DenseChartNotice";
import { EngineUnavailableState } from "./EngineUnavailableState";
import {
  chartedRowCount,
  tileProvenance,
  tileSourceLabel,
} from "./tile-provenance";
import { VisualizationErrorBoundary } from "./VisualizationErrorBoundary";

// Minimum visible rows needed to enable "Show Both" mode
const MIN_VISIBLE_ROWS_FOR_BOTH = 5;

function resolveVisualizationDataFailure(input: {
  canonicalReady: boolean;
  canonicalError?: string | null;
  retryCanonical: () => void;
  presentationError?: string | null;
}) {
  if (!input.canonicalReady && input.canonicalError) {
    return {
      description: input.canonicalError,
      retryAction: { label: "Retry", onClick: input.retryCanonical },
    };
  }
  if (input.presentationError) {
    return { description: input.presentationError, retryAction: undefined };
  }
  return undefined;
}

export function VisualizationDisplay(props: VisualizationDisplayProps) {
  // Same containment as VisualizationPreview: the full-size chart resolves the
  // same untrusted encoding, so an unguarded throw here would take the
  // visualization detail route or a whole dashboard down with one bad panel
  // (GH #289).
  //
  // The reset key carries `updatedAt`, not just the id: the config panel that
  // repairs a bad encoding lives OUTSIDE this boundary, on the same route, and
  // keying on the id alone would leave the repaired chart stuck on the broken
  // card until the user navigated away. The query is the one the content
  // component already issues, so this shares its cache rather than adding a
  // fetch.
  const {
    data: visualizations = [],
    isLoading,
    isError,
  } = queryStatus(
    useArtifactList({ query: api.app.listVisualizations, args: {} }),
  );
  const active = visualizations.find(
    (candidate) => candidate.id === props.visualizationId,
  );
  // A report can keep an item whose saved view was deleted; say so instead of
  // waiting for data that will never arrive.
  if (!isLoading && !isError && props.visualizationId && !active) {
    return <MissingSavedViewState />;
  }

  return (
    <VisualizationErrorBoundary
      resetKey={`${props.visualizationId ?? ""}:${active?.updatedAt ?? ""}`}
    >
      <VisualizationDisplayContent {...props} />
    </VisualizationErrorBoundary>
  );
}

interface VisualizationDisplayProps {
  visualizationId?: string;
  /**
   * Per-cell param overrides from the dashboard item.  When present, the
   * rendered chart and table reflect `insight ⊕ cellOverride` rather than
   * the raw insight defaults.  Absent → no change (identical to pre-override
   * behaviour, satisfying the no-override no-regression constraint).
   */
  overrides?: DashboardItemOverrides;
  /**
   * Set when this is a tile on a report. A tile carries the chart and what a
   * reader needs to trust it: its title and the question it came from. The
   * row and column count and the chart/table switch are workbench controls
   * and stay off it.
   */
  reportId?: string;
  tileView?: "chart" | "table";
}

function SavedResultTable({
  insight,
  fetchData,
  totalCount,
  columns,
  columnDisplayNames,
  columnConfigs,
}: {
  insight?: Insight;
  columnConfigs: VirtualTableColumnConfig[];
} & Pick<
  ReturnType<typeof useInsightPagination>,
  "fetchData" | "totalCount" | "columns" | "columnDisplayNames"
>) {
  if (hasReportTable(insight))
    return (
      <ReportDataTable
        insight={insight}
        fetchData={fetchData}
        totalCount={totalCount}
        columnDisplayNames={columnDisplayNames}
      />
    );
  return (
    <VirtualTable
      columns={columns}
      onFetchData={fetchData}
      columnConfigs={columnConfigs}
      height="100%"
      className="flex-1"
    />
  );
}

function useViewerRuntime(visualizationId?: string) {
  const [state, setState] = useState<{
    id?: string;
    runtime?: InsightRuntimeInput;
  }>({ id: visualizationId });
  const runtime = state.id === visualizationId ? state.runtime : undefined;
  const onChange = (next: InsightRuntimeInput | undefined) =>
    setState({ id: visualizationId, runtime: next });
  return { runtime, onChange };
}

/**
 * What a reader picked on the "too many marks" notice. It lasts for this visit
 * and never edits the saved chart; an edit to that chart clears it.
 */
type ReaderChoice = { restyle: ChartRestyle } | { table: true };

function useReaderChoice(saved: Visualization | null) {
  const [state, setState] = useState<{
    saved: Visualization | null;
    choice?: ReaderChoice;
  }>({ saved });
  const choice =
    state.saved?.id === saved?.id && state.saved?.updatedAt === saved?.updatedAt
      ? state.choice
      : undefined;
  const restyle = choice && "restyle" in choice ? choice.restyle : undefined;
  const visualizationType = restyle?.visualizationType;
  const activeViz = useMemo(
    () =>
      saved && visualizationType ? { ...saved, visualizationType } : saved,
    [saved, visualizationType],
  );
  return {
    activeViz,
    // Applied to the encoding on screen, after a viewer's own field choices.
    grouping: restyle?.grouping,
    choice,
    readerTable: Boolean(choice && "table" in choice),
    choose: (next: ReaderChoice | undefined) =>
      setState({ saved, choice: next }),
  };
}

function displayedView<View extends string>(readerTable: boolean, view: View) {
  return readerTable ? "table" : view;
}

function readerChoiceLabel(
  choice: ReaderChoice,
  encoding: VisualizationEncoding,
): string {
  if ("table" in choice) return "Showing as table";
  const { visualizationType, grouping } = choice.restyle;
  const grain =
    grouping && encoding[grouping.axis] === grouping.field
      ? DATE_GRAINS.find(
          ({ aggregation }) => aggregation === grouping.aggregation,
        )?.grain
      : undefined;
  return [
    visualizationType &&
      `Showing as ${CHART_TYPE_METADATA[visualizationType].displayName.toLowerCase()}`,
    grain && `${visualizationType ? "g" : "G"}rouped by ${grain}`,
  ]
    .filter(Boolean)
    .join(", ");
}

/** Says how the chart differs from the saved one, with the way back. */
function ReaderChoiceBar({
  choice,
  encoding,
  onReset,
}: {
  choice: ReaderChoice | undefined;
  encoding: VisualizationEncoding;
  onReset: () => void;
}) {
  const label = choice && readerChoiceLabel(choice, encoding);
  if (!label) return null;
  return (
    <div className="flex shrink-0 items-center gap-2 px-5 text-xs text-neutral-fg-subtle">
      <span>{label}</span>
      <Button label="Reset" variant="ghost" size="sm" onClick={onReset} />
    </div>
  );
}

function MissingSavedViewState() {
  return (
    <div className="flex h-full w-full items-center justify-center px-6">
      <p className="text-center text-sm text-neutral-fg-subtle">
        This chart was deleted. Remove it from the dashboard or add another
        chart.
      </p>
    </div>
  );
}

function DisplayHeader({
  name,
  insight,
  reportId,
  summary,
  colorDisplayName,
  activeTab,
  onTabChange,
  canShowBoth,
  bothTooltip,
}: {
  name: string;
  insight?: Insight;
  reportId?: string;
  summary: string;
  colorDisplayName?: string;
  activeTab: string;
  onTabChange: (tab: string) => void;
  canShowBoth: boolean;
  bothTooltip: string;
}) {
  if (reportId !== undefined)
    return <TileHeader name={name} insight={insight} />;
  return (
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div>
        <p className="text-xl font-semibold text-neutral-fg">{name}</p>
        <div className="flex items-center gap-2">
          <p className="text-sm text-neutral-fg-subtle">{summary}</p>
          {colorDisplayName && (
            <span className="rounded-full bg-neutral-bg-muted px-2 py-0.5 text-xs text-neutral-fg-subtle">
              Color: {colorDisplayName}
            </span>
          )}
        </div>
      </div>
      <div className="flex items-center gap-3">
        <Toggle
          variant="outline"
          size="sm"
          value={activeTab}
          onValueChange={onTabChange}
          className="shrink-0"
          options={[
            {
              value: "chart",
              icon: <ChartIcon className="h-3.5 w-3.5" />,
              label: "Chart",
            },
            {
              value: "table",
              icon: <TableIcon className="h-3.5 w-3.5" />,
              label: "Table",
            },
            {
              value: "both",
              icon: <LayersIcon className="h-3.5 w-3.5" />,
              label: "Both",
              disabled: !canShowBoth,
              tooltip: bothTooltip,
            },
          ]}
        />
      </div>
    </div>
  );
}

// A table tile reads the canonical pages directly. It does not need a second
// materialization for chart marks, or depend on its loading/error state.
function useChartFrame(
  tableTile: boolean,
  insight: Insight | null | undefined,
  options: UseInsightViewOptions,
) {
  const frame = useInsightView(tableTile ? null : insight, options);
  return tableTile ? { ...frame, isReady: true, error: undefined } : frame;
}

/** A page has its own Chart/Table switch to flip; a tile has none. */
function tableAction(
  reportId: string | undefined,
  flipSwitch: () => void,
  showInTile: () => void,
) {
  return reportId === undefined ? flipSwitch : showInTile;
}

function reportView(reportId: string | undefined, tileView: string) {
  return reportId === undefined ? undefined : tileView;
}

function useEmbedChartHeight() {
  const reportHeight = useContext(EmbedTableHeight);
  const chartBox = useRef<HTMLDivElement | null>(null);
  const attachChartBox = useCallback(
    (node: HTMLDivElement | null) => {
      const id = chartBox.current?.closest<HTMLElement>(
        "[data-dashframe-widget-id]",
      )?.dataset.dashframeWidgetId;
      if (id) reportHeight?.(id, 0);
      chartBox.current = node;
    },
    [reportHeight],
  );
  const reportChartHeight = useCallback(
    (pixels: number) => {
      const box = chartBox.current;
      const widget = box?.closest<HTMLElement>("[data-dashframe-widget-id]");
      const id = widget?.dataset.dashframeWidgetId;
      if (box && widget && id)
        reportHeight?.(
          id,
          pixels ? pixels + widget.offsetHeight - box.offsetHeight : 0,
        );
    },
    [reportHeight],
  );
  return {
    attachChartBox,
    onMinimumHeight: reportHeight ? reportChartHeight : undefined,
  };
}

function VisualizationDisplayContent({
  visualizationId,
  overrides,
  reportId,
  tileView = "chart",
}: VisualizationDisplayProps) {
  // Whole-engine-down signals. `engineError` is the native bootstrap failure
  // (connector never came up); `visualizationError` is the provider failing to
  // initialize its Mosaic coordinator. Both mean the same thing to the user —
  // charts can't load — and reloading is the fix, so they share one surface.
  const { engineError } = useChartEngine();
  const { error: visualizationError } = useVisualization();
  const engineUnavailable = Boolean(engineError) || Boolean(visualizationError);

  // Use effect to detect mounting (avoids hydration mismatch)
  const [isMounted, setIsMounted] = useState(false);
  const [visibleRows, setVisibleRows] = useState<number>(10);
  const [activeTab, setActiveTab] = useState<string>("both");
  const containerRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);

  // Set mounted state after hydration
  useEffect(() => {
    const raf = requestAnimationFrame(() => setIsMounted(true));
    return () => cancelAnimationFrame(raf);
  }, []);

  const { data: visualizations = [], isLoading: isVizLoading } = queryStatus(
    useArtifactList({ query: api.app.listVisualizations, args: {} }),
  );
  const { data: insights = [] } = queryStatus(
    useArtifactList({ query: api.app.listInsights, args: {} }),
  );
  const { data: dataTables = [] } = queryStatus(
    useArtifactList({ query: api.app.listDataTables, args: {} }),
  );

  // Get the visualization
  const savedViz = useMemo((): Visualization | null => {
    if (!visualizationId) return null;
    return visualizations.find((v) => v.id === visualizationId) ?? null;
  }, [visualizationId, visualizations]);
  const { activeViz, grouping, choice, readerTable, choose } =
    useReaderChoice(savedViz);

  // Get insight for the visualization
  const insight = useMemo(() => {
    if (!activeViz) return undefined;
    return insights.find((i) => i.id === activeViz.insightId);
  }, [activeViz, insights]);

  // Get the data table for encoding resolution
  const dataTable = useMemo(() => {
    return resolveInsightSourceDataTable(insight, dataTables, insights);
  }, [insight, dataTables, insights]);

  // Result fields only describe the current projection. Reader controls need
  // the complete author-declared catalog so a dimension remains available
  // after it is switched out of the result schema.
  const switcherFields = useMemo(
    () =>
      insight
        ? resolveInsightAvailableFields(insight, dataTables, insights)
        : [],
    [dataTables, insight, insights],
  );

  const dashboardRuntime = useMemo(
    () =>
      insight
        ? resolveDashboardRuntime(insight, dataTables, overrides, insights)
        : ({} satisfies DashboardRuntimeResolution),
    [dataTables, insight, insights, overrides],
  );

  const { runtime: storedViewerRuntime, onChange: setViewerRuntime } =
    useViewerRuntime(visualizationId);
  const viewerRuntime = useMemo(
    () =>
      insight
        ? currentViewerRuntime(insight, storedViewerRuntime)
        : storedViewerRuntime,
    [insight, storedViewerRuntime],
  );
  const effectiveRuntime = useMemo(
    () =>
      viewerRuntime
        ? { ...dashboardRuntime.runtime, ...viewerRuntime }
        : dashboardRuntime.runtime,
    [dashboardRuntime.runtime, viewerRuntime],
  );
  const displayInsight = useMemo(
    () => (insight ? reportPresentation(insight, effectiveRuntime) : undefined),
    [insight, effectiveRuntime],
  );

  // Materialize the canonical table first. The chart then reaggregates its
  // displayed dimensions from the published sources using the same runtime.
  const {
    fetchData,
    totalCount,
    columns,
    isReady: isPaginationReady,
    error: paginationError,
    retry: retryPagination,
    columnDisplayNames,
    resolvedFields: instanceAwareFields,
  } = useInsightPagination({
    insight,
    showModelPreview: false,
    enabled: Boolean(insight),
    runtime: effectiveRuntime,
  });

  const chartStorageEncoding = useMemo(
    () =>
      activeViz && insight
        ? groupAxis(
            reportEncoding(
              activeViz.encoding ?? {},
              insight,
              effectiveRuntime,
              instanceAwareFields,
              activeViz.visualizationType,
            ),
            grouping,
          )
        : {},
    [activeViz, insight, effectiveRuntime, instanceAwareFields, grouping],
  );
  const chartPresentation = useMemo(
    () =>
      buildChartPresentation(
        displayInsight,
        chartStorageEncoding,
        activeViz?.visualizationType,
      ),
    [displayInsight, chartStorageEncoding, activeViz?.visualizationType],
  );
  // Use insight view hook to get the proper table name (handles joins).
  // `error` surfaces a post-bootstrap failure (e.g. native upload failed because
  // the loopback server stopped or returned 500). Without consuming it here the
  // view never becomes ready and the component would spin forever.
  //
  const savedView = reportView(reportId, tileView);
  const tableTile = savedView === "table";
  const {
    viewName: insightViewName,
    isReady: isInsightViewReady,
    error: insightViewError,
    totalCount: chartFrameCount,
  } = useChartFrame(tableTile, isPaginationReady ? insight : null, {
    runtime: effectiveRuntime,
    presentation: chartPresentation,
  });

  // Helper to calculate visible rows from container dimensions
  const calculateVisibleRows = () => {
    if (!containerRef.current || !headerRef.current) return null;
    const containerHeight = containerRef.current.clientHeight;
    if (containerHeight < 100) return null; // Layout not ready

    const headerHeight = headerRef.current.offsetHeight || 60;
    const contentPadding = 20; // mt-3 + gap

    // Table gets max 40% of the available content area
    const availableContentHeight =
      containerHeight - headerHeight - contentPadding;
    const maxTableHeight = Math.floor(availableContentHeight * 0.4);

    const rowHeight = 36;
    const tableHeaderHeight = 40;
    return Math.max(
      0,
      Math.floor((maxTableHeight - tableHeaderHeight) / rowHeight),
    );
  };

  // Watch container size changes to detect available space for "Show Both" mode
  const isDataReady = !!activeViz && isPaginationReady;

  // Immediate measurement on layout (before paint) to set correct initial tab
  useLayoutEffect(() => {
    if (!isDataReady) return;
    const rows = calculateVisibleRows();
    if (rows !== null) {
      requestAnimationFrame(() => setVisibleRows(rows));
    }
  }, [isDataReady]);

  // Continue watching for resize changes
  useEffect(() => {
    if (!containerRef.current || !isDataReady) return;

    const observer = new ResizeObserver(() => {
      const rows = calculateVisibleRows();
      if (rows !== null) {
        requestAnimationFrame(() => setVisibleRows(rows));
      }
    });

    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [isDataReady]);

  // Get table name for chart rendering from insight view
  // The insight view is created by useInsightView and includes all joined columns with UUID aliases
  const tableName = useMemo(() => {
    if (insightViewName && isInsightViewReady) {
      return insightViewName;
    }
    return null;
  }, [insightViewName, isInsightViewReady]);

  // Resolve encoding from storage format (field:<uuid>, metric:<uuid>) to
  // columns in the saved Insight's materialized result frame.
  // This converts:
  // - field:<uuid> → column name (e.g., "category", "Product")
  // - metric:<uuid> → computed result alias (e.g., "metric_<uuid>")
  // Metrics were already aggregated by runInsight; Mosaic must not aggregate
  // their source columns again.
  const resolvedEncoding = useMemo((): ChartEncoding => {
    if (
      !activeViz?.encoding ||
      !insight ||
      (!dataTable && instanceAwareFields.length === 0)
    ) {
      return {};
    }

    // Build resolution context with fields and metrics.
    // For repeat-joins, instanceAwareFields carries synthetic fields with
    // instance-suffixed IDs (e.g. `<uuid>_j1`) that match the SQL aliases
    // DuckDB produces. Fall back to bare dataTable fields when the hook
    // hasn't resolved yet (first render or no joins).
    const resolutionFields =
      instanceAwareFields.length > 0
        ? instanceAwareFields
        : (dataTable?.fields ?? []);
    const context = {
      fields: resolutionFields,
      metrics: insight.metrics ?? [],
    };

    // Resolve prefixed IDs to SQL expressions
    const storageEncoding = chartStorageEncoding;
    const resolved = resolveReportChartEncoding(
      storageEncoding,
      context,
      Boolean(chartPresentation),
      activeViz.visualizationType,
    );
    const resolveColumnReference = (value: string | undefined) => {
      if (!value) return undefined;
      if (columns.some((column) => column.name === value)) return value;

      // Only fall back to the reverse lookup when exactly one alias matches.
      // columnDisplayNames is many-to-one in joined insights, so .find() can
      // bind the wrong raw column.
      const matches = Object.entries(columnDisplayNames).filter(
        ([, displayName]) => displayName === value,
      );
      return matches.length === 1 ? matches[0]![0] : value;
    };

    const x = resolveColumnReference(resolved.x);
    const y = resolveColumnReference(resolved.y);
    const color = resolveColumnReference(resolved.color);
    const size = resolveColumnReference(resolved.size);
    const getEncodingDisplayLabel = (
      encodingValue: string | undefined,
      resolvedValue: string | undefined,
    ) => {
      if (!encodingValue || !resolvedValue) return undefined;

      const parsed = parseEncoding(encodingValue);
      if (parsed?.type === "field") {
        // Prefer the disambiguated label from columnDisplayNames (keyed on the
        // SQL alias, e.g. `field_<uuid>_j1`) so repeat-join instances show
        // "User Name (approved_by)" instead of the bare "User Name" that a
        // direct field.name lookup would return.  Fall back to field.name for
        // the common case where no disambiguation entry exists (single join or
        // base-table field), then to the raw resolvedValue as a last resort.
        const disambiguated = columnDisplayNames[resolvedValue];
        if (disambiguated) return disambiguated;
        const field = resolutionFields.find((f) => f.id === parsed.id);
        return (
          field?.name ?? columnDisplayNames[resolvedValue] ?? resolvedValue
        );
      }
      if (parsed?.type === "metric") {
        const metric = insight.metrics?.find((m) => m.id === parsed.id);
        // A metric's column need not be one the chart draws, and a result
        // field carries its alias as its column, so the source fields name it.
        return metric
          ? getMetricDisplayLabel(metric, [
              ...switcherFields,
              ...resolutionFields,
            ])
          : (columnDisplayNames[resolvedValue] ?? resolvedValue);
      }

      return columnDisplayNames[resolvedValue] ?? encodingValue;
    };

    return {
      ...resolved,
      x,
      y,
      color,
      size,
      seriesOrder: storageEncoding.seriesOrder,
      seriesColors: storageEncoding.seriesColors,
      valueLabels: storageEncoding.valueLabels,
      legend: storageEncoding.legend,
      areaFill: storageEncoding.areaFill,
      xType: storageEncoding.xType,
      yType: storageEncoding.yType,
      // Pass through date transforms for temporal bar charts
      // These tell the renderer to use band scale (suppresses vgplot warning)
      xTransform: storageEncoding.xTransform,
      yTransform: storageEncoding.yTransform,
      // Include human-readable axis labels for chart display
      xLabel: getEncodingDisplayLabel(storageEncoding.x, x),
      yLabel: getEncodingDisplayLabel(storageEncoding.y, y),
      colorLabel: getEncodingDisplayLabel(storageEncoding.color, color),
      sizeLabel: getEncodingDisplayLabel(storageEncoding.size, size),
    };
  }, [
    activeViz,
    dataTable,
    insight,
    columns,
    columnDisplayNames,
    instanceAwareFields,
    switcherFields,
    chartStorageEncoding,
    chartPresentation,
  ]);

  // Build column configs for VirtualTable to show human-readable headers
  const columnConfigs = useMemo((): VirtualTableColumnConfig[] => {
    return columns.map((col) => ({
      id: col.name,
      label: columnDisplayNames[col.name] ?? col.name,
    }));
  }, [columns, columnDisplayNames]);

  const colorDisplayName =
    resolvedEncoding.colorLabel ??
    columnDisplayNames[resolvedEncoding.color ?? ""];
  const dataFailure = resolveVisualizationDataFailure({
    canonicalReady: isPaginationReady,
    canonicalError: paginationError,
    retryCanonical: retryPagination,
    presentationError: insightViewError,
  });

  // A question's result with totals carries total rows; drawn without a
  // regrouped presentation, the chart keeps only the detail rows.
  const detailRowsOnly = Boolean(
    !chartPresentation &&
    displayInsight?.reporting?.totals &&
    displayInsight.selectedFields.length &&
    displayInsight.metrics.length,
  );
  const { isChecking, density } = useChartDensity({
    tableName,
    visualizationType: activeViz?.visualizationType,
    encoding: resolvedEncoding,
    detailRowsOnly,
  });
  const tileSource = tileSourceLabel(insight, insights, dataTables);
  const chartRows = chartedRowCount({
    isReady: isInsightViewReady,
    error: insightViewError,
    totalCount: chartFrameCount,
    detailRowsOnly,
    tooDense: density?.tooDense,
    hasRequiredEncoding: Boolean(
      tableName && resolvedEncoding.x && resolvedEncoding.y,
    ),
  });

  const plainTable = tableTile || readerTable;
  const showTable = tableAction(
    reportId,
    () => setActiveTab("table"),
    () => choose({ table: true }),
  );
  const view = displayedView(readerTable, savedView ?? activeTab);
  const { attachChartBox, onMinimumHeight } = useEmbedChartHeight();
  // Check if there's enough space to show both views
  const canShowBoth = visibleRows >= MIN_VISIBLE_ROWS_FOR_BOTH;
  const bothTooltip = canShowBoth
    ? "Show chart and table simultaneously"
    : `Not enough space (${visibleRows} visible rows). Need at least ${MIN_VISIBLE_ROWS_FOR_BOTH} rows.`;

  // Automatically switch to "chart" when space becomes insufficient
  const previousCanShowBothRef = useRef(canShowBoth);
  useEffect(() => {
    const prevCanShowBoth = previousCanShowBothRef.current;

    // Only react to canShowBoth changing from true to false
    if (prevCanShowBoth && !canShowBoth && activeTab === "both") {
      requestAnimationFrame(() => setActiveTab("chart"));
    }

    previousCanShowBothRef.current = canShowBoth;
  }, [canShowBoth, activeTab]);

  // Whole-engine-down: show the persistent inline affordance where the chart
  // would render. This takes precedence over loading/per-chart states — when
  // the engine is unreachable there's nothing to load and no chart to compute,
  // so spinning or surfacing a per-chart error would be misleading. The user
  // gets a Reload button (the actual fix) instead of instruction-as-homework.
  if (isMounted && engineUnavailable) {
    return (
      <div className="flex h-full w-full items-center justify-center px-6">
        <EngineUnavailableState className="w-full max-w-lg" />
      </div>
    );
  }

  // Prefer canonical rematerialization failures while that request is unready;
  // the presentation stays disabled in that state. Presentation upload errors
  // use the same surface after the canonical result succeeds.
  if (isMounted && dataFailure) {
    return (
      <div className="flex h-full w-full items-center justify-center px-6">
        <ErrorState
          title={`Couldn't load ${activeViz?.name ?? "this chart"}`}
          description={dataFailure.description}
          retryAction={dataFailure.retryAction}
          className="w-full max-w-lg"
        />
      </div>
    );
  }

  // Show loading when not mounted, loading visualization, or waiting for data to be ready
  const isWaitingForData =
    (visualizationId && !activeViz) ||
    isVizLoading ||
    !isInsightViewReady ||
    !isPaginationReady;

  if (!isMounted || isWaitingForData) {
    return (
      <div
        aria-busy="true"
        className="flex h-full w-full items-center justify-center px-6"
      >
        <Surface
          elevation="inset"
          className="w-full max-w-lg rounded-3xl p-10 text-center"
        >
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-palette-primary/10 text-palette-primary">
            <Spinner size="lg" />
          </div>
          <p className="text-lg font-semibold text-neutral-fg">
            Loading visualization...
          </p>
          <p className="mt-2 text-sm text-neutral-fg-subtle">
            Please wait while the data is being loaded.
          </p>
        </Surface>
      </div>
    );
  }

  // No visualization selected
  if (!activeViz) {
    return (
      <div className="flex h-full w-full items-center justify-center px-6">
        <Surface
          elevation="inset"
          className="w-full max-w-lg rounded-3xl p-10 text-center"
        >
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-palette-primary/10 text-palette-primary">
            <ChartIcon className="h-6 w-6" />
          </div>
          <p className="text-lg font-semibold text-neutral-fg">
            No visualization yet
          </p>
          <p className="mt-2 text-sm text-neutral-fg-subtle">
            Use the controls on the left to create or select a visualization to
            preview.
          </p>
        </Surface>
      </div>
    );
  }

  // Unified toggle view with Chart, Table, and Both options
  return (
    <div
      ref={containerRef}
      data-table-tile={tableTile || undefined}
      className={
        tableTile ? "flex min-h-full flex-col" : "flex h-full flex-col"
      }
    >
      <div
        ref={headerRef}
        // A report tile's chart sits under its title without a rule.
        className={
          reportId === undefined
            ? "border-b border-neutral-border/60 px-4 py-2"
            : "px-5 pt-4 pb-1"
        }
      >
        <ReportSwitchers
          insight={insight}
          fields={switcherFields}
          runtime={viewerRuntime}
          onChange={(runtime) => setViewerRuntime(runtime)}
        />
        <DisplayHeader
          name={activeViz.name}
          insight={insight}
          reportId={reportId}
          summary={`${totalCount.toLocaleString()} rows • ${columns.length} columns`}
          colorDisplayName={colorDisplayName}
          activeTab={activeTab}
          onTabChange={setActiveTab}
          canShowBoth={canShowBoth}
          bothTooltip={bothTooltip}
        />
      </div>

      <ReaderChoiceBar
        choice={choice}
        encoding={chartStorageEncoding}
        onReset={() => choose(undefined)}
      />

      {view === "chart" && tableName && (
        <div
          ref={attachChartBox}
          className={
            reportId === undefined
              ? "mt-3 min-h-0 flex-1 overflow-hidden px-4 pb-8"
              : "min-h-0 flex-1 overflow-hidden px-3"
          }
        >
          <ReadableChart
            isChecking={isChecking}
            density={density}
            shown={{ ...activeViz, encoding: chartStorageEncoding }}
            onRestyle={(restyle) => choose({ restyle })}
            onShowTable={showTable}
            onMinimumHeight={onMinimumHeight}
            detailRowsOnly={detailRowsOnly}
            tableName={tableName}
            visualizationType={activeViz.visualizationType}
            encoding={resolvedEncoding}
            title={activeViz.name}
            measureFormats={reportMeasureFormats(displayInsight)}
            className="h-full w-full"
          />
        </div>
      )}

      {view === "table" && (
        <TableOnly
          growsWithRows={tableTile}
          framed={!plainTable}
          insight={displayInsight}
          fetchData={fetchData}
          totalCount={totalCount}
          columns={columns}
          columnDisplayNames={columnDisplayNames}
          columnConfigs={columnConfigs}
        />
      )}

      {reportId !== undefined && (
        <TileFooter
          sourceName={tileSource}
          chartRows={chartRows}
          totalCount={totalCount}
          tableTile={plainTable}
          provenance={tileProvenance(
            activeViz.name,
            insight?.name,
            dataTable?.name,
          )}
        />
      )}

      {view === "both" && tableName && (
        <div className="mt-3 flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* Chart takes 60% of space */}
          <div className="h-[60%] min-h-[200px] overflow-hidden px-4 pb-4">
            <ReadableChart
              isChecking={isChecking}
              density={density}
              shown={{ ...activeViz, encoding: chartStorageEncoding }}
              onRestyle={(restyle) => choose({ restyle })}
              onShowTable={showTable}
              detailRowsOnly={detailRowsOnly}
              tableName={tableName}
              visualizationType={activeViz.visualizationType}
              encoding={resolvedEncoding}
              title={activeViz.name}
              measureFormats={reportMeasureFormats(displayInsight)}
              className="h-full w-full"
            />
          </div>
          {/* Table capped at 40% of space */}
          <div className="flex h-[40%] max-h-[40%] min-h-0 flex-col overflow-hidden px-4">
            <Surface
              elevation="inset"
              className="flex min-h-0 flex-1 flex-col p-4"
            >
              <SavedResultTable
                insight={displayInsight}
                fetchData={fetchData}
                totalCount={totalCount}
                columns={columns}
                columnDisplayNames={columnDisplayNames}
                columnConfigs={columnConfigs}
              />
            </Surface>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * The result with no chart beside it. A table tile grows with its rows; every
 * other table fills the space the chart had.
 */
function TableOnly({
  growsWithRows,
  framed,
  columnConfigs,
  ...table
}: ComponentProps<typeof SavedResultTable> & {
  growsWithRows: boolean;
  framed: boolean;
}) {
  return (
    <div
      className={`mt-3 flex flex-col px-4 ${growsWithRows ? "flex-auto" : "min-h-0 flex-1"}`}
    >
      {framed ? (
        <Surface elevation="inset" className="flex min-h-0 flex-1 flex-col p-4">
          <SavedResultTable {...table} columnConfigs={columnConfigs} />
        </Surface>
      ) : (
        <TileResultTable {...table} />
      )}
    </div>
  );
}

/** The chart, or why it isn't drawn and what the reader can do about it. */
function ReadableChart({
  isChecking,
  density,
  shown,
  onRestyle,
  onShowTable,
  ...chart
}: ComponentProps<typeof Chart> &
  ReturnType<typeof useChartDensity> & {
    shown: Visualization;
    onRestyle: (restyle: ChartRestyle) => void;
    onShowTable: () => void;
  }) {
  if (isChecking) return <div aria-busy="true" className="h-full w-full" />;
  if (density?.tooDense)
    return (
      <DenseChartNotice
        chart={shown}
        density={density}
        onRestyle={onRestyle}
        onShowTable={onShowTable}
      />
    );
  return <Chart {...chart} />;
}

/**
 * A report tile's heading: the chart's name, and the insight it came from
 * only when that adds something the title does not already say. The full
 * provenance stays available as the heading's tooltip.
 */
function TileHeader({
  name,
  insight,
}: {
  name: string;
  insight: Insight | null | undefined;
}) {
  return (
    <div
      className="min-w-0"
      title={insight ? `${name} · from ${insight.name}` : name}
    >
      <p className="truncate text-sm font-semibold tracking-[-0.005em] text-neutral-fg">
        {name}
      </p>
    </div>
  );
}

/**
 * A report tile's provenance, quiet under the chart: the table it reads and
 * how many rows the chart draws, and the insight it came from when that adds
 * something the title does not already say (see `tileProvenance`).
 */
function TileFooter({
  sourceName,
  chartRows,
  totalCount,
  tableTile,
  provenance,
}: {
  sourceName?: string;
  tableTile: boolean;
  chartRows: number | undefined;
  totalCount: number;
  provenance: string | null;
}) {
  const rowCount = tableTile ? totalCount : chartRows;
  const suffix = tableTile ? "" : " charted";
  const rowNoun = rowCount === 1 ? "row" : "rows";
  const rows =
    rowCount === undefined
      ? undefined
      : `${rowCount.toLocaleString()} ${rowNoun}${suffix}`;
  const pill = [sourceName, rows].filter(Boolean).join(" · ");
  return (
    <div className="flex min-w-0 shrink-0 items-center gap-2 px-5 pt-1 pb-3.5 text-[11px] leading-4 text-neutral-fg-subtle">
      {pill && (
        <span className="inline-flex min-w-0 items-center gap-1.5 rounded-full bg-neutral-bg-muted/70 px-2 py-0.5 tabular-nums dark:bg-neutral-fg/[0.06]">
          <DatabaseIcon aria-hidden className="size-3 shrink-0" />
          <span className="truncate">{pill}</span>
        </span>
      )}
      {provenance && (
        <span className="ml-auto min-w-0 truncate">from {provenance}</span>
      )}
    </div>
  );
}
