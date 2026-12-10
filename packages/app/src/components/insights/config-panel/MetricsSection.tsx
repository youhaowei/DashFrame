import { AGGREGATIONS } from "@dashframe/types";
import type {
  AggregationType,
  DataTable,
  InsightMetric,
  MeasureContract,
  UUID,
} from "@dashframe/types";
import { METRIC_CONTRACTS } from "@dashframe/connector-ga4/catalogue";
import {
  SortableList,
  WorkbenchAddRow,
  WorkbenchChip,
  WorkbenchChipLabel,
  type SortableListItem,
} from "@dashframe/ui";
import {
  Alert,
  AlertDescription,
  Button,
  Input,
  Label,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@wystack/ui-react";
import { MoreIcon } from "@wystack/ui-react/icons";
import {
  fieldIdToColumnAlias,
  isGeneratedColumnLabel,
} from "@dashframe/engine";
import { Sigma } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  MeasureCalculationFields,
  type MeasureOptions,
} from "./MeasureCalculationFields";
import { metricColumnNameForSave } from "./metric-formula";
import { ViewerChoiceCheckbox, ViewerChoiceMark } from "./ViewerChoice";
import { useSaveDismissGuard, useSavingFlag } from "./use-save-dismiss-guard";

interface MetricSortableItem extends SortableListItem {
  metric: InsightMetric;
}

const AGGREGATION_LABELS: Record<AggregationType, string> = {
  sum: "Sum",
  avg: "Average",
  count: "Count",
  min: "Minimum",
  max: "Maximum",
  count_distinct: "Count distinct",
};
const AGGREGATION_OPTIONS = AGGREGATIONS.map((value) => ({
  value,
  label: AGGREGATION_LABELS[value],
})).sort((a, b) => Number(b.value === "count") - Number(a.value === "count"));

type MetricField = { id: string; columnName?: string; name: string };
type ColumnDisplayNames = Readonly<Record<string, string>>;
type SavedMeasure = { id: string; name: string };

function isNumericMetricField(field: { type: string }): boolean {
  return ["number", "integer", "float", "decimal"].includes(
    field.type.toLowerCase(),
  );
}

// A metric's columnName is either the field's own column or, for metrics
// pinned from a chart suggestion, the internal field_<uuid>[_jN] alias — which
// must never reach the screen. Base fields match by either form, as
// VisualizationConfigPanel does. Anything else (a joined field, or one joined
// more than once) is named by the suggestion model's column display names,
// which resolve join instances the same way the SQL that assigned them does.
export function metricFieldLabel(
  columnName: string | undefined,
  fields: readonly MetricField[],
  columnDisplayNames: ColumnDisplayNames,
): string | undefined {
  if (!columnName) return undefined;
  const field = fields.find(
    (candidate) =>
      candidate.columnName === columnName ||
      fieldIdToColumnAlias(candidate.id) === columnName,
  );
  if (field) return field.name;
  const label = columnDisplayNames[columnName];
  return label && !isGeneratedColumnLabel(label) ? label : undefined;
}

export function metricDescription(
  metric: InsightMetric,
  fields: readonly MetricField[],
  columnDisplayNames: ColumnDisplayNames,
): string {
  if (metric.expression) {
    return metric.expression.kind === "binary" &&
      metric.expression.operator === "divide"
      ? "ratio"
      : "formula";
  }
  if (metric.aggregation === "count" && !metric.columnName) return "count";
  const resolved = metricFieldLabel(
    metric.columnName,
    fields,
    columnDisplayNames,
  );
  const fieldName =
    resolved ??
    (isGeneratedColumnLabel(metric.columnName)
      ? ""
      : (metric.columnName ?? ""));
  return fieldName
    ? `${metric.aggregation} · ${fieldName}`
    : metric.aggregation;
}

function autoMetricName(
  aggregation: AggregationType,
  columnName: string,
  dataTable: DataTable,
): string {
  if (aggregation === "count" && !columnName) return "Count";
  const field = dataTable.fields?.find(
    (candidate) => candidate.columnName === columnName,
  );
  if (!field) return "";
  const prefix: Record<AggregationType, string> = {
    sum: "Total",
    avg: "Average",
    count: "Count",
    min: "Minimum",
    max: "Maximum",
    count_distinct: "Unique",
  };
  return `${prefix[aggregation]} ${field.name}`;
}

// Only the GA4 connector sets field scopes today, so a scoped field marks a
// GA4 table (v1 date-only tables included, once the startup repair has
// backfilled their scopes). Source provenance on the table replaces this once
// Convex records the table origin.
function hasConnectorScopes(dataTable: DataTable): boolean {
  return dataTable.fields?.some((field) => field.scope !== undefined) === true;
}

function defaultMeasureContract(
  dataTable: DataTable,
  columnName: string,
  aggregation: AggregationType,
): MeasureContract | undefined {
  const saved = dataTable.metrics?.find(
    (measure) =>
      measure.columnName === columnName &&
      measure.aggregation === aggregation &&
      measure.expression === undefined &&
      measure.contract !== undefined,
  );
  if (saved?.contract) return saved.contract;
  if (!hasConnectorScopes(dataTable)) return undefined;
  // Only a plain sum over a known GA4 metric carries a connector default.
  return aggregation === "sum" ? METRIC_CONTRACTS[columnName] : undefined;
}

/**
 * Whether a plain sum of this column is a valid metric as saved: no measure
 * contract, or an additive one. A ratio needs an expression and a
 * non-additive measure cannot be summed, so neither makes a one-click metric.
 */
export function isPlainSumColumn(
  dataTable: DataTable,
  columnName: string,
): boolean {
  const contract = defaultMeasureContract(dataTable, columnName, "sum");
  return !contract || contract.kind === "additive";
}

/**
 * A new metric as the add-metric popover saves it when its name is left to
 * default: "Count" for a row count, "Total Sales" for a sum, carrying the
 * table's measure contract. Shared with the empty chart's starter so a
 * one-click metric is the same metric a picked one would be.
 */
export function buildDefaultMetric(
  dataTable: DataTable,
  aggregation: AggregationType,
  columnName = "",
): InsightMetric {
  const savedColumnName = metricColumnNameForSave(aggregation, columnName);
  const contract = savedColumnName
    ? defaultMeasureContract(dataTable, savedColumnName, aggregation)
    : undefined;
  return {
    id: crypto.randomUUID() as UUID,
    name: autoMetricName(aggregation, columnName, dataTable),
    sourceTable: dataTable.id,
    columnName: savedColumnName,
    aggregation,
    ...(contract ? { contract } : {}),
  };
}

function measureContractDescription(
  contract: MeasureContract | undefined,
): string | undefined {
  if (!contract) return undefined;
  if (contract.kind === "non-additive")
    return "Not additive across weeks or channels";
  if (
    contract.kind === "additive" &&
    contract.additiveOver?.includes("time") &&
    contract.additiveOver.includes("session")
  )
    return "Additive across weeks and channels";
  return undefined;
}

function inheritedMeasureContract(
  metric: InsightMetric | undefined,
  expression: InsightMetric["expression"],
  dataTable: DataTable,
  columnName: string,
  aggregation: AggregationType,
): MeasureContract | undefined {
  if (metric || expression || !columnName) return undefined;
  return defaultMeasureContract(dataTable, columnName, aggregation);
}

function contractForSave(
  metric: InsightMetric | undefined,
  dataTable: DataTable,
  columnName: string | undefined,
  aggregation: AggregationType,
  expression: InsightMetric["expression"],
  inheritedContract: MeasureContract | undefined,
): MeasureContract | undefined {
  if (!metric) return inheritedContract;
  if (
    columnName === metric.columnName &&
    aggregation === metric.aggregation &&
    JSON.stringify(expression) === JSON.stringify(metric.expression)
  )
    return metric.contract;
  return !expression && columnName
    ? defaultMeasureContract(dataTable, columnName, aggregation)
    : undefined;
}

function MetricEditor({
  metrics,
  metric,
  dataTable,
  columnDisplayNames = {},
  dragHandle,
  onSave,
  onRemove,
  viewerChoice = false,
  onViewerChange,
  savedMeasures = [],
  onReuse,
  onSaveToSource,
}: {
  /** Definitions saved on the source that a new metric can start from. */
  savedMeasures?: readonly SavedMeasure[];
  onReuse?: (savedMeasureId: string) => Promise<void>;
  /** Saves a copy of this metric on the source for other reports. */
  onSaveToSource?: (metricId: string) => Promise<void>;
  /** Whether viewers can show or hide this metric. */
  viewerChoice?: boolean;
  onViewerChange?: (metricId: string, enabled: boolean) => Promise<void>;
  metrics: InsightMetric[];
  metric?: InsightMetric;
  dataTable: DataTable;
  /** Result column labels, used only to name a metric's column. */
  columnDisplayNames?: ColumnDisplayNames;
  dragHandle?: ReactNode;
  /**
   * Saves the definition. A viewer choice passed with it is written in the
   * same save, so the two are committed together or not at all.
   */
  onSave: (
    metric: InsightMetric,
    viewerChoice?: boolean,
  ) => Promise<void> | void;
  onRemove?: () => void;
}) {
  const [options, setOptions] = useState<MeasureOptions>({
    expression: metric?.expression,
    filters: metric?.filters,
    format: metric?.format,
  });
  const [open, setOpen] = useState(false);
  const [aggregation, setAggregation] = useState<AggregationType>(
    metric?.aggregation ?? "count",
  );
  const [columnName, setColumnName] = useState(metric?.columnName ?? "");
  const [nameDraft, setNameDraft] = useState(metric?.name ?? "");
  const [nameEdited, setNameEdited] = useState(Boolean(metric));
  const [viewer, setViewer] = useState(viewerChoice);
  const [error, setError] = useState<string | null>(null);
  const [measureValidationError, setMeasureValidationError] = useState<
    string | null
  >(null);
  const { setPending, isPending } = useSaveDismissGuard();
  const [isSaving, setIsSaving] = useSavingFlag(setPending);
  const fields = useMemo(
    () =>
      (dataTable.fields ?? []).filter(
        (field) => !field.name.startsWith("_") && field.columnName,
      ),
    [dataTable.fields],
  );
  const filteredFields =
    aggregation === "sum" || aggregation === "avg"
      ? fields.filter(isNumericMetricField)
      : fields;
  const name = nameEdited
    ? nameDraft
    : autoMetricName(aggregation, columnName, dataTable);
  const needsField = !options.expression && aggregation !== "count";
  const inheritedContract = inheritedMeasureContract(
    metric,
    options.expression,
    dataTable,
    columnName,
    aggregation,
  );
  const inheritedContractDescription =
    measureContractDescription(inheritedContract);

  const reset = () => {
    setOptions({
      expression: metric?.expression,
      filters: metric?.filters,
      format: metric?.format,
    });
    setAggregation(metric?.aggregation ?? "count");
    setColumnName(metric?.columnName ?? "");
    setNameDraft(metric?.name ?? "");
    setNameEdited(Boolean(metric));
    setViewer(viewerChoice);
    setError(null);
    setMeasureValidationError(null);
  };
  const close = () => {
    if (isPending()) return;
    setOpen(false);
    reset();
  };
  const save = async () => {
    if (!name.trim() || (needsField && !columnName)) return;
    if (measureValidationError) {
      setError(measureValidationError);
      return;
    }
    setIsSaving(true);
    setError(null);
    const viewerChanged = metric !== undefined && viewer !== viewerChoice;
    try {
      if (!metric || definitionChanged) {
        const nextColumnName = metricColumnNameForSave(aggregation, columnName);
        const contract = contractForSave(
          metric,
          dataTable,
          nextColumnName,
          aggregation,
          options.expression,
          inheritedContract,
        );
        const definition: InsightMetric = {
          id: metric?.id ?? (crypto.randomUUID() as UUID),
          name: name.trim(),
          sourceTable: metric?.sourceTable ?? dataTable.id,
          columnName: nextColumnName,
          aggregation,
          ...(contract ? { contract } : {}),
          ...options,
        };
        await (viewerChanged ? onSave(definition, viewer) : onSave(definition));
      } else if (viewerChanged) {
        await onViewerChange?.(metric.id, viewer);
      }
      setOpen(false);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Unknown error";
      setError(`Failed to save metric: ${message}`);
    } finally {
      setIsSaving(false);
    }
  };

  // Which secondary action is running, so only its control shows progress.
  const [activeAction, setActiveAction] = useState<"reuse" | "source" | null>(
    null,
  );
  // The overflow trigger is disabled while Save to source runs, so the menu
  // closing hands focus to nothing. After a failure the editor stays open;
  // focus goes back to the trigger once it is enabled again, ready to retry.
  const moreActionsRef = useRef<HTMLButtonElement>(null);
  const refocusMoreActions = useRef(false);
  useEffect(() => {
    if (!refocusMoreActions.current || isSaving) return;
    refocusMoreActions.current = false;
    moreActionsRef.current?.focus();
  }, [isSaving]);
  const runAction = async (
    kind: "reuse" | "source",
    action: () => Promise<void>,
    failure: string,
  ) => {
    setActiveAction(kind);
    setIsSaving(true);
    setError(null);
    try {
      await action();
      setOpen(false);
    } catch (cause) {
      // Keep the raw error for diagnosis, but never surface it directly —
      // it can be a WASM/Emscripten or other low-level runtime string.
      console.error(`${failure}:`, cause);
      setError(`${failure}. Try again.`);
      if (kind === "source") refocusMoreActions.current = true;
    } finally {
      setIsSaving(false);
      setActiveAction(null);
    }
  };

  const definitionChanged =
    metric === undefined ||
    JSON.stringify(options) !==
      JSON.stringify({
        expression: metric.expression,
        filters: metric.filters,
        format: metric.format,
      }) ||
    name.trim() !== metric.name ||
    aggregation !== metric.aggregation ||
    metricColumnNameForSave(aggregation, columnName) !==
      (metric.columnName || undefined);

  // Closing after Save to source would drop edits the user hasn't saved.
  const hasUnsavedChanges =
    metric !== undefined &&
    (definitionChanged ||
      viewer !== viewerChoice ||
      // A cleared or invalid draft value is an edit the definition can't
      // hold yet; saving the old definition would silently drop it.
      measureValidationError !== null);

  const trigger = metric ? (
    <WorkbenchChip
      dragHandle={dragHandle}
      icon={<Sigma className="h-3.5 w-3.5" />}
      open={open}
      content={
        <PopoverTrigger
          render={
            <button
              type="button"
              className="flex min-w-0 flex-1 rounded focus-visible:ring-2 focus-visible:ring-palette-primary focus-visible:outline-none"
              aria-label={`Edit ${metric.name}`}
            >
              <WorkbenchChipLabel
                title={metric.name}
                description={metricDescription(
                  metric,
                  fields,
                  columnDisplayNames,
                )}
              />
            </button>
          }
        />
      }
      trailing={
        viewerChoice ? (
          <ViewerChoiceMark label={`Viewers can show or hide ${metric.name}`} />
        ) : undefined
      }
      removeLabel={`Remove ${metric.name}`}
      onRemove={onRemove}
    />
  ) : (
    <PopoverTrigger render={<WorkbenchAddRow>Add metric</WorkbenchAddRow>} />
  );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
        else {
          reset();
          setOpen(true);
        }
      }}
    >
      {trigger}
      <PopoverContent
        aria-label={metric ? "Edit metric" : "Add metric"}
        align="start"
        // Never taller than the room the positioner finds, so a long editor
        // scrolls inside itself instead of running off the window's edge.
        className="max-h-[min(var(--available-height),36rem)] w-80 space-y-3 overflow-y-auto"
      >
        {error && (
          <Alert color="danger">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {!metric && onReuse && savedMeasures.length > 0 && (
          <>
            <div className="space-y-1.5">
              <Label htmlFor="metric-reuse-saved">
                Start from a saved metric
              </Label>
              <Select
                value={null}
                disabled={isSaving}
                onValueChange={(id) => {
                  if (id)
                    void runAction(
                      "reuse",
                      () => onReuse(id),
                      "Failed to add saved metric",
                    );
                }}
              >
                {/* Always unset: picking imports a new metric, so the well
                    shows its dashed empty outline and the slot reads as a choice. */}
                <SelectTrigger id="metric-reuse-saved">
                  <SelectValue placeholder="Choose a metric" />
                </SelectTrigger>
                <SelectContent>
                  {savedMeasures.map((saved) => (
                    <SelectItem key={saved.id} value={saved.id}>
                      {saved.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </>
        )}
        <MeasureCalculationFields
          value={options}
          onChange={setOptions}
          metrics={metrics.filter((candidate) => candidate.id !== metric?.id)}
          dataTable={dataTable}
          onValidationErrorChange={setMeasureValidationError}
          aggregate={
            <div className="flex gap-2">
              <Select
                value={aggregation}
                onValueChange={(value) => {
                  const next = value as AggregationType;
                  setAggregation(next);
                  const nextFields =
                    next === "sum" || next === "avg"
                      ? fields.filter(isNumericMetricField)
                      : fields;
                  if (
                    next === "count" ||
                    !nextFields.some((field) => field.columnName === columnName)
                  ) {
                    setColumnName("");
                  }
                }}
              >
                <SelectTrigger aria-label="Aggregation" className="w-32">
                  <SelectValue>
                    {AGGREGATION_OPTIONS.find(
                      (item) => item.value === aggregation,
                    )?.label ?? aggregation}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {AGGREGATION_OPTIONS.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select
                value={columnName}
                onValueChange={(value) => {
                  setColumnName(value ?? "");
                }}
                disabled={!needsField}
              >
                <SelectTrigger aria-label="Column" className="min-w-0 flex-1">
                  <SelectValue placeholder={needsField ? "Column" : "All rows"}>
                    {columnName
                      ? (metricFieldLabel(
                          columnName,
                          fields,
                          columnDisplayNames,
                        ) ?? columnName)
                      : undefined}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {filteredFields.map((field) => (
                    <SelectItem key={field.id} value={field.columnName!}>
                      {field.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          }
          name={
            <div className="space-y-1.5">
              <Label htmlFor={`metric-name-${metric?.id ?? "new"}`}>Name</Label>
              <Input
                id={`metric-name-${metric?.id ?? "new"}`}
                value={name}
                onChange={(event) => {
                  setNameEdited(true);
                  setNameDraft(event.target.value);
                }}
              />
            </div>
          }
        />
        {inheritedContractDescription && (
          <p className="text-xs text-neutral-fg-subtle">
            {inheritedContractDescription}
          </p>
        )}
        {metric && onViewerChange && (
          <ViewerChoiceCheckbox
            checked={viewer}
            onCheckedChange={setViewer}
            kind="metrics"
          />
        )}
        <div className="flex items-center justify-end gap-2">
          {metric &&
            onSaveToSource && (
              // A rarer action than Save, kept out of the button row.
              <DropdownMenu>
                <DropdownMenuTrigger
                  ref={moreActionsRef}
                  render={
                    <Button
                      label="More metric actions"
                      icon={MoreIcon}
                      iconOnly
                      variant="ghost"
                      size="sm"
                      loading={activeAction === "source"}
                      disabled={isSaving}
                      className="h-7 w-7 text-neutral-fg-subtle hover:text-neutral-fg"
                    />
                  }
                />
                <DropdownMenuContent align="start">
                  <DropdownMenuItem
                    disabled={hasUnsavedChanges}
                    onClick={() =>
                      void runAction(
                        "source",
                        () => onSaveToSource(metric.id),
                        "Failed to save metric to source",
                      )
                    }
                  >
                    <span className="flex flex-col">
                      <span>Save to source</span>
                      <span className="text-[11px] text-neutral-fg-subtle">
                        {hasUnsavedChanges
                          ? "Save your changes first"
                          : "Keep a copy on the source for other reports"}
                      </span>
                    </span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          <span className="flex-1" />
          <Button
            label="Cancel"
            variant="ghost"
            size="sm"
            disabled={isSaving}
            onClick={close}
          />
          <Button
            label={metric ? "Save" : "Add"}
            size="sm"
            loading={isSaving && activeAction === null}
            disabled={
              isSaving ||
              !name.trim() ||
              (needsField && !columnName) ||
              (!definitionChanged && viewer === viewerChoice)
            }
            onClick={() => void save()}
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function MetricsSection({
  metrics,
  dataTable,
  columnDisplayNames = {},
  onReorder,
  onRemove,
  onAdd,
  onEdit,
  viewerMetricIds = [],
  onViewerChange,
  savedMeasures,
  onReuse,
  onSaveToSource,
}: {
  savedMeasures?: readonly SavedMeasure[];
  onReuse?: (savedMeasureId: string) => Promise<void>;
  onSaveToSource?: (metricId: string) => Promise<void>;
  /** Metrics viewers can show or hide. */
  viewerMetricIds?: readonly string[];
  onViewerChange?: (metricId: string, enabled: boolean) => Promise<void>;
  metrics: InsightMetric[];
  dataTable: DataTable;
  columnDisplayNames?: ColumnDisplayNames;
  onReorder: (metrics: InsightMetric[]) => void;
  onRemove: (metricId: string) => void;
  onAdd: (metric: InsightMetric) => Promise<void> | void;
  /** Saves an edited metric, with its viewer choice when that changed too. */
  onEdit: (
    metric: InsightMetric,
    viewerChoice?: boolean,
  ) => Promise<void> | void;
}) {
  const items: MetricSortableItem[] = metrics.map((metric) => ({
    id: metric.id,
    metric,
  }));
  const handleReorder = useCallback(
    (next: MetricSortableItem[]) => onReorder(next.map((item) => item.metric)),
    [onReorder],
  );
  return (
    <div className="space-y-1">
      {items.length > 0 && (
        <SortableList
          items={items}
          onReorder={handleReorder}
          gap={3}
          unstyledItems
          renderItem={(item, _index, { dragHandle }) => (
            <MetricEditor
              metrics={metrics}
              metric={item.metric}
              dataTable={dataTable}
              columnDisplayNames={columnDisplayNames}
              dragHandle={dragHandle}
              onSave={onEdit}
              viewerChoice={viewerMetricIds.includes(item.id)}
              onViewerChange={onViewerChange}
              onSaveToSource={onSaveToSource}
              onRemove={() => onRemove(item.id)}
            />
          )}
        />
      )}
      <MetricEditor
        metrics={metrics}
        dataTable={dataTable}
        columnDisplayNames={columnDisplayNames}
        onSave={onAdd}
        savedMeasures={savedMeasures}
        onReuse={onReuse}
      />
    </div>
  );
}
