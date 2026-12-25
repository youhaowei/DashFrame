import { SeriesColors } from "./config-panel/SeriesColors";
import { AxisSelectField } from "@/components/visualizations/AxisSelectField";
import { useVisualizationEncodingChange } from "@/components/visualizations/useVisualizationEncodingChange";
import {
  extractColumnAliasComponents,
  fieldIdToColumnAlias,
  getMetricDisplayLabel,
} from "@dashframe/engine";
import type {
  ChartAppearance,
  ColumnAnalysis,
  CompiledInsight,
  DataFrameColumn,
  DataTable,
  Field,
  UUID,
  Visualization,
  VisualizationType,
} from "@dashframe/types";
import {
  CHART_APPEARANCE,
  CHART_TYPE_METADATA,
  fieldEncoding,
  metricEncoding,
  parseEncoding,
} from "@dashframe/types";
import {
  CHART_ICONS,
  OverlayScrollArea,
  SegmentedControl,
  SelectField,
  WorkbenchJumpBar,
  WorkbenchPaneHeader,
  WorkbenchPaneSection,
  useWorkbenchPaneSections,
} from "@dashframe/ui";
import { Button, Tooltip, cn } from "@wystack/ui-react";
import { BarChart3, Crosshair, SlidersHorizontal } from "lucide-react";
import { Fragment, useCallback, useMemo } from "react";
import { toast } from "sonner";

const VISUALIZATION_SECTION_IDS = [
  "chart-type",
  "encodings",
  "appearance",
] as const;
type VisualizationSection = (typeof VISUALIZATION_SECTION_IDS)[number];

const VISUALIZATION_SECTIONS = [
  { id: "chart-type", label: "Chart type", icon: BarChart3 },
  { id: "encodings", label: "Encodings", icon: Crosshair },
  { id: "appearance", label: "Appearance", icon: SlidersHorizontal },
] as const;

const APPEARANCE_LABELS: Record<ChartAppearance, string> = {
  valueLabels: "Values",
  legend: "Legend",
  areaFill: "Fill",
};

/** The appearance settings that change how this chart is drawn. */
function appearanceSettings(
  chartType: VisualizationType,
  hasColor: boolean,
): ChartAppearance[] {
  const isBar = chartType === "barY" || chartType === "barX";
  const settings: ChartAppearance[] = [];
  if (isBar) settings.push("valueLabels");
  if (hasColor && CHART_TYPE_METADATA[chartType].channels.includes("color"))
    settings.push("legend");
  if (chartType === "areaY") settings.push("areaFill");
  return settings;
}

export const INSIGHT_CANVAS_CHART_TYPES: VisualizationType[] = [
  "barY",
  "barX",
  "line",
  "areaY",
  "dot",
  "hexbin",
  "heatmap",
  "raster",
];

/** What an unavailable chart type is missing, after "Line: needs …". */
const CHART_TYPE_NEEDS: Record<VisualizationType, string> = {
  barY: "a text or date field and a metric",
  barX: "a text or date field and a metric",
  line: "a date or number field and a metric",
  areaY: "a date or number field and a metric",
  dot: "two number or date columns",
  hexbin: "two number or date columns",
  heatmap: "two number or date columns",
  raster: "two number or date columns",
};

interface VisualizationConfigPanelProps {
  frameId?: string | null;
  activeChartType: VisualizationType;
  availableChartTypes: ReadonlySet<VisualizationType>;
  /** The most rows a scatter plot draws, set when the result has more. */
  exceededDotRowLimit?: number;
  /** Validates a type change against the visualization's pending state. */
  canChangeChartType?: (
    visualization: Pick<Visualization, "visualizationType" | "encoding">,
    chartType: VisualizationType,
  ) => boolean;
  activeVisualization?: Visualization;
  compiledInsight: CompiledInsight;
  /** Color the chart takes from a pivoted field while its own color is unset. */
  pivotColor?: string;
  /**
   * The color a chart draws for the viewer's current field choices. The
   * frame holds only those fields, so series colors edit a saved color only
   * while the chart still draws it. Without it, the chart draws the saved one.
   */
  drawnColor?: (
    visualization: Pick<Visualization, "visualizationType" | "encoding">,
  ) => string | undefined;
  dataTable: DataTable;
  availableFields: Field[];
  metricLabelFields?: Field[];
  availableColumns: DataFrameColumn[];
  columnDisplayNames: Record<string, string>;
  columnAnalysis: ColumnAnalysis[];
  encodingsError?: boolean;
  onRetryEncodings?: () => void;
  onPendingVisualizationChange?: (pending: boolean) => void;
  updateVisualization: (args: {
    id: UUID;
    updates: Partial<
      Pick<Visualization, "visualizationType" | "encoding" | "spec">
    >;
  }) => Promise<unknown>;
}

/**
 * Encodings as one flat grid: a short fixed label column (X, Y, Color, Size)
 * beside compact controls, so every channel lines up whatever the pane width.
 */
function EncodingGrid({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid min-w-0 grid-cols-[72px_minmax(0,1fr)] items-start gap-x-2 gap-y-1.5">
      {children}
    </div>
  );
}

function SavedEncodings({
  visualization,
  compiledInsight,
  pivotColor,
  availableFields,
  metricLabelFields,
  availableColumns,
  columnDisplayNames,
  columnAnalysis,
  onEncodingChange,
}: Pick<
  VisualizationConfigPanelProps,
  | "compiledInsight"
  | "pivotColor"
  | "availableFields"
  | "metricLabelFields"
  | "availableColumns"
  | "columnDisplayNames"
  | "columnAnalysis"
> & {
  visualization: Visualization;
  onEncodingChange: (
    field: "x" | "y" | "color" | "size",
    value: string,
  ) => void;
}) {
  const encodingsReady = columnAnalysis.length > 0;
  const options = useMemo(() => {
    const result: Array<{ label: string; value: string }> =
      compiledInsight.dimensions.map((field) => ({
        label: columnDisplayNames[fieldIdToColumnAlias(field.id)] ?? field.name,
        value: fieldEncoding(field.id as UUID),
      }));
    const added = new Set(result.map((option) => option.value));
    for (const field of availableFields) {
      const value = fieldEncoding(field.id as UUID);
      if (added.has(value)) continue;
      const components = extractColumnAliasComponents(
        fieldIdToColumnAlias(field.id),
      );
      if (!components || components.instanceIndex === 0) continue;
      result.push({
        label: columnDisplayNames[fieldIdToColumnAlias(field.id)] ?? field.name,
        value,
      });
      added.add(value);
    }
    result.push(
      ...compiledInsight.metrics.map((metric) => ({
        label: getMetricDisplayLabel(
          metric,
          metricLabelFields ?? availableFields,
          columnDisplayNames,
        ),
        value: metricEncoding(metric.id),
      })),
    );
    return result;
  }, [
    availableFields,
    metricLabelFields,
    columnDisplayNames,
    compiledInsight.dimensions,
    compiledInsight.metrics,
  ]);

  const pivotLabel = options.find(
    (option) => option.value === pivotColor,
  )?.label;

  return (
    <>
      <EncodingGrid>
        <AxisSelectField
          layout="inline"
          label="X"
          value={visualization.encoding?.x || ""}
          onChange={(value) => onEncodingChange("x", value)}
          placeholder="None"
          disabled={!encodingsReady}
          axis="x"
          chartType={visualization.visualizationType}
          columnAnalysis={columnAnalysis}
          compiledInsight={compiledInsight}
          availableFields={availableFields}
          metricLabelFields={metricLabelFields}
          availableColumns={availableColumns}
          columnDisplayNames={columnDisplayNames}
          otherAxisColumn={visualization.encoding?.y}
        />
        <AxisSelectField
          layout="inline"
          label="Y"
          value={visualization.encoding?.y || ""}
          onChange={(value) => onEncodingChange("y", value)}
          placeholder="None"
          disabled={!encodingsReady}
          axis="y"
          chartType={visualization.visualizationType}
          columnAnalysis={columnAnalysis}
          compiledInsight={compiledInsight}
          availableFields={availableFields}
          metricLabelFields={metricLabelFields}
          availableColumns={availableColumns}
          columnDisplayNames={columnDisplayNames}
          otherAxisColumn={visualization.encoding?.x}
        />
        <SelectField
          layout="inline"
          label="Color"
          value={visualization.encoding?.color || ""}
          onChange={(value) => onEncodingChange("color", value)}
          onClear={() => onEncodingChange("color", "")}
          options={options}
          placeholder={pivotLabel ?? "None"}
          disabled={!encodingsReady}
        />
        {pivotLabel && !visualization.encoding?.color && (
          <p className="col-start-2 -mt-0.5 text-[11px] leading-4 text-neutral-fg-subtle">
            Color follows the {pivotLabel} pivot.
          </p>
        )}
        {visualization.visualizationType === "dot" && (
          <SelectField
            layout="inline"
            label="Size"
            value={visualization.encoding?.size || ""}
            onChange={(value) => onEncodingChange("size", value)}
            onClear={() => onEncodingChange("size", "")}
            options={options}
            placeholder="None"
            disabled={!encodingsReady}
          />
        )}
      </EncodingGrid>
      {!encodingsReady && (
        <p className="mt-2 text-[11px] leading-4 text-neutral-fg-subtle">
          Loading encoding options…
        </p>
      )}
    </>
  );
}

export function VisualizationConfigPanel({
  frameId,
  activeChartType,
  availableChartTypes,
  exceededDotRowLimit,
  canChangeChartType,
  activeVisualization,
  compiledInsight,
  pivotColor,
  drawnColor,
  dataTable,
  availableFields,
  metricLabelFields,
  availableColumns,
  columnDisplayNames,
  columnAnalysis,
  encodingsError = false,
  onRetryEncodings,
  onPendingVisualizationChange,
  updateVisualization,
}: VisualizationConfigPanelProps) {
  const handleEncodingUpdateError = useCallback(
    () => toast.error("Failed to update chart encodings"),
    [],
  );
  const {
    changeAppearance,
    changeEncoding,
    changeType,
    effectiveVisualization,
  } = useVisualizationEncodingChange({
    visualization: activeVisualization,
    dataTable,
    columnAnalysis,
    compiledInsight,
    updateVisualization,
    onUpdateError: handleEncodingUpdateError,
    onPendingChange: onPendingVisualizationChange,
    canChangeType: canChangeChartType,
  });
  const savedEncoding = effectiveVisualization?.encoding;
  const appearance = activeVisualization
    ? appearanceSettings(
        activeChartType,
        !!(savedEncoding?.color ?? pivotColor),
      )
    : [];
  const changedCount = appearance.filter((key) => savedEncoding?.[key]).length;
  const sections = VISUALIZATION_SECTIONS.filter(
    ({ id }) => id !== "appearance" || appearance.length > 0,
  );
  const {
    openSections,
    allCollapsed,
    setSectionOpen,
    jumpToSection,
    toggleAll,
    registerSection,
    viewportRef,
    jumpBarRef,
    overflowing,
  } = useWorkbenchPaneSections(
    VISUALIZATION_SECTION_IDS,
    true,
    sections.map(({ id }) => id),
  );
  const handleEncodingChange = (
    field: "x" | "y" | "color" | "size",
    value: string,
  ) => {
    changeEncoding(field, value).catch(() =>
      toast.error("Failed to update chart encodings"),
    );
  };
  const selectedMetadata = CHART_TYPE_METADATA[activeChartType];
  const handleChartTypeChange = (chartType: VisualizationType) => {
    if (!activeVisualization || !availableChartTypes.has(chartType)) return;
    changeType(chartType).catch(() =>
      toast.error("Failed to update chart type"),
    );
  };

  const renderSection = (
    id: VisualizationSection,
    summary: string,
    children: React.ReactNode,
  ) => {
    const section = VISUALIZATION_SECTIONS.find((item) => item.id === id)!;
    return (
      <WorkbenchPaneSection
        key={id}
        ref={registerSection(id)}
        title={section.label}
        icon={section.icon}
        open={openSections[id]}
        summary={summary}
        onOpenChange={(open) => setSectionOpen(id, open)}
      >
        {children}
      </WorkbenchPaneSection>
    );
  };
  let encodingContent: React.ReactNode;
  if (activeVisualization && encodingsError) {
    encodingContent = (
      <div className="space-y-2 text-[11px] leading-4 text-neutral-fg-subtle">
        <p>Couldn't load encoding options.</p>
        {onRetryEncodings && (
          <Button
            label="Retry"
            size="sm"
            variant="outline"
            onClick={onRetryEncodings}
          />
        )}
      </div>
    );
  } else if (activeVisualization && effectiveVisualization) {
    const colorEncoding = effectiveVisualization.encoding?.color;
    const parsedColor = parseEncoding(colorEncoding);
    const seriesColumn =
      colorEncoding &&
      parsedColor?.type === "field" &&
      selectedMetadata.channels.includes("color")
        ? fieldIdToColumnAlias(parsedColor.id)
        : undefined;
    // A viewer's field choice can rebind the color to a field the saved chart
    // doesn't use. The frame then lacks the saved column, and the chart drops
    // the saved series colors.
    const colorReplaced =
      !!drawnColor && drawnColor(effectiveVisualization) !== colorEncoding;
    // After a reset the encoding returns before the new frame does; querying
    // the stale frame for the saved column would fail.
    const seriesColumnReady = availableColumns.some(
      (column) => column.name === seriesColumn,
    );
    encodingContent = (
      <>
        <SavedEncodings
          visualization={{ ...activeVisualization, ...effectiveVisualization }}
          compiledInsight={compiledInsight}
          pivotColor={pivotColor}
          availableFields={availableFields}
          metricLabelFields={metricLabelFields}
          availableColumns={availableColumns}
          columnDisplayNames={columnDisplayNames}
          columnAnalysis={columnAnalysis}
          onEncodingChange={handleEncodingChange}
        />
        {seriesColumn && colorReplaced && (
          <p className="mt-3 text-[11px] leading-4 text-neutral-fg-subtle">
            Series colors follow the saved Color field. Reset the viewer field
            choices to edit them.
          </p>
        )}
        {frameId &&
          colorEncoding &&
          seriesColumn &&
          !colorReplaced &&
          seriesColumnReady && (
            <SeriesColors
              key={frameId + colorEncoding}
              frameId={frameId}
              column={seriesColumn}
              entries={effectiveVisualization.encoding?.seriesColors}
              seriesOrder={effectiveVisualization.encoding?.seriesOrder}
              onOrderChange={(order) =>
                changeEncoding("color", colorEncoding, { order }).catch(
                  handleEncodingUpdateError,
                )
              }
              onChange={(value, color) =>
                changeEncoding("color", colorEncoding, { value, color }).catch(
                  handleEncodingUpdateError,
                )
              }
            />
          )}
      </>
    );
  } else if (activeVisualization) {
    encodingContent = (
      <p className="text-[11px] leading-4 text-neutral-fg-subtle">
        Loading encoding options…
      </p>
    );
  }

  return (
    <div className="flex h-full min-w-0 flex-col bg-neutral-bg text-xs">
      <WorkbenchPaneHeader title="Visualization" jumpBarRef={jumpBarRef}>
        {(overflowing || allCollapsed) && (
          <WorkbenchJumpBar
            items={sections}
            onJump={(id) => jumpToSection(id as VisualizationSection)}
            allCollapsed={allCollapsed}
            onToggleAll={toggleAll}
          />
        )}
      </WorkbenchPaneHeader>
      <OverlayScrollArea className="min-h-0 flex-1" viewportRef={viewportRef}>
        <div className="px-3 pb-3">
          {renderSection(
            "chart-type",
            selectedMetadata.displayName,
            <>
              {/* One segmented control: the chosen type is a lifted fill, an
                  unavailable one recedes to 30% and its tooltip says why. */}
              <div
                role="group"
                aria-label="Chart type"
                className="grid grid-cols-4 gap-0.5 rounded-lg bg-neutral-bg-muted p-0.5"
              >
                {INSIGHT_CANVAS_CHART_TYPES.map((chartType) => {
                  const Icon = CHART_ICONS[chartType];
                  const selected = chartType === activeChartType;
                  const available = availableChartTypes.has(chartType);
                  const name = CHART_TYPE_METADATA[chartType].displayName;
                  const needs =
                    chartType === "dot" && exceededDotRowLimit
                      ? `${exceededDotRowLimit.toLocaleString("en-US")} rows or fewer`
                      : CHART_TYPE_NEEDS[chartType];
                  const tooltip = available ? name : `${name}: needs ${needs}`;
                  return (
                    <Tooltip key={chartType} content={tooltip}>
                      <button
                        type="button"
                        aria-label={name}
                        aria-description={
                          available ? undefined : `Needs ${needs}`
                        }
                        aria-pressed={selected}
                        aria-disabled={!available && !selected}
                        onClick={() => handleChartTypeChange(chartType)}
                        className={cn(
                          "grid h-8 w-full place-items-center rounded-md transition-[background-color,color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-neutral-ring focus-visible:outline-none motion-reduce:transition-none",
                          selected
                            ? "bg-neutral-bg text-neutral-fg shadow-[var(--shadow-xs)] dark:bg-neutral-bg-bold"
                            : "text-neutral-fg-subtle hover:bg-neutral-bg/60 hover:text-neutral-fg dark:hover:bg-neutral-fg/[0.06]",
                          !available &&
                            !selected &&
                            "cursor-not-allowed opacity-30 hover:bg-transparent hover:text-neutral-fg-subtle dark:hover:bg-transparent",
                        )}
                      >
                        <Icon size={16} aria-hidden />
                      </button>
                    </Tooltip>
                  );
                })}
              </div>
              <p className="px-0.5 pt-2 text-[11px] leading-4 text-neutral-fg-subtle">
                <span className="font-medium text-neutral-fg">
                  {selectedMetadata.displayName}
                </span>
                <span aria-hidden="true"> · </span>
                {selectedMetadata.description}
              </p>
            </>,
          )}
          {renderSection(
            "encodings",
            activeVisualization ? "Editable" : "Read-only",
            encodingContent,
          )}
          {appearance.length > 0 &&
            renderSection(
              "appearance",
              changedCount > 0 ? `${changedCount} changed` : "Default",
              <EncodingGrid>
                {appearance.map((key) => (
                  <Fragment key={key}>
                    <span className="leading-7 text-neutral-fg-subtle">
                      {APPEARANCE_LABELS[key]}
                    </span>
                    <SegmentedControl
                      label={APPEARANCE_LABELS[key]}
                      className="justify-self-start"
                      value={savedEncoding?.[key] ?? CHART_APPEARANCE[key][0]}
                      options={CHART_APPEARANCE[key].map((value) => ({
                        value,
                        label: value[0]!.toUpperCase() + value.slice(1),
                      }))}
                      onValueChange={(value) => {
                        changeAppearance(key, value).catch(() =>
                          toast.error("Failed to update chart appearance"),
                        );
                      }}
                    />
                  </Fragment>
                ))}
              </EncodingGrid>,
            )}
        </div>
      </OverlayScrollArea>
    </div>
  );
}
