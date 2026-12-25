import {
  buildChartPresentation,
  resolveReportChartEncoding,
} from "@/lib/insights/chart-presentation";
import { useQuery_experimental as useQuery } from "convex/react";
import { queryStatus } from "@/data/query-status";
import { useArtifactList } from "@/data/artifact-lists";
import { useInsightPagination } from "@/hooks/useInsightPagination";
import { useInsightView } from "@/hooks/useInsightView";
import { resolveDashboardRuntime } from "@/lib/insights/dashboard-runtime";
import { reportEncoding } from "@/lib/insights/report-runtime";
import { api } from "@dashframe/convex-backend/api";
import {
  fieldIdToColumnAlias,
  getMetricDisplayLabel,
  reportMeasureFormats,
} from "@dashframe/engine";
import type {
  ChartEncoding,
  DashboardItemOverrides,
  DataTable,
  Field,
  Insight,
  InsightRuntimeInput,
  InsightPresentation,
  Visualization,
} from "@dashframe/types";
import { parseEncoding } from "@dashframe/types";
import { Chart, useChartDensity } from "@dashframe/visualization";

import { Spinner } from "@wystack/ui-react";
import { useMemo } from "react";

import type { ChartRestyle } from "@/lib/visualizations/dense-chart-choices";
import { DenseChartNotice } from "./DenseChartNotice";
import { VisualizationErrorBoundary } from "./VisualizationErrorBoundary";

/**
 * Axis and legend titles: the field or measure name, never a column alias.
 * `columnDisplayNames` (keyed by column alias) carries the instance-aware
 * names a repeat join needs, such as "User Name (approved_by)".
 */
function encodingLabel(
  value: string | undefined,
  fields: readonly Field[],
  sourceFields: readonly Field[],
  metrics: Insight["metrics"],
  columnDisplayNames: Readonly<Record<string, string>> | undefined,
): string | undefined {
  const parsed = parseEncoding(value);
  if (parsed?.type === "field") {
    const field = fields.find((candidate) => candidate.id === parsed.id);
    if (!field) return undefined;
    return columnDisplayNames?.[fieldIdToColumnAlias(field.id)] ?? field.name;
  }
  if (parsed?.type === "metric") {
    const metric = metrics.find((candidate) => candidate.id === parsed.id);
    // A metric's column need not be one the chart draws, and a result field
    // carries its alias as its column, so the source fields name it.
    return metric
      ? getMetricDisplayLabel(
          metric,
          [...sourceFields, ...fields],
          columnDisplayNames,
        )
      : undefined;
  }
  return undefined;
}

const PREVIEW_HEIGHT = 200; // px

function PreviewLoading() {
  return (
    <div className="flex h-full w-full items-center justify-center bg-neutral-bg-muted/30">
      <Spinner size="lg" className="text-neutral-fg-subtle" />
    </div>
  );
}

interface VisualizationPreviewProps {
  /** The visualization to preview */
  visualization: Visualization;
  /** Height of the preview in pixels, or fill its container (default: 200) */
  height?: number | "container";
  /**
   * Shown instead of the chart when its data can't be loaded or it fails to
   * render. Without one, each state shows its own message.
   */
  fallback?: React.ReactNode;
  /**
   * Draw the chart as a card thumbnail, without axes, legends or padding
   * (default). Pass false where the chart is the thing being read, such as
   * the insight workbench canvas.
   */
  thumbnail?: boolean;
  /**
   * Display names keyed by column alias, used for axis and legend titles so
   * repeat-join fields read distinctly. Falls back to the field name.
   */
  columnDisplayNames?: Readonly<Record<string, string>>;
  /**
   * The Insight's source fields, joined ones included, which name a metric's
   * column in axis and legend titles. Falls back to the source table's fields.
   */
  metricLabelFields?: Field[];
  /**
   * A report cell's saved filters, sorts and limit, so the preview draws the
   * same values the report does. Undeclared overrides show the fallback, as
   * the report shows an error.
   */
  overrides?: DashboardItemOverrides;
  /**
   * Draw the chart as a report cell draws it: a pivot the chart leaves
   * uncoloured becomes its color.
   */
  reportCell?: boolean;
  /**
   * Saves a change picked on the "too many marks" notice. Without it the
   * notice only says why there is no chart.
   */
  onRestyle?: (restyle: ChartRestyle) => void;
  /** Reuse a parent materialization when the preview sits beside its table. */
  materialization?: {
    insight: Insight;
    dataTable?: DataTable;
    dataFrameId: string | null;
    isReady: boolean;
    error: string | null;
    resolvedFields: Field[];
    runtime?: InsightRuntimeInput;
  };
}

/**
 * Renders a visualization from its saved Insight. By default it is a card
 * thumbnail: Chart's preview mode, with no axes, legends, or padding. Pass
 * `thumbnail={false}` where the chart is read at full size, as on the insight
 * workbench canvas, to draw axes with readable titles.
 *
 * This component is self-contained: it fetches the insight and creates
 * the DuckDB view if needed using useInsightView. This unifies the approach
 * with insight detail pages - same hook, same caching, same view creation.
 *
 * The boundary lives HERE rather than at each callsite so no consumer can
 * mount a preview without containment: the home page renders three of these,
 * and before the boundary one bad encoding replaced that whole page (GH #289).
 * A boundary cannot catch its own render, hence the inner component.
 */
export function VisualizationPreview(props: VisualizationPreviewProps) {
  return (
    <VisualizationErrorBoundary
      resetKey={`${props.visualization.id}:${props.visualization.updatedAt ?? ""}`}
      fallback={props.fallback}
    >
      {props.materialization ? (
        <SharedVisualizationPreview
          {...props}
          materialization={props.materialization}
        />
      ) : (
        <VisualizationPreviewContent {...props} />
      )}
    </VisualizationErrorBoundary>
  );
}

function SharedVisualizationPreview(
  props: VisualizationPreviewProps & {
    materialization: NonNullable<VisualizationPreviewProps["materialization"]>;
  },
) {
  const provided = props.materialization;
  const presentation = buildChartPresentation(
    provided.insight,
    props.visualization.encoding,
    props.visualization.visualizationType,
  );
  return presentation ? (
    <ChartPresentationPreview {...props} presentation={presentation} />
  ) : (
    <ResolvedVisualizationPreview
      {...props}
      insight={provided.insight}
      dataTable={provided.dataTable}
      instanceAwareFields={provided.resolvedFields}
      viewName={provided.dataFrameId}
      isReady={provided.isReady}
      error={provided.error}
      isLoadingInsight={false}
    />
  );
}
function ChartPresentationPreview(
  props: VisualizationPreviewProps & {
    materialization: NonNullable<VisualizationPreviewProps["materialization"]>;
    presentation: InsightPresentation;
  },
) {
  const provided = props.materialization;
  const result = useInsightPagination({
    insight: provided.insight,
    showModelPreview: false,
    enabled: provided.isReady,
    runtime: provided.runtime,
    presentation: props.presentation,
  });
  return (
    <ResolvedVisualizationPreview
      {...props}
      insight={provided.insight}
      dataTable={provided.dataTable}
      instanceAwareFields={result.resolvedFields}
      viewName={result.dataFrameId}
      isReady={provided.isReady && result.isReady}
      error={provided.error ?? result.error}
      isLoadingInsight={false}
      presentationApplied
    />
  );
}

/**
 * Draws a chart from definitions that may not be saved, such as the ones a
 * draft proposes, as a dashboard will draw them. The result is computed for
 * this view only and never becomes the insight's saved result.
 */
export function UnsavedVisualizationPreview(props: {
  visualization: Visualization;
  insight: Insight;
  dataTable: DataTable | undefined;
  /** Name a metric's column in axis titles, joined tables' fields included. */
  metricLabelFields: Field[];
  height: number;
  fallback: React.ReactNode;
}) {
  const { visualization, insight, fallback } = props;
  return (
    <VisualizationErrorBoundary
      resetKey={JSON.stringify([visualization, insight])}
      fallback={fallback}
    >
      <UnsavedVisualizationPreviewContent {...props} />
    </VisualizationErrorBoundary>
  );
}

function UnsavedVisualizationPreviewContent({
  visualization: definition,
  insight,
  dataTable,
  metricLabelFields,
  height,
  fallback,
}: Parameters<typeof UnsavedVisualizationPreview>[0]) {
  const visualization = useMemo(
    () => ({
      ...definition,
      encoding: reportEncoding(
        definition.encoding ?? {},
        insight,
        undefined,
        dataTable?.fields ?? [],
        definition.visualizationType,
      ),
    }),
    [definition, insight, dataTable?.fields],
  );
  const presentation = useMemo(
    () =>
      buildChartPresentation(
        insight,
        visualization.encoding,
        visualization.visualizationType,
      ),
    [insight, visualization],
  );
  const result = useInsightPagination({
    insight,
    showModelPreview: true,
    presentation,
  });
  return (
    <ResolvedVisualizationPreview
      visualization={visualization}
      height={height}
      fallback={fallback}
      thumbnail={false}
      columnDisplayNames={result.columnDisplayNames}
      metricLabelFields={metricLabelFields}
      insight={insight}
      dataTable={dataTable}
      instanceAwareFields={result.resolvedFields}
      viewName={result.dataFrameId}
      isReady={result.isReady}
      error={result.error}
      isLoadingInsight={false}
      presentationApplied={Boolean(presentation)}
    />
  );
}

function VisualizationPreviewContent({
  visualization,
  height = PREVIEW_HEIGHT,
  fallback = null,
  thumbnail = true,
  columnDisplayNames,
  metricLabelFields,
  overrides,
  reportCell = false,
  onRestyle,
}: VisualizationPreviewProps) {
  // Fetch the insight for this visualization
  const { data: insight, isLoading: isLoadingInsight } = queryStatus(
    useQuery({
      query: api.app.getInsight,
      args: { id: visualization.insightId },
    }),
  );

  // Fetch data tables for encoding resolution
  const { data: dataTables = [] } = queryStatus(
    useArtifactList({ query: api.app.listDataTables, args: {} }),
  );

  // Find the data table for this insight (React Compiler memoizes this).
  const dataTable =
    insight?.source.sourceType === "dataTable"
      ? dataTables.find((t) => t.id === insight.source.sourceId)
      : undefined;

  // Build a minimal insight shape for hook consumption (joins only; no
  // selectedFields/metrics/filters — preview renders raw model data).
  const insightForView = useMemo((): Insight | null => {
    if (!insight) return null;
    return {
      id: insight.id,
      name: insight.name,
      source: insight.source,
      joins: insight.joins,
    } as Insight;
  }, [insight]);

  // Filters on an insight-sourced Insight resolve against its upstream
  // fields, so the Insight list is needed only when there are overrides.
  const { data: insights = [] } = queryStatus(
    useArtifactList({
      query: api.app.listInsights,
      args: overrides ? {} : "skip",
    }),
  );
  const dashboardRuntime = useMemo(
    () =>
      insight && overrides
        ? resolveDashboardRuntime(insight, dataTables, overrides, insights)
        : {},
    [insight, dataTables, overrides, insights],
  );
  // A report cell draws its chart the way the report does: a pivot the chart
  // leaves uncoloured becomes its color, so groups are not merged.
  const encoding = useMemo(
    () =>
      reportCell && insight
        ? reportEncoding(
            visualization.encoding ?? {},
            insight,
            dashboardRuntime.runtime,
            dataTable?.fields ?? [],
            visualization.visualizationType,
          )
        : visualization.encoding,
    [
      reportCell,
      insight,
      visualization.encoding,
      visualization.visualizationType,
      dashboardRuntime.runtime,
      dataTable?.fields,
    ],
  );
  const displayVisualization = useMemo(
    () =>
      encoding === visualization.encoding
        ? visualization
        : { ...visualization, encoding },
    [encoding, visualization],
  );

  // Resolve the saved Insight's current immutable server frame for Mosaic.
  const presentation = useMemo(
    () =>
      buildChartPresentation(
        insight,
        encoding,
        visualization.visualizationType,
      ),
    [insight, encoding, visualization.visualizationType],
  );
  const { viewName, isReady, error } = useInsightView(insight, {
    presentation,
    runtime: dashboardRuntime.runtime,
  });

  // Resolve instance-qualified fields for repeat-join insights so that
  // field:<uuid>_j1 encodings resolve to their SQL alias correctly. It runs
  // with the chart's runtime so both requests match and materialize once.
  const { resolvedFields: instanceAwareFields } = useInsightPagination({
    insight:
      insightForView ??
      ({ source: { sourceType: "dataTable", sourceId: "" } } as Insight),
    showModelPreview: false,
    enabled: !!insightForView,
    runtime: dashboardRuntime.runtime,
    presentation,
  });

  return (
    <ResolvedVisualizationPreview
      visualization={displayVisualization}
      height={height}
      fallback={fallback}
      thumbnail={thumbnail}
      columnDisplayNames={columnDisplayNames}
      metricLabelFields={metricLabelFields}
      onRestyle={onRestyle}
      insight={insight}
      dataTable={dataTable}
      instanceAwareFields={instanceAwareFields}
      viewName={viewName}
      isReady={isReady}
      error={
        // A settled query with no Insight (deleted, or the query failed)
        // never becomes ready: show the terminal state, not a spinner.
        !isLoadingInsight && !insight
          ? "This chart's data is no longer available."
          : error
      }
      isLoadingInsight={isLoadingInsight}
      presentationApplied={Boolean(presentation)}
    />
  );
}

function ResolvedVisualizationPreview({
  visualization,
  height = PREVIEW_HEIGHT,
  fallback = null,
  thumbnail = true,
  columnDisplayNames,
  metricLabelFields,
  onRestyle,
  insight,
  dataTable,
  instanceAwareFields,
  viewName,
  isReady,
  error,
  isLoadingInsight,
  presentationApplied = false,
}: Pick<
  VisualizationPreviewProps,
  | "visualization"
  | "height"
  | "fallback"
  | "thumbnail"
  | "columnDisplayNames"
  | "metricLabelFields"
  | "onRestyle"
> & {
  insight: Insight | null | undefined;
  dataTable: DataTable | undefined;
  instanceAwareFields: Field[];
  viewName: string | null;
  isReady: boolean;
  error: string | null;
  isLoadingInsight: boolean;
  presentationApplied?: boolean;
}) {
  // Resolve encoding against the saved Insight's materialized result frame.
  // - field:<uuid> → column name (e.g., "Product")
  // - metric:<uuid> → computed result alias (e.g., "metric_<uuid>")
  const resolvedEncoding = useMemo((): ChartEncoding => {
    if (
      !visualization.encoding ||
      !insight ||
      (!dataTable && instanceAwareFields.length === 0)
    ) {
      return {};
    }

    // Build resolution context with fields and metrics.
    // For repeat-joins, instanceAwareFields carries synthetic fields with
    // instance-suffixed IDs (e.g. `<uuid>_j1`) that match the SQL aliases
    // the model view emits. Fall back to bare table fields before the hook
    // resolves (initial render) or when there are no joins.
    const context = {
      fields:
        instanceAwareFields.length > 0
          ? instanceAwareFields
          : (dataTable?.fields ?? []),
      metrics: insight.metrics ?? [],
    };
    const sourceFields = metricLabelFields ?? dataTable?.fields ?? [];

    // Resolve prefixed IDs to SQL expressions
    const resolved = resolveReportChartEncoding(
      visualization.encoding,
      context,
      presentationApplied,
      visualization.visualizationType,
    );

    return {
      ...resolved,
      seriesOrder: visualization.encoding.seriesOrder,
      seriesColors: visualization.encoding.seriesColors,
      valueLabels: visualization.encoding.valueLabels,
      legend: visualization.encoding.legend,
      areaFill: visualization.encoding.areaFill,
      xType: visualization.encoding.xType,
      yType: visualization.encoding.yType,
      // Pass through date transforms for temporal bar charts
      xTransform: visualization.encoding.xTransform,
      yTransform: visualization.encoding.yTransform,
      xLabel: encodingLabel(
        visualization.encoding.x,
        context.fields,
        sourceFields,
        context.metrics,
        columnDisplayNames,
      ),
      yLabel: encodingLabel(
        visualization.encoding.y,
        context.fields,
        sourceFields,
        context.metrics,
        columnDisplayNames,
      ),
      colorLabel: encodingLabel(
        visualization.encoding.color,
        context.fields,
        sourceFields,
        context.metrics,
        columnDisplayNames,
      ),
      sizeLabel: encodingLabel(
        visualization.encoding.size,
        context.fields,
        sourceFields,
        context.metrics,
        columnDisplayNames,
      ),
    };
  }, [
    visualization.encoding,
    visualization.visualizationType,
    dataTable,
    insight,
    instanceAwareFields,
    presentationApplied,
    columnDisplayNames,
    metricLabelFields,
  ]);

  const detailRowsOnly = Boolean(
    !presentationApplied &&
    insight?.reporting?.totals &&
    insight.selectedFields.length &&
    insight.metrics.length,
  );
  const { isChecking, density } = useChartDensity({
    tableName: isReady ? viewName : null,
    visualizationType: visualization.visualizationType,
    encoding: resolvedEncoding,
    detailRowsOnly,
  });

  // Error state — checked BEFORE the loading guard so that view-creation errors
  // that leave `isReady=false` reach a terminal UI instead of spinning forever.
  //
  // Guard: `!isLoadingInsight` prevents stale-error bleed-through. When the
  // visualization prop changes to a new insight that is still loading, the prior
  // useInsightView error persists briefly (the hook resets it only when
  // createView succeeds). Without this guard, a stale error from insight A
  // would flash "Failed to load" while insight B is being fetched.
  if (!isLoadingInsight && error) {
    return (
      fallback ?? (
        <div className="flex h-full w-full items-center justify-center bg-neutral-bg-muted/50 text-xs text-neutral-fg-subtle">
          <span>Failed to load</span>
        </div>
      )
    );
  }

  // Loading state — waiting for insight data or view creation.
  // Only reached when there is no error (or isLoadingInsight is true, in which
  // case any prior error is stale and the spinner is the correct state).
  if (isLoadingInsight || !isReady || !viewName) {
    return <PreviewLoading />;
  }

  // Check if encoding has required data channels (x or y)
  // Visualizations created before the encoding fix may be missing these
  const hasValidEncoding = resolvedEncoding.x || resolvedEncoding.y;

  // Show distinct terminal UI for missing encoding — callers that omit `fallback`
  // get the inline "Encoding missing" text here, not a spinner.
  if (!hasValidEncoding) {
    return (
      fallback ?? (
        <div className="flex h-full w-full items-center justify-center bg-neutral-bg-muted/50 text-xs text-neutral-fg-subtle">
          <span>Encoding missing</span>
        </div>
      )
    );
  }

  if (isChecking) return <PreviewLoading />;
  if (density?.tooDense)
    return (
      <div style={{ height: height === "container" ? "100%" : height }}>
        <DenseChartNotice
          chart={visualization}
          density={density}
          compact={thumbnail}
          onRestyle={onRestyle}
        />
      </div>
    );

  return (
    <div
      className="h-full w-full overflow-hidden"
      style={{ height: height === "container" ? "100%" : height }}
    >
      <Chart
        detailRowsOnly={detailRowsOnly}
        tableName={viewName}
        visualizationType={visualization.visualizationType}
        encoding={resolvedEncoding}
        measureFormats={reportMeasureFormats(insight)}
        width="container"
        height="container"
        preview={thumbnail}
        className="h-full w-full"
      />
    </div>
  );
}
