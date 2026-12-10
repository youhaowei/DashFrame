import { useMutation } from "convex/react";
import { queryStatus } from "@/data/query-status";
import { useArtifactList } from "@/data/artifact-lists";
import { useDataFramePagination } from "@/hooks/useDataFramePagination";
import {
  resolveInsightAuthoringTable,
  resolveInsightAvailableFields,
} from "@/lib/insights/compute-combined-fields";
import {
  resolveInsightSourceDataTable,
  useInsightPagination,
} from "@/hooks/useInsightPagination";
import { api } from "@dashframe/convex-backend/api";
import type {
  DataFrameRow,
  DataTable,
  Field,
  Insight,
  InsightJoinConfig,
} from "@dashframe/types";
import { cmd } from "@dashframe/types";
import {
  VirtualTable,
  type VirtualTableColumn,
  type VirtualTableColumnConfig,
} from "@dashframe/ui";
import { PageHeader } from "@/components/shell/PageHeader";
import {
  APP_SECTIONS,
  useAppBreadcrumbs,
} from "@/components/shell/app-breadcrumbs";
import { useNavigate } from "@tanstack/react-router";

import {
  Alert,
  AlertDescription,
  Button,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  Surface,
} from "@wystack/ui-react";
import { AlertCircleIcon, MergeIcon } from "@wystack/ui-react/icons";
import { useCallback, useMemo, useState } from "react";
import {
  findExistingJoinsToTable,
  isExactDuplicateJoin,
} from "./join-duplicate-guard";
import {
  buildJoinPreviewColumnConfigs,
  buildJoinSourceColumnConfigs,
  resolveActiveJoinField,
} from "./join-preview-columns";
import { runJoinSubmit } from "./join-preview-run";

interface JoinConfigureContentProps {
  insightId: string;
  tableId: string;
  reportId: string;
  /** The chart tab the join started from, reopened when it is done. */
  chartId?: string;
}

/** Back to the report, on the chart tab the join started from. */
export function joinReturnLink(reportId: string, chartId?: string) {
  return {
    to: `/dashboards/${reportId}`,
    search: chartId ? { chart: chartId } : {},
  } as const;
}

/** Local type for join preview result (static data for VirtualTable) */
interface JoinPreviewData {
  columns: VirtualTableColumn[];
  rows: DataFrameRow[];
}

const PREVIEW_ROW_LIMIT = 50;
type JoinType = "inner" | "left" | "right" | "outer";
const JOIN_TYPE_ITEMS = [
  { value: "inner", label: "Inner" },
  { value: "left", label: "Left" },
  { value: "right", label: "Right" },
  { value: "outer", label: "Outer" },
];

export function buildJoinPreviewInsight(
  insight: Insight,
  joinTable: DataTable,
  leftField: Field,
  rightField: Field,
  joinType: JoinType,
): Insight {
  return {
    ...insight,
    selectedFields: [],
    metrics: [],
    filters: [],
    sorts: [],
    joins: [
      ...(insight.joins ?? []),
      {
        type: joinType === "outer" ? "full" : joinType,
        rightTableId: joinTable.id,
        leftKey: leftField.columnName ?? leftField.name,
        rightKey: rightField.columnName ?? rightField.name,
      },
    ],
  };
}

export function isJoinPreviewComputing(
  previewInsight: Insight | null,
  isReady: boolean,
  error: string | null,
): boolean {
  return previewInsight !== null && !isReady && error === null;
}

export function resolveJoinLeftFields(
  insight: Insight,
  allDataTables: DataTable[],
  allInsights: Insight[],
): Field[] {
  return resolveInsightAvailableFields(
    insight,
    allDataTables,
    allInsights,
  ).filter((field) => !field.name.startsWith("_"));
}

/** Fields belonging to the exact frame shown in the Left Source preview grid. */
export function resolveJoinLeftPreviewFields(
  insight: Insight,
  allDataTables: DataTable[],
  allInsights: Insight[],
): Field[] {
  return (
    resolveInsightAuthoringTable(
      insight,
      allDataTables,
      allInsights,
    )?.fields.filter((field) => !field.name.startsWith("_")) ?? []
  );
}

export function resolveJoinImmediateSourceInsight(
  insight: Insight,
  allInsights: Insight[],
): Insight | null {
  return insight.source.sourceType === "insight"
    ? (allInsights.find(
        (candidate) => candidate.id === insight.source.sourceId,
      ) ?? null)
    : null;
}

/** Reports › report › "Join a table", once the report list has loaded. */
function joinTrail(
  dashboards: readonly { id: string; name: string }[] | undefined,
  reportId: string,
) {
  if (!dashboards) return null;
  const reportName = dashboards.find((d) => d.id === reportId)?.name;
  return [
    APP_SECTIONS.reports,
    { label: reportName || "Untitled report", to: `/dashboards/${reportId}` },
    { label: "Join a table" },
  ];
}

/**
 * Join Configuration Page
 *
 * Provides a full-page experience for configuring joins between two tables:
 * - Side-by-side table previews (responsive: stacked on narrow screens)
 * - Column selection for join keys
 * - Join type selection
 * - Live preview of join result
 */
export default function JoinConfigureContent({
  insightId,
  tableId: joinTableId,
  reportId,
  chartId,
}: JoinConfigureContentProps) {
  const navigate = useNavigate();
  const backToReport = useCallback(
    () => navigate(joinReturnLink(reportId, chartId) as never),
    [chartId, navigate, reportId],
  );

  const { data: allInsights, isLoading: isInsightsLoading } = queryStatus(
    useArtifactList({ query: api.app.listInsights, args: {} }),
  );
  const { data: allDataTables, isLoading: isTablesLoading } = queryStatus(
    useArtifactList({ query: api.app.listDataTables, args: {} }),
  );
  const { data: allDashboards } = queryStatus(
    useArtifactList({ query: api.app.listDashboards, args: {} }),
  );
  const commitBatch = useMutation(api.app.commitBatch);
  useAppBreadcrumbs(joinTrail(allDashboards, reportId));

  const isLoading = isInsightsLoading || isTablesLoading;

  // Find the current insight
  const insight = useMemo(
    () => allInsights?.find((i) => i.id === insightId),
    [allInsights, insightId],
  );

  // Join configuration state
  const [leftFieldId, setLeftFieldId] = useState<string | null>(null);
  const [rightFieldId, setRightFieldId] = useState<string | null>(null);
  const [joinType, setJoinType] = useState<JoinType>("inner");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // The root table is the direct-source preview and the prerequisite for
  // resolving a composed source. Composed joins preview the immediate Insight.
  const baseTable = useMemo(() => {
    return (
      resolveInsightSourceDataTable(
        insight,
        allDataTables ?? [],
        allInsights ?? [],
      ) ?? null
    );
  }, [insight, allDataTables, allInsights]);

  const immediateSourceInsight = useMemo(
    () =>
      insight
        ? resolveJoinImmediateSourceInsight(insight, allInsights ?? [])
        : null,
    [allInsights, insight],
  );

  // Resolve join table (from tableId param)
  const joinTable = useMemo(() => {
    if (!allDataTables) return null;
    return allDataTables.find((t) => t.id === joinTableId) ?? null;
  }, [allDataTables, joinTableId]);

  // Pagination hooks for async VirtualTable (full dataset browsing)
  const {
    fetchData: fetchBaseData,
    totalCount: baseTotalCount,
    columns: baseColumns,
    isReady: isBaseReady,
  } = useDataFramePagination(baseTable?.dataFrameId);
  const sourceInsightPreview = useInsightPagination({
    insight: immediateSourceInsight,
    enabled: immediateSourceInsight !== null,
  });
  const fetchLeftData = immediateSourceInsight
    ? sourceInsightPreview.fetchData
    : fetchBaseData;
  const leftTotalCount = immediateSourceInsight
    ? sourceInsightPreview.totalCount
    : baseTotalCount;
  const isLeftReady = immediateSourceInsight
    ? sourceInsightPreview.isReady
    : isBaseReady;
  const leftColumns = immediateSourceInsight
    ? sourceInsightPreview.columns
    : baseColumns;
  const leftSourceName =
    immediateSourceInsight?.name ?? baseTable?.name ?? "Source";

  const {
    fetchData: fetchJoinData,
    totalCount: joinTotalCount,
    columns: joinColumns,
    isReady: isJoinReady,
  } = useDataFramePagination(joinTable?.dataFrameId);

  // Filter out internal fields (those starting with _)
  const baseFields = useMemo(
    () =>
      insight
        ? resolveJoinLeftFields(insight, allDataTables ?? [], allInsights ?? [])
        : [],
    [allDataTables, allInsights, insight],
  );
  const leftPreviewFields = useMemo(
    () =>
      insight
        ? resolveJoinLeftPreviewFields(
            insight,
            allDataTables ?? [],
            allInsights ?? [],
          )
        : [],
    [allDataTables, allInsights, insight],
  );

  const joinFields = useMemo(
    () => joinTable?.fields?.filter((f) => !f.name.startsWith("_")) ?? [],
    [joinTable],
  );

  const selectedLeftField = useMemo(
    () => resolveActiveJoinField(leftFieldId, baseFields),
    [baseFields, leftFieldId],
  );
  const selectedRightField = useMemo(
    () => resolveActiveJoinField(rightFieldId, joinFields),
    [joinFields, rightFieldId],
  );
  const activeLeftFieldId = selectedLeftField?.id ?? null;
  const activeRightFieldId = selectedRightField?.id ?? null;

  const previewInsight = useMemo<Insight | null>(() => {
    if (!insight || !joinTable || !selectedLeftField || !selectedRightField)
      return null;
    return buildJoinPreviewInsight(
      insight as Insight,
      joinTable,
      selectedLeftField,
      selectedRightField,
      joinType,
    );
  }, [insight, joinTable, joinType, selectedLeftField, selectedRightField]);
  const preview = useInsightPagination({
    insight: previewInsight,
    showModelPreview: true,
    enabled: previewInsight !== null,
  });
  const previewResult = useMemo<JoinPreviewData | null>(
    () =>
      preview.isReady
        ? {
            columns: preview.columns,
            rows: preview.sampleRows.slice(
              0,
              PREVIEW_ROW_LIMIT,
            ) as DataFrameRow[],
          }
        : null,
    [preview.columns, preview.isReady, preview.sampleRows],
  );
  const previewTotalCount = preview.totalCount;
  const isComputingPreview = isJoinPreviewComputing(
    previewInsight,
    preview.isReady,
    preview.error,
  );

  // Detect existing joins to this right table so the UI can label instances.
  // A non-empty list means the user is adding a second (or further) join to the
  // same table — legitimate (e.g. orders→users on created_by AND approved_by),
  // but the UI must disambiguate the instances clearly.
  const existingJoinsToThisTable = useMemo(
    () => findExistingJoinsToTable(insight?.joins, joinTableId),
    [insight?.joins, joinTableId],
  );

  // Normalise the UI join type ("outer") to the stored config type ("full").
  // Used in both duplicate detection and persist — single source of truth.
  const toConfigType = useCallback(
    (t: typeof joinType): InsightJoinConfig["type"] =>
      t === "outer" ? "full" : t,
    [],
  );

  // Exact-duplicate detection: same table + same keys + same type.
  // Not a hard block — just surfaces a non-blocking warning so the user knows
  // they are adding a redundant join rather than a different-key one.
  const isExactDuplicate = useMemo(() => {
    if (
      !selectedLeftField ||
      !selectedRightField ||
      existingJoinsToThisTable.length === 0
    )
      return false;
    const leftKey = selectedLeftField.columnName ?? selectedLeftField.name;
    const rightKey = selectedRightField.columnName ?? selectedRightField.name;
    return isExactDuplicateJoin(existingJoinsToThisTable, {
      leftKey,
      rightKey,
      type: toConfigType(joinType),
    });
  }, [
    selectedLeftField,
    selectedRightField,
    existingJoinsToThisTable,
    joinType,
    toConfigType,
  ]);

  const tableNamesById = useMemo(() => {
    const names = new Map<string, string>();
    for (const table of allDataTables ?? []) {
      names.set(table.id, table.name);
    }
    if (immediateSourceInsight) {
      names.set(immediateSourceInsight.id, immediateSourceInsight.name);
    }
    return names;
  }, [allDataTables, immediateSourceInsight]);

  const leftDisplayNames = immediateSourceInsight
    ? sourceInsightPreview.columnDisplayNames
    : undefined;

  // Source previews: readable headers, formatted cells, selected key highlighted
  const baseColumnConfigs = useMemo(
    () =>
      buildJoinSourceColumnConfigs(
        leftPreviewFields,
        leftColumns,
        activeLeftFieldId,
        leftDisplayNames,
      ),
    [leftPreviewFields, leftColumns, activeLeftFieldId, leftDisplayNames],
  );

  const joinColumnConfigs = useMemo(
    () =>
      buildJoinSourceColumnConfigs(joinFields, joinColumns, activeRightFieldId),
    [joinFields, joinColumns, activeRightFieldId],
  );

  // Preview result: field names for SQL aliases, base vs join highlights
  const previewColumnConfigs = useMemo(
    () =>
      previewResult
        ? buildJoinPreviewColumnConfigs({
            columns: previewResult.columns,
            baseFields,
            joinFields,
            displayNames: preview.columnDisplayNames,
            leftSourceName,
            joinTableName: joinTable?.name ?? "Join table",
            tableNamesById,
          })
        : [],
    [
      baseFields,
      joinFields,
      joinTable?.name,
      leftSourceName,
      preview.columnDisplayNames,
      previewResult,
      tableNamesById,
    ],
  );

  const leftFieldItems = useMemo(
    () => baseFields.map((field) => ({ value: field.id, label: field.name })),
    [baseFields],
  );
  const rightFieldItems = useMemo(
    () => joinFields.map((field) => ({ value: field.id, label: field.name })),
    [joinFields],
  );

  type SuggestionRow = {
    leftField: (typeof baseFields)[0];
    rightField: (typeof joinFields)[0];
    columnName: string;
    matchingValues: number;
  };
  const columnSuggestions = useMemo<SuggestionRow[]>(() => {
    const baseColMap = new Map<
      string,
      { field: (typeof baseFields)[0]; name: string }
    >();
    for (const field of baseFields) {
      const colName = field.columnName ?? field.name;
      baseColMap.set(colName.toLowerCase(), { field, name: colName });
    }

    const pairs: SuggestionRow[] = [];
    for (const joinField of joinFields) {
      const joinColName = joinField.columnName ?? joinField.name;
      const baseMatch = baseColMap.get(joinColName.toLowerCase());
      if (baseMatch) {
        pairs.push({
          leftField: baseMatch.field,
          rightField: joinField,
          columnName: joinColName,
          matchingValues: 0,
        });
      }
    }
    return pairs;
  }, [baseFields, joinFields]);

  // Apply a suggestion
  const applySuggestion = useCallback((pair: (typeof columnSuggestions)[0]) => {
    setLeftFieldId(pair.leftField.id);
    setRightFieldId(pair.rightField.id);
  }, []);

  // Execute full join and add to existing insight
  // Note: We only store the join configuration here. The actual join is computed
  // on-demand when displaying the preview in InsightConfigureTab.
  const handleExecuteJoin = useCallback(async () => {
    if (!leftFieldId || !rightFieldId) {
      setError("Select both join columns.");
      return;
    }

    if (!baseTable || !joinTable || !insight) {
      setError("Unable to load table data.");
      return;
    }

    const leftField = baseFields.find((f) => f.id === leftFieldId);
    const rightField = joinFields.find((f) => f.id === rightFieldId);

    if (!leftField || !rightField) {
      setError("Selected columns are no longer available.");
      return;
    }

    setError(null);

    // Validate the join works by testing it (using preview result)
    // The preview is already computed, so we just check if it succeeded
    if (!previewResult || previewResult.rows.length === 0) {
      // Still allow the join even with 0 rows - user may want to keep the config
      // Just warn them in the UI (handled by the existing Alert component)
    }

    // runJoinSubmit owns the try/catch/finally: it always restores the button,
    // surfaces an error on rejection, and only navigates on success.
    await runJoinSubmit({
      persist: async () => {
        // Create join config using the Core schema
        // Uses column names (strings) as join keys, not field UUIDs
        const joinConfig: InsightJoinConfig = {
          type: toConfigType(joinType),
          rightTableId: joinTable.id,
          leftKey: leftField.columnName ?? leftField.name,
          rightKey: rightField.columnName ?? rightField.name,
        };

        // Add join to existing insight (append via AddJoin)
        await commitBatch({
          commands: [cmd("AddJoin", { id: insightId, join: joinConfig })],
        });

        // Note: We intentionally do NOT store a pre-computed joined DataFrame here.
        // The join preview in InsightConfigureTab computes the join on-demand,
        // which ensures we always show raw joined data (not aggregated data).
      },
      // Navigate back to the same insight only on success.
      onSuccess: backToReport,
      setError,
      setSubmitting: setIsSubmitting,
    });
  }, [
    leftFieldId,
    rightFieldId,
    joinType,
    baseTable,
    joinTable,
    baseFields,
    joinFields,
    insight,
    insightId,
    commitBatch,
    previewResult,
    backToReport,
    toConfigType,
  ]);

  // Loading state - wait for all stores to hydrate before rendering
  if (isLoading) {
    return (
      <div className="flex h-full items-center justify-center bg-neutral-bg">
        <div className="flex flex-col items-center gap-4">
          <Spinner size="lg" className="text-neutral-fg-subtle" />
          <p className="text-sm text-neutral-fg-subtle">
            Loading join configuration...
          </p>
        </div>
      </div>
    );
  }

  // Error states
  if (!insight) {
    return (
      <div className="flex h-full items-center justify-center bg-neutral-bg">
        <Surface elevation="raised" className="p-8 text-center">
          <AlertCircleIcon className="mx-auto mb-4 h-10 w-10 text-neutral-fg-subtle" />
          <h2 className="text-xl font-semibold">Insight not found</h2>
          <p className="mt-2 text-sm text-neutral-fg-subtle">
            The insight you&apos;re looking for doesn&apos;t exist.
          </p>
          <Button
            label="Back to the report"
            onClick={backToReport}
            className="mt-4"
          />
        </Surface>
      </div>
    );
  }

  if (!baseTable) {
    return (
      <div className="flex h-full items-center justify-center bg-neutral-bg">
        <Surface elevation="raised" className="p-8 text-center">
          <AlertCircleIcon className="mx-auto mb-4 h-10 w-10 text-neutral-fg-subtle" />
          <h2 className="text-xl font-semibold">Base table not found</h2>
          <p className="mt-2 text-sm text-neutral-fg-subtle">
            The data table for this insight no longer exists.
          </p>
          <Button
            label="Back to the report"
            onClick={backToReport}
            className="mt-4"
          />
        </Surface>
      </div>
    );
  }

  if (!joinTable) {
    return (
      <div className="flex h-full items-center justify-center bg-neutral-bg">
        <Surface elevation="raised" className="p-8 text-center">
          <AlertCircleIcon className="mx-auto mb-4 h-10 w-10 text-neutral-fg-subtle" />
          <h2 className="text-xl font-semibold">Join table not found</h2>
          <p className="mt-2 text-sm text-neutral-fg-subtle">
            The table you&apos;re trying to join with doesn&apos;t exist.
          </p>
          <Button
            label="Back to the report"
            onClick={backToReport}
            className="mt-4"
          />
        </Surface>
      </div>
    );
  }

  const canJoin = Boolean(selectedLeftField && selectedRightField);

  return (
    <div className="flex h-full flex-col bg-neutral-bg">
      <PageHeader
        title={
          existingJoinsToThisTable.length > 0
            ? `Join ${existingJoinsToThisTable.length + 1}: ${leftSourceName} + ${joinTable.name}`
            : `Join: ${leftSourceName} + ${joinTable.name}`
        }
        meta="Configure how to combine these datasets"
        actions={
          <>
            <Button
              variant="ghost"
              label="Cancel"
              size="sm"
              onClick={backToReport}
            />
            <Button
              size="sm"
              icon={MergeIcon}
              loading={isSubmitting}
              label={isSubmitting ? "Joining..." : "Join Tables"}
              onClick={handleExecuteJoin}
              disabled={!canJoin || isSubmitting}
            />
          </>
        }
      />

      {/* Main Content */}
      <main className="flex-1 overflow-auto">
        <div className="container mx-auto space-y-6 px-6 py-6">
          {/* Left source and right table previews */}
          <div className="grid gap-6 md:grid-cols-2">
            {/* Left source preview */}
            <TablePreviewSection
              title="Left Source"
              name={leftSourceName}
              totalCount={leftTotalCount}
              isReady={isLeftReady}
              onFetchData={fetchLeftData}
              fields={leftPreviewFields}
              columnConfigs={baseColumnConfigs}
              onHeaderClick={(colName) => {
                const field = leftPreviewFields.find(
                  (f) => (f.columnName ?? f.name) === colName,
                );
                if (field) setLeftFieldId(field.id);
              }}
            />

            {/* Join Table Preview */}
            <TablePreviewSection
              title="Join Table"
              name={joinTable.name}
              totalCount={joinTotalCount}
              isReady={isJoinReady}
              onFetchData={fetchJoinData}
              fields={joinTable.fields}
              columnConfigs={joinColumnConfigs}
              onHeaderClick={(colName) => {
                const field = joinFields.find(
                  (f) => (f.columnName ?? f.name) === colName,
                );
                if (field) setRightFieldId(field.id);
              }}
            />
          </div>

          {/* Join Configuration */}
          <Surface elevation="raised" className="rounded-2xl p-6">
            <h2 className="mb-4 text-lg font-semibold">Join Configuration</h2>

            {/* Existing-join disambiguation banner — only shown when this table
                is already joined to the insight at least once. Informs the user
                which keys the prior join(s) use so they can pick different ones
                for a legitimate double-join (e.g. created_by + approved_by). */}
            {existingJoinsToThisTable.length > 0 && (
              <div className="mb-4 rounded-xl border border-neutral-border/60 bg-neutral-bg-muted/50 p-4">
                <p className="mb-2 text-sm font-medium">
                  {joinTable.name} is already joined to this insight
                  {existingJoinsToThisTable.length > 1
                    ? ` (${existingJoinsToThisTable.length} times)`
                    : ""}
                </p>
                <ul className="space-y-1">
                  {existingJoinsToThisTable.map((j, i) => (
                    <li
                      key={`${j.leftKey}|${j.rightKey}|${j.type}|${i}`}
                      className="text-xs text-neutral-fg-subtle"
                    >
                      Join {i + 1}:{" "}
                      <span className="font-mono">{j.leftKey}</span>
                      {" = "}
                      <span className="font-mono">{j.rightKey}</span>
                      {" ("}
                      {j.type === "full" ? "outer" : j.type}
                      {")"}
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-xs text-neutral-fg-subtle">
                  Joining the same table on different keys is valid — for
                  example, <span className="font-mono">created_by</span> and{" "}
                  <span className="font-mono">approved_by</span> can both join
                  the same users table.
                </p>
              </div>
            )}

            {/* Matching column suggestions */}
            {columnSuggestions.length > 0 && (
              <div className="mb-6 rounded-xl border border-neutral-border/60 bg-neutral-bg-muted/50 p-4">
                <div className="mb-3 flex items-center gap-2">
                  <span className="text-sm font-medium">
                    Matching columns found
                  </span>
                  <span className="text-xs text-neutral-fg-subtle">
                    – click to select
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {columnSuggestions.map((pair) => (
                    <button
                      key={pair.columnName}
                      type="button"
                      onClick={() => applySuggestion(pair)}
                      className="group flex cursor-pointer items-center gap-2 rounded-lg border border-neutral-border bg-neutral-bg px-3 py-2 text-sm transition-colors hover:border-palette-primary/50 hover:bg-palette-primary/10"
                    >
                      <span className="font-medium text-neutral-fg group-hover:text-palette-primary">
                        {pair.leftField.columnName ?? pair.leftField.name}
                      </span>
                      <span className="text-neutral-fg-subtle">↔</span>
                      <span className="font-medium text-neutral-fg group-hover:text-palette-primary">
                        {pair.rightField.columnName ?? pair.rightField.name}
                      </span>
                      {pair.matchingValues > 0 && (
                        <span className="ml-1 text-xs text-neutral-fg-subtle">
                          ({pair.matchingValues.toLocaleString()} matching)
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="grid gap-6 lg:grid-cols-2">
              {/* Column Selection */}
              <div className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="left-column">Left source column</Label>
                    <Select
                      items={leftFieldItems}
                      value={activeLeftFieldId ?? ""}
                      onValueChange={(value) => setLeftFieldId(value || null)}
                    >
                      <SelectTrigger id="left-column">
                        <SelectValue placeholder="Select column..." />
                      </SelectTrigger>
                      <SelectContent>
                        {baseFields.map((field) => (
                          <SelectItem key={field.id} value={field.id}>
                            {field.name}
                            <span className="ml-2 text-xs text-neutral-fg-subtle">
                              ({field.type})
                            </span>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="right-column">Join table column</Label>
                    <Select
                      items={rightFieldItems}
                      value={activeRightFieldId ?? ""}
                      onValueChange={(value) => setRightFieldId(value || null)}
                    >
                      <SelectTrigger id="right-column">
                        <SelectValue placeholder="Select column..." />
                      </SelectTrigger>
                      <SelectContent>
                        {joinFields.map((field) => (
                          <SelectItem key={field.id} value={field.id}>
                            {field.name}
                            <span className="ml-2 text-xs text-neutral-fg-subtle">
                              ({field.type})
                            </span>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="join-type">Join type</Label>
                  <Select
                    items={JOIN_TYPE_ITEMS}
                    value={joinType}
                    onValueChange={(value) =>
                      setJoinType(value as "inner" | "left" | "right" | "outer")
                    }
                  >
                    <SelectTrigger id="join-type">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="inner">
                        Inner
                        <span className="ml-2 text-xs text-neutral-fg-subtle">
                          (only matching rows)
                        </span>
                      </SelectItem>
                      <SelectItem value="left">
                        Left
                        <span className="ml-2 text-xs text-neutral-fg-subtle">
                          (all base + matching)
                        </span>
                      </SelectItem>
                      <SelectItem value="right">
                        Right
                        <span className="ml-2 text-xs text-neutral-fg-subtle">
                          (matching + all join)
                        </span>
                      </SelectItem>
                      <SelectItem value="outer">
                        Outer
                        <span className="ml-2 text-xs text-neutral-fg-subtle">
                          (all rows from both)
                        </span>
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>
          </Surface>

          {/* Exact-duplicate warning — non-blocking; user can still submit */}
          {isExactDuplicate && (
            <Alert color="warning">
              <AlertDescription>
                These keys and join type are identical to an existing join on{" "}
                {joinTable.name}. The result will include duplicate columns.
                Choose different keys to join on a different relationship.
              </AlertDescription>
            </Alert>
          )}

          {/* Error Display */}
          {(error || preview.error) && (
            <Alert color="danger">
              <AlertDescription>{error || preview.error}</AlertDescription>
            </Alert>
          )}

          {/* Preview Result */}
          {canJoin && (
            <Surface elevation="raised" className="rounded-2xl p-6">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-lg font-semibold">Preview Result</h2>
                {isComputingPreview && (
                  <div className="flex items-center gap-2 text-sm text-neutral-fg-subtle">
                    <Spinner size="sm" />
                    Computing preview...
                  </div>
                )}
                {!isComputingPreview && previewResult && (
                  <p className="text-sm text-neutral-fg-subtle">
                    {previewTotalCount.toLocaleString()} total rows
                    {previewTotalCount > PREVIEW_ROW_LIMIT &&
                      ` (showing first ${PREVIEW_ROW_LIMIT})`}
                    {" · "}
                    {previewResult.columns?.length ?? 0} columns
                  </p>
                )}
              </div>

              {/* Preview result or placeholder */}
              {!isComputingPreview && previewResult && (
                <>
                  {/* Legend for column colors */}
                  <div className="mb-3 flex flex-wrap items-center gap-4 text-xs">
                    <div className="flex items-center gap-1.5">
                      <div className="h-3 w-3 rounded bg-palette-info" />
                      <span className="text-neutral-fg-subtle">
                        From {leftSourceName}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <div className="h-3 w-3 rounded bg-palette-success" />
                      <span className="text-neutral-fg-subtle">
                        From {joinTable.name ?? "join table"}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <div className="h-3 w-3 rounded bg-palette-warning" />
                      <span className="text-neutral-fg-subtle">
                        In both tables
                      </span>
                    </div>
                  </div>
                  <div className="max-h-75 overflow-hidden rounded-xl border border-neutral-border/60">
                    <VirtualTable
                      rows={previewResult.rows}
                      columns={previewResult.columns}
                      columnConfigs={previewColumnConfigs}
                      height={300}
                      compact
                    />
                  </div>
                </>
              )}
              {!isComputingPreview && !previewResult && (
                <div className="flex h-40 items-center justify-center text-neutral-fg-subtle">
                  {error || preview.error
                    ? "Unable to generate preview"
                    : "Select join columns to see preview"}
                </div>
              )}

              {!isComputingPreview &&
                previewResult &&
                previewResult.rows.length === 0 && (
                  <Alert className="mt-4">
                    <AlertDescription>
                      This join produces 0 rows. Consider using a different join
                      type or checking that the columns have matching values.
                    </AlertDescription>
                  </Alert>
                )}
            </Surface>
          )}
        </div>
      </main>
    </div>
  );
}

// ============================================================================
// Table Preview Section Component
// ============================================================================

interface TablePreviewSectionProps {
  title: string;
  name: string;
  totalCount: number;
  isReady: boolean;
  onFetchData: (
    params: import("@dashframe/ui").FetchDataParams,
  ) => Promise<import("@dashframe/ui").FetchDataResult>;
  fields: Field[];
  columnConfigs?: VirtualTableColumnConfig[];
  onHeaderClick?: (columnName: string) => void;
}

function TablePreviewSection({
  title,
  name,
  totalCount,
  isReady,
  onFetchData,
  fields,
  columnConfigs,
  onHeaderClick,
}: TablePreviewSectionProps) {
  const colCount = fields.filter((f) => !f.name.startsWith("_")).length;

  return (
    <Surface elevation="raised" className="overflow-hidden rounded-2xl">
      <div className="border-b border-neutral-border/60 px-4 py-3">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-xs tracking-wide text-neutral-fg-subtle uppercase">
              {title}
            </p>
            <p className="font-semibold">{name}</p>
          </div>
          <p className="text-xs text-neutral-fg-subtle">
            {totalCount.toLocaleString()} rows · {colCount} columns
          </p>
        </div>
        <p className="mt-1 text-xs text-neutral-fg-subtle">
          Click a column header to select it for joining
        </p>
      </div>
      <div className="h-65 overflow-hidden">
        {!isReady ? (
          <div className="flex h-40 items-center justify-center text-neutral-fg-subtle">
            <div className="flex flex-col items-center gap-2">
              <Spinner size="lg" />
              <span className="text-sm">Loading data...</span>
            </div>
          </div>
        ) : (
          <VirtualTable
            onFetchData={onFetchData}
            columnConfigs={columnConfigs}
            height={260}
            onHeaderClick={onHeaderClick}
            compact
          />
        )}
      </div>
    </Surface>
  );
}
