import {
  useColumnReviewDialog,
  useWaitingColumnReviews,
} from "@/components/column-reviews/column-reviews";
import { ConvexReview } from "@/components/data-sources/ConvexSource";
import { DataPickerModal } from "@/components/data-sources/DataPickerModal";
import { Ga4PropertyPicker } from "@/components/data-sources/Ga4PropertyPicker";
import { Ga4SignInAgain } from "@/components/data-sources/Ga4SignInAgain";
import {
  ReportPickerDialog,
  type ReportTarget,
} from "@/components/dashboards/ReportPickerDialog";
import { RefreshTableButton } from "@/components/data-sources/RefreshTableButton";
import { AppLayout } from "@/components/layouts/AppLayout";
import {
  APP_SECTIONS,
  useAppBreadcrumbs,
} from "@/components/shell/app-breadcrumbs";
import { useTopBarTabs } from "@/components/shell/topbar-tabs";
import {
  Workbench,
  WorkbenchPaneToggle,
  useCramped,
  useCrampedPane,
  useWorkbenchPanes,
} from "@/components/workbench/Workbench";
import { queryStatus } from "@/data/query-status";
import { useArtifactList } from "@/data/artifact-lists";
import { useOpenChartInReport } from "@/hooks/useOpenChartInReport";
import { useDataFrameData } from "@/hooks/useDataFrameData";
import { clearTableCachedData } from "@/lib/data-access/data-frames";
import {
  getConnectorById,
  useRegistryVersion,
} from "@/lib/connectors/registry";
import {
  classifyUndecidedColumns,
  columnWarnings,
  countColumns,
} from "@/lib/column-sensitivity";
import { PerfStage, withPerfAsync } from "@/lib/perf";
import { useConfirmDialogStore } from "@/lib/stores/confirm-dialog-store";
import { api } from "@dashframe/convex-backend/api";
import { extractColumnAliasComponents } from "@dashframe/engine";
import type {
  ColumnAnalysis,
  DataSource,
  DataTable,
  Field,
  FieldSensitivity,
  UUID,
} from "@dashframe/types";
import {
  buildSensitivityUpdate,
  cmd,
  getFieldSensitivity,
} from "@dashframe/types";
import { useNavigate } from "@tanstack/react-router";
import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  Toggle,
  LoadingState,
} from "@wystack/ui-react";
import {
  DashboardIcon,
  DeleteIcon,
  ResetIcon,
  ListIcon,
  MoreIcon,
  PlusIcon,
  SearchIcon,
  ShieldIcon,
  TableIcon,
} from "@wystack/ui-react/icons";
import { useMutation } from "convex/react";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ColumnInspector } from "./ColumnInspector";
import {
  ImportTablesDialog,
  isListableRemoteConnector,
} from "./ImportTablesDialog";
import { SourceConfigPane } from "./SourceConfigPane";
import {
  TablePreview,
  sampleColumnValues,
  type TablePreviewView,
} from "./TablePreview";

const TABLE_PANEL_ID = "data-source-table-panel";
const PREVIEW_ROW_LIMIT = 50;
const NO_TABLES: DataTable[] = [];
const FILE_CONNECTORS = ["file"] as const;

interface DataSourcePageContentProps {
  sourceId: string;
  /** The open table tab from the URL; the first table when absent or stale. */
  tableId: string | null;
  /** Opens a table tab, or clears the choice with `null`. */
  onSelectTable: (tableId: string | null) => void;
}

const SENSITIVITY_TOASTS: Record<FieldSensitivity, string> = {
  sensitive: "Column marked sensitive",
  cleared: "Column marked as not sensitive",
  unclassified: "Column reset to unclassified",
};

/**
 * Build a lookup map from field ID → column analysis.
 *
 * Keys use the same synthetic-ID convention as `buildInsightAvailableFields`:
 * - Base / first-join instance (j0): canonical UUID  → `"<uuid>"`
 * - Repeat-join j1, j2, …:          instance-qualified → `"<uuid>_j1"`, `"<uuid>_j2"`
 *
 * This prevents a repeat-join's j1 analysis from overwriting j0's in the map,
 * and ensures that `analysisByFieldId.get(field.id)` returns the correct instance
 * for every field shown in the UI.
 *
 * Exported for unit testing.
 */
export function buildAnalysisByFieldId(
  columns: ColumnAnalysis[],
): Map<string, ColumnAnalysis> {
  const map = new Map<string, ColumnAnalysis>();
  for (const column of columns) {
    if (column.fieldId) {
      // Fast-path: analysis already carries an explicit fieldId.
      // IMPORTANT: if fieldId is ever populated from a column alias with its
      // _jN suffix stripped, this path will silently re-introduce the
      // j1-overwrites-j0 collapse. The only safe source for fieldId here is a
      // value already instance-qualified (e.g. "<uuid>_j1") — matching the keys
      // produced by buildInsightAvailableFields.
      // As of today, analyze.ts does NOT persist fieldId onto ColumnAnalysis, so
      // this branch is dead. Keep it as-is to not break any future caller that
      // correctly provides instance-qualified fieldIds.
      map.set(column.fieldId, column);
      continue;
    }
    const components = extractColumnAliasComponents(column.columnName);
    if (!components) continue;
    const fieldId =
      components.instanceIndex === 0
        ? components.uuid
        : `${components.uuid}_j${components.instanceIndex}`;
    map.set(fieldId, column);
  }
  return map;
}

function CentreMessage({
  title,
  line,
  action,
  role,
}: {
  title: string;
  line: string;
  action?: React.ReactNode;
  role?: "alert";
}) {
  return (
    <div
      role={role}
      className="flex h-full flex-col items-center justify-center gap-1 p-6 text-center"
    >
      <h2 className="text-base font-semibold text-neutral-fg">{title}</h2>
      <p className="text-sm text-neutral-fg-subtle">{line}</p>
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

function useSourcePanes() {
  const panes = useWorkbenchPanes("data-source");
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const cramped = useCramped(root, 640);
  const { shown: leftOpen, toggle: toggleLeft } = useCrampedPane({
    cramped,
    available: true,
    open: panes.leftOpen,
    toggle: panes.toggleLeft,
  });
  const { rightOpen, setRightOpen, toggleRight } = panes;

  const layout = cramped
    ? "flex-col [&>aside]:h-[30%] [&>aside]:w-full [&>aside[aria-hidden=true]]:hidden [&>aside>div]:w-full"
    : undefined;
  return {
    setRoot,
    layout,
    leftOpen,
    toggleLeft,
    rightOpen,
    setRightOpen,
    toggleRight,
  };
}

/**
 * Data source page: the source's tables as top-bar tabs, the source's own
 * configuration on the left, the open table in the centre, and the selected
 * column's inspector on the right.
 */
export default function DataSourcePageContent({
  sourceId,
  tableId,
  onSelectTable,
}: DataSourcePageContentProps) {
  const navigate = useNavigate();
  const { startChart } = useOpenChartInReport();

  // Subscribe so a re-render fires once the connector registry hydrates from
  // the server catalog (getConnectorById reads a module-scope map, which is
  // not reactive on its own).
  useRegistryVersion();

  const {
    data: allDataSources = [],
    isLoading,
    isFetching,
  } = queryStatus(
    useArtifactList({ query: api.app.listDataSources, args: {} }),
  );
  const commitBatch = useMutation(api.app.commitBatch);
  const { confirm } = useConfirmDialogStore();
  const { data: allDataFrames = [] } = queryStatus(
    useArtifactList({ query: api.app.listDataFrames, args: {} }),
  );
  const hasNoReports =
    queryStatus(useArtifactList({ query: api.app.listDashboards, args: {} }))
      .data?.length === 0;
  const dataSource = allDataSources.find((s) => s.id === sourceId);

  const {
    data: loadedTables,
    isLoading: isLoadingDataTables,
    isError: isDataTablesError,
  } = queryStatus(
    useArtifactList({
      query: api.app.listDataTables,
      args: { dataSourceId: sourceId },
    }),
  );

  // A stable empty list keeps the tab list below memoized while loading.
  const dataTables = loadedTables ?? NO_TABLES;

  // Holds the first-property picker on screen while its import runs.
  const [isImportingFirstTable, setIsImportingFirstTable] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isSignInOpen, setIsSignInOpen] = useState(false);
  const [isReportPickerOpen, setIsReportPickerOpen] = useState(false);
  const [isStartingReport, setIsStartingReport] = useState(false);
  const [view, setView] = useState<TablePreviewView>("grid");
  // Selections belong to the table they were made on; switching tabs starts
  // the next table clean instead of carrying a column that is not there.
  const [columnFind, setColumnFind] = useState({ tableId: "", query: "" });
  const [selection, setSelection] = useState({ tableId: "", fieldId: "" });

  // A stale or absent tab in the URL falls back to the first table, so a
  // source with tables never needs a separate selection state.
  const selectedTable =
    dataTables.find((table) => table.id === tableId) ?? dataTables[0] ?? null;
  const showTable = selectedTable !== null && !isImportingFirstTable;
  const columnQuery =
    columnFind.tableId === selectedTable?.id ? columnFind.query : "";
  const selectedField =
    selection.tableId === selectedTable?.id
      ? (selectedTable.fields.find((field) => field.id === selection.fieldId) ??
        null)
      : null;

  const connector = dataSource ? getConnectorById(dataSource.type) : null;
  const isFileSource = connector?.sourceType === "file";
  const isRemoteSource = connector?.sourceType === "remote-api";
  const canImport =
    isFileSource ||
    (dataSource !== undefined && isListableRemoteConnector(dataSource.type));

  const dataFrameEntry = selectedTable?.dataFrameId
    ? (allDataFrames.find((entry) => entry.id === selectedTable.dataFrameId) ??
      null)
    : null;
  const preview = useDataFrameData(selectedTable?.dataFrameId, {
    limit: PREVIEW_ROW_LIMIT,
  });

  // Cached column analysis keyed by field ID, for the inspector's profile and
  // data-driven sensitivity signals beyond name heuristics.
  const analysisByFieldId = useMemo(
    () => buildAnalysisByFieldId(dataFrameEntry?.analysis?.columns ?? []),
    [dataFrameEntry],
  );

  const {
    setRoot,
    layout,
    leftOpen,
    toggleLeft,
    rightOpen,
    setRightOpen,
    toggleRight,
  } = useSourcePanes();

  const selectTable = (id: string) => onSelectTable(id);
  useTableTabs(dataTables, showTable ? selectedTable.id : null, onSelectTable);
  useAppBreadcrumbs(
    dataSource
      ? [
          APP_SECTIONS.dataSources,
          { label: dataSource.name || "Untitled source" },
        ]
      : null,
  );

  // Command-apply boundary: a direct mutation on the artifact. Instrumented
  // so the dev HUD can hold it against the <100ms perceived budget.
  const renameSource = async (name: string) => {
    try {
      await withPerfAsync(
        PerfStage.CommandApply,
        () =>
          commitBatch({
            commands: [cmd("RenameNode", { id: sourceId as UUID, name })],
          }),
        `data-source:${sourceId}`,
      );
      return true;
    } catch {
      toast.error("Failed to rename data source");
      return false;
    }
  };

  const selectField = (fieldId: string) => {
    if (!selectedTable) return;
    setSelection({ tableId: selectedTable.id, fieldId });
    // Choosing a column asks to inspect it, even if the pane was collapsed.
    setRightOpen(true);
  };

  // A chart lives on a report: ask which one, then open a new chart tab
  // there on this table.
  const handleStartReport = async (target: ReportTarget) => {
    if (!selectedTable || isStartingReport) return;
    setIsStartingReport(true);
    try {
      if (await startChart(target, selectedTable)) setIsReportPickerOpen(false);
    } finally {
      setIsStartingReport(false);
    }
  };

  const handleDeleteTable = () => {
    if (!selectedTable) return;
    const { id, name } = selectedTable;
    confirm({
      title: "Delete data table",
      description: `Are you sure you want to delete "${name}"? This deletes the data table. Related DataFrame metadata and storage, and dependent insights, may remain. This action cannot be undone.`,
      confirmLabel: "Delete",
      variant: "destructive",
      onConfirm: async () => {
        try {
          await commitBatch({ commands: [cmd("DeleteNode", { id })] });
          onSelectTable(null);
        } catch {
          toast.error("Failed to delete data table");
        }
      },
    });
  };

  const clearCache = useClearTableCache(
    selectedTable,
    isRemoteSource,
    dataSource?.name,
  );

  const markColumnsSafe = useMarkColumnsSafe(
    selectedTable,
    preview,
    analysisByFieldId,
  );

  const openDataSources = () => navigate({ to: "/data-sources" } as never);
  const tablesStatus = tablesStatusOf(isLoadingDataTables, isDataTablesError);

  if (!dataSource) {
    return (
      <SourceUnavailable
        // A pending subscription is not a confirmed absence.
        pending={isLoading || isFetching}
        onOpenDataSources={openDataSources}
      />
    );
  }

  const importButton = (variant: "solid" | "outline") =>
    canImport ? (
      <Button
        size="sm"
        variant={variant}
        icon={PlusIcon}
        label={isFileSource ? "Import file" : "Import table"}
        onClick={() => setIsImportOpen(true)}
      />
    ) : null;

  const centre = showTable ? (
    <>
      <ColumnReviewNotice tableId={selectedTable.id} />
      <TableToolbar
        columnQuery={columnQuery}
        onColumnQueryChange={(query) =>
          setColumnFind({ tableId: selectedTable.id, query })
        }
        rowCount={dataFrameEntry?.rowCount}
        columnCount={selectedTable.fields.length}
        view={view}
        onViewChange={setView}
      />
      <div className="min-h-0 flex-1 overflow-hidden">
        <TablePreview
          fields={selectedTable.fields}
          view={view}
          columnQuery={columnQuery}
          selectedFieldId={selectedField?.id ?? null}
          onSelectField={selectField}
          hasFrame={selectedTable.dataFrameId !== undefined}
          canRefresh={isRemoteSource}
          preview={preview}
        />
      </div>
    </>
  ) : (
    <NoTableCentre
      tablesStatus={tablesStatus}
      sourceId={sourceId as UUID}
      sourceType={dataSource.type}
      isFileSource={isFileSource}
      importAction={importButton("solid")}
      onImported={selectTable}
      onImportingChange={setIsImportingFirstTable}
      onOpenDataSources={openDataSources}
    />
  );

  return (
    <AppLayout pageHeader={null} childrenClassName="overflow-hidden">
      <Workbench
        ref={setRoot}
        className={layout}
        data-dashframe-source-id={sourceId}
        leftOpen={leftOpen}
        left={
          <SourceConfigPane
            source={dataSource}
            connector={connector}
            table={showTable ? selectedTable : null}
            lastRefreshedAt={dataFrameEntry?.lastRefreshedAt}
            nameEditor={
              <SourceNameInput
                savedName={dataSource.name}
                onRename={renameSource}
                className="-mx-1.5 h-7 w-full px-1.5 text-xs"
              />
            }
          />
        }
        rightOpen={rightOpen && selectedField !== null}
        right={
          selectedField ? (
            <FieldInspectorPane
              // Remount per column so the name field starts from its value.
              key={selectedField.id}
              tableId={selectedField.tableId}
              field={selectedField}
              analysis={analysisByFieldId.get(selectedField.id)}
              sampleValues={sampleColumnValues(
                preview.data?.rows ?? [],
                selectedField,
                5,
              )}
            />
          ) : null
        }
      >
        {dataSource.type === "convex" && (
          <ConvexStatus
            status={dataSource.config.syncStatus}
            sourceId={dataSource.id}
          />
        )}
        {/* Collapses by the header's own width, as the insight header does. */}
        <header className="@container flex h-10 max-sm:h-auto max-sm:flex-wrap max-sm:[&>h1]:basis-1/2 shrink-0 items-center gap-1.5 overflow-x-auto px-1 whitespace-nowrap [scrollbar-width:thin] [&>*]:shrink-0 [&>input]:shrink">
          <WorkbenchPaneToggle
            side="left"
            open={leftOpen}
            paneName="Source"
            onToggle={toggleLeft}
          />
          {/* Where the source sits is in the app bar's breadcrumb; with a
              table open, the content is that table, so it names the page and
              the source's name is edited in the Source pane. */}
          <PageTitle
            tableName={showTable ? selectedTable.name : null}
            sourceName={dataSource.name}
            onRename={renameSource}
          />
          {showTable && (
            <TableActions
              table={selectedTable}
              importAction={importButton("outline")}
              canRefresh={isRemoteSource}
              // Only a Google Analytics refresh reports an expired sign-in.
              onSignInExpired={() => setIsSignInOpen(true)}
              isStartingReport={isStartingReport}
              onStartReport={() =>
                // With no report to pick from there is nothing to ask.
                hasNoReports
                  ? void handleStartReport({ kind: "new" })
                  : setIsReportPickerOpen(true)
              }
              onMarkColumnsSafe={markColumnsSafe}
              onClearCache={clearCache}
              onDelete={handleDeleteTable}
            />
          )}
          {selectedField && (
            <WorkbenchPaneToggle
              side="right"
              open={rightOpen}
              paneName="Column"
              onToggle={toggleRight}
            />
          )}
        </header>

        <div
          id={TABLE_PANEL_ID}
          role={showTable ? "tabpanel" : undefined}
          aria-label={showTable ? selectedTable.name : undefined}
          className="flex min-h-0 flex-1 flex-col overflow-hidden px-1 pb-1"
        >
          {centre}
        </div>
      </Workbench>

      <SourceImportDialog
        open={isImportOpen}
        onClose={() => setIsImportOpen(false)}
        source={dataSource}
        isFileSource={isFileSource}
        tables={dataTables}
        onImported={selectTable}
      />

      <SignInAgainDialog
        open={isSignInOpen}
        onClose={() => setIsSignInOpen(false)}
        sourceId={sourceId as UUID}
      />

      {selectedTable && (
        <ReportPickerDialog
          isOpen={isReportPickerOpen}
          onClose={() => setIsReportPickerOpen(false)}
          title={`Chart ${selectedTable.name}`}
          busy={isStartingReport}
          onPick={(target) => void handleStartReport(target)}
        />
      )}
    </AppLayout>
  );
}

type TablesStatus = "loading" | "error" | "ready";

/**
 * Clears a remote table's fetched rows after confirmation, or `undefined`
 * when there is nothing to clear. Only a remote table can fetch its rows
 * again: a local file's frame is DashFrame's only copy of the import.
 */
function useClearTableCache(
  table: DataTable | null,
  isRemote: boolean,
  sourceName: string | undefined,
): (() => void) | undefined {
  const { confirm } = useConfirmDialogStore();
  const dataFrameId = table?.dataFrameId;
  if (!isRemote || !table || !dataFrameId) return undefined;
  const { id, name } = table;
  return () =>
    confirm({
      title: "Clear cached data",
      description: `Clear the cached rows of "${name}"? DashFrame fetches them again from ${sourceName || "the source"} the next time this table is refreshed or queried.`,
      confirmLabel: "Clear cached data",
      variant: "destructive",
      onConfirm: async () => {
        try {
          if (await clearTableCachedData(id, dataFrameId))
            toast.success(`Cleared cached data of ${name}`);
          else toast.info(`${name} changed, so nothing was cleared`);
        } catch {
          toast.error("Failed to clear cached data");
        }
      },
    });
}

const LISTED_COLUMN_LIMIT = 12;

function listColumnNames(fields: Field[]): string {
  const names = fields.slice(0, LISTED_COLUMN_LIMIT).map((field) => field.name);
  const more = fields.length - names.length;
  return more > 0 ? `${names.join(", ")} and ${more} more` : names.join(", ");
}

/**
 * Marks a table's unclassified columns Safe after confirmation, or `undefined`
 * when there are none to mark. Columns marked Sensitive are never touched, and
 * likely sensitive ones, and those with no values to check, are left for a
 * decision of their own.
 */
function useMarkColumnsSafe(
  table: DataTable | null,
  /** Its rows' values are checked. */
  preview: ReturnType<typeof useDataFrameData>,
  analysisByFieldId: Map<string, ColumnAnalysis>,
): (() => void) | undefined {
  const { confirm } = useConfirmDialogStore();
  const commitBatch = useMutation(api.app.commitBatch);
  if (!table) return undefined;
  const undecided = table.fields.filter(
    (field) => getFieldSensitivity(field) === "unclassified",
  );
  const rows = preview.isLoading ? [] : (preview.data?.rows ?? []);
  const checked = undecided.map((field) => ({
    field,
    ...columnWarnings(
      field,
      sampleColumnValues(rows, field, PREVIEW_ROW_LIMIT),
      analysisByFieldId.get(field.id),
    ),
  }));
  const fieldsOf = (group: typeof checked) => group.map(({ field }) => field);
  const likely = fieldsOf(checked.filter((c) => c.likelySensitive.length > 0));
  const unsampled = fieldsOf(
    checked.filter((c) => c.unsampled && !likely.includes(c.field)),
  );
  const toMark = undecided.filter(
    (field) => !likely.includes(field) && !unsampled.includes(field),
  );
  if (toMark.length === 0) return undefined;

  const markSafe = async () => {
    try {
      const marked = await classifyUndecidedColumns(
        commitBatch,
        table.id,
        toMark.map((field) => ({
          fieldId: field.id,
          updates: buildSensitivityUpdate("cleared"),
        })),
      );
      if (marked > 0) toast.success(`Marked ${countColumns(marked)} safe`);
      else toast.info(`${table.name} changed, so no columns were marked`);
    } catch {
      toast.error("Failed to mark every column safe. Try again.");
    }
  };

  return () =>
    confirm({
      title: `Mark ${countColumns(toMark.length)} safe`,
      description: [
        `Agents will be able to read the values in ${listColumnNames(toMark)}.`,
        likely.length > 0 &&
          `Likely sensitive, so left unclassified: ${listColumnNames(likely)}.`,
        unsampled.length > 0 &&
          `No values to check, so left unclassified: ${listColumnNames(unsampled)}.`,
        "Columns marked Sensitive stay as they are.",
      ]
        .filter(Boolean)
        .join(" "),
      confirmLabel: "Mark safe",
      onConfirm: markSafe,
    });
}

/** Shows the source's tables as top-bar tabs while one is open. */
function useTableTabs(
  tables: DataTable[],
  activeTableId: string | null,
  onSelectTable: (tableId: string) => void,
) {
  const tabs = useMemo(
    () =>
      activeTableId
        ? {
            label: "Tables",
            tabs: tables.map((table) => ({
              id: table.id,
              label: table.name,
              icon: <TableIcon className="size-3.5" />,
            })),
            activeId: activeTableId,
            onSelect: onSelectTable,
            panelId: TABLE_PANEL_ID,
            findLabel: "Find a table",
            findEmptyLabel: "No matching tables.",
          }
        : null,
    [activeTableId, tables, onSelectTable],
  );
  useTopBarTabs(tabs);
}

function tablesStatusOf(isLoading: boolean, isError: boolean): TablesStatus {
  if (isLoading) return "loading";
  return isError ? "error" : "ready";
}

/** The source is still loading, or does not exist. */
function SourceUnavailable({
  pending,
  onOpenDataSources,
}: {
  pending: boolean;
  onOpenDataSources: () => void;
}) {
  if (pending) {
    return <LoadingState title="Loading data source…" className="h-full" />;
  }
  return (
    <div className="flex h-full items-center justify-center">
      <div className="text-center">
        <h2 className="text-xl font-semibold">Data source not found</h2>
        <p className="mt-2 text-sm text-neutral-fg-subtle">
          The data source you&apos;re looking for doesn&apos;t exist.
        </p>
        <Button
          label="Go to Data sources"
          onClick={onOpenDataSources}
          className="mt-4"
        />
      </div>
    </div>
  );
}

/**
 * The centre when no table is open: tables still loading or failed, or a
 * source with none yet — one heading, one line, one way forward.
 */
function NoTableCentre({
  tablesStatus,
  sourceId,
  sourceType,
  isFileSource,
  importAction,
  onImported,
  onImportingChange,
  onOpenDataSources,
}: {
  tablesStatus: TablesStatus;
  sourceId: UUID;
  sourceType: string;
  isFileSource: boolean;
  importAction: React.ReactNode;
  onImported: (tableId: UUID) => void;
  onImportingChange: (importing: boolean) => void;
  onOpenDataSources: () => void;
}) {
  if (tablesStatus === "loading") {
    return <LoadingState title="Loading tables…" className="h-full" />;
  }
  if (tablesStatus === "error") {
    return (
      <CentreMessage
        role="alert"
        title="Couldn't load tables"
        line="Something went wrong. Check your connection and try again."
      />
    );
  }
  // Keyed on the stored type, not the registry entry: the registry hydrates
  // asynchronously and would briefly render the generic state for GA4.
  if (sourceType === "googleAnalytics") {
    return (
      <Ga4PropertyPicker
        key={sourceId}
        sourceId={sourceId}
        onImported={onImported}
        onImportingChange={onImportingChange}
      />
    );
  }
  if (importAction) {
    return (
      <CentreMessage
        title="No tables yet"
        line={
          isFileSource
            ? "Import a CSV, Excel, or JSON file to add a table."
            : "Choose what to import from this source."
        }
        action={importAction}
      />
    );
  }
  return (
    <CentreMessage
      title="No tables yet"
      line="Choose tables from Add source on the Data sources page."
      action={
        <Button
          variant="outline"
          label="Go to Data sources"
          onClick={onOpenDataSources}
        />
      }
    />
  );
}

/** Tells the person looking at a table that an agent waits on its columns. */
function ColumnReviewNotice({ tableId }: { tableId: string }) {
  const waiting = useWaitingColumnReviews()?.find(
    (entry) => entry.tableId === tableId,
  );
  const review = useColumnReviewDialog((state) => state.review);
  if (!waiting) return null;
  return (
    <div
      role="status"
      className="mb-2 flex shrink-0 items-center gap-2 rounded-[var(--inner-radius)] bg-neutral-bg-subtle py-1.5 pr-1.5 pl-3 text-sm"
    >
      <ShieldIcon
        aria-hidden
        className="size-4 shrink-0 text-neutral-fg-subtle"
      />
      <span className="min-w-0 flex-1">
        An agent asks to read {countColumns(waiting.fields.length)} of this
        table.
      </span>
      <Button size="sm" label="Review" onClick={() => review(tableId)} />
    </div>
  );
}

/** Above the grid: find a column, the table's size, and grid or list. */
function TableToolbar({
  columnQuery,
  onColumnQueryChange,
  rowCount,
  columnCount,
  view,
  onViewChange,
}: {
  columnQuery: string;
  onColumnQueryChange: (query: string) => void;
  rowCount: number | undefined;
  columnCount: number;
  view: TablePreviewView;
  onViewChange: (view: TablePreviewView) => void;
}) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 pb-2">
      <div className="relative w-56 min-w-28 shrink">
        <SearchIcon
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-2 h-3.5 w-3.5 -translate-y-1/2 text-neutral-fg-subtle"
        />
        <Input
          variant="outline"
          size="sm"
          aria-label="Find column"
          placeholder="Find column"
          value={columnQuery}
          onChange={(event) => onColumnQueryChange(event.target.value)}
          className="pl-7"
        />
      </div>
      {/* The table's size never truncates; the find field gives way first. */}
      <span className="flex-1 shrink-0 text-xs whitespace-nowrap tabular-nums text-neutral-fg-subtle">
        {rowCount === undefined ? "" : `${rowCount.toLocaleString()} rows · `}
        {columnCount} {columnCount === 1 ? "column" : "columns"}
      </span>
      <Toggle
        size="sm"
        value={view}
        onValueChange={onViewChange}
        options={[
          { value: "grid", label: "Grid", icon: <TableIcon aria-hidden /> },
          {
            value: "columns",
            label: "Columns",
            icon: <ListIcon aria-hidden />,
          },
        ]}
      />
    </div>
  );
}

/** The open table's actions in the header; "Start a report" leads. */
function TableActions({
  table,
  importAction,
  canRefresh,
  onSignInExpired,
  isStartingReport,
  onStartReport,
  onMarkColumnsSafe,
  onClearCache,
  onDelete,
}: {
  table: DataTable;
  importAction: React.ReactNode;
  canRefresh: boolean;
  onSignInExpired?: () => void;
  isStartingReport: boolean;
  onStartReport: () => void;
  /** Offered only while the table has unclassified columns to mark. */
  onMarkColumnsSafe?: () => void;
  /** Offered only for a remote table with fetched rows to clear. */
  onClearCache?: () => void;
  onDelete: () => void;
}) {
  return (
    <>
      {importAction}
      {canRefresh && (
        <RefreshTableButton
          key={table.id}
          size="sm"
          tableId={table.id}
          tableName={table.name}
          onSignInExpired={onSignInExpired}
        />
      )}
      <Button
        size="sm"
        icon={DashboardIcon}
        label="Start a dashboard"
        loading={isStartingReport}
        onClick={onStartReport}
      />
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              label="More table actions"
              variant="ghost"
              size="sm"
              iconOnly
              icon={MoreIcon}
            />
          }
        />
        <DropdownMenuContent align="end">
          {onMarkColumnsSafe && (
            <DropdownMenuItem onClick={onMarkColumnsSafe}>
              <ShieldIcon className="mr-2 h-4 w-4" />
              Mark unclassified columns safe
            </DropdownMenuItem>
          )}
          {onClearCache && (
            <DropdownMenuItem onClick={onClearCache}>
              <ResetIcon className="mr-2 h-4 w-4" />
              Clear cached data
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            onClick={onDelete}
            className="text-palette-danger focus:text-palette-danger"
          >
            <DeleteIcon className="mr-2 h-4 w-4" />
            Delete table
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

/** Renews an expired Google sign-in found by Refresh, for this same source. */
function SignInAgainDialog({
  open,
  onClose,
  sourceId,
}: {
  open: boolean;
  onClose: () => void;
  sourceId: UUID;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Sign in to Google again</DialogTitle>
        </DialogHeader>
        {open && (
          <Ga4SignInAgain
            sourceId={sourceId}
            onSignedIn={() => {
              onClose();
              toast.success("Signed in to Google again. Refresh to update.");
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Where "Import" leads: a file for Local Files (it always lands in that
 * source), or another table the remote source offers.
 */
function SourceImportDialog({
  open,
  onClose,
  source,
  isFileSource,
  tables,
  onImported,
}: {
  open: boolean;
  onClose: () => void;
  source: DataSource;
  isFileSource: boolean;
  tables: DataTable[];
  onImported: (tableId: UUID) => void;
}) {
  if (isFileSource) {
    return (
      <DataPickerModal
        isOpen={open}
        onClose={onClose}
        title="Import a file"
        showSources={false}
        // Files always land in Local Files, the one file-backed source, so
        // only file connectors keep the import in this source.
        connectorSourceTypes={FILE_CONNECTORS}
        onTableSelect={(tableId) => {
          onClose();
          onImported(tableId as UUID);
        }}
      />
    );
  }
  if (!isListableRemoteConnector(source.type)) return null;
  return (
    <ImportTablesDialog
      open={open}
      onClose={onClose}
      sourceId={source.id}
      sourceType={source.type}
      importedResourceIds={new Set(tables.map((table) => table.table))}
      onImported={onImported}
    />
  );
}

/**
 * The source's name, edited in place in the header. Saved when the field is
 * left; Escape or a failed save puts the saved name back.
 */
/** The open table's name, or the source's editable name with no table open. */
function PageTitle({
  tableName,
  sourceName,
  onRename,
}: {
  tableName: string | null;
  sourceName: string;
  onRename: (name: string) => Promise<boolean>;
}) {
  if (tableName !== null)
    return (
      <h1 className="min-w-0 flex-1 truncate px-1.5 text-[13px] font-semibold text-neutral-fg">
        {tableName}
      </h1>
    );
  return (
    <SourceNameInput
      savedName={sourceName}
      onRename={onRename}
      className="w-auto min-w-16 flex-1 font-semibold"
    />
  );
}

function SourceNameInput({
  savedName,
  onRename,
  className,
}: {
  savedName: string;
  onRename: (name: string) => Promise<boolean>;
  className?: string;
}) {
  const [name, setName] = useState(savedName);
  const [shownSavedName, setShownSavedName] = useState(savedName);
  // Escape blurs the field before the reset above re-renders, so the blur's
  // commit would still see the edit; the flag tells it to save nothing.
  const cancelledRef = useRef(false);
  // A rename from elsewhere replaces what the field shows.
  if (shownSavedName !== savedName) {
    setShownSavedName(savedName);
    setName(savedName);
  }

  const commit = async () => {
    if (cancelledRef.current) {
      cancelledRef.current = false;
      return;
    }
    const next = name.trim();
    if (!next || next === savedName) {
      setName(savedName);
      return;
    }
    if (!(await onRename(next))) setName(savedName);
  };

  return (
    <Input
      variant="ghost"
      size="sm"
      aria-label="Source name"
      value={name}
      onChange={(event) => setName(event.target.value)}
      onBlur={() => void commit()}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") {
          cancelledRef.current = true;
          setName(savedName);
          event.currentTarget.blur();
        }
      }}
      placeholder="Untitled source"
      // A ghost well: reads as text until hovered or focused.
      className={`truncate motion-reduce:transition-none ${className ?? ""}`}
    />
  );
}

/** The column inspector, saving its edits to the column's field. */
function FieldInspectorPane({
  tableId,
  field,
  analysis,
  sampleValues,
}: {
  tableId: UUID;
  field: Field;
  analysis?: ColumnAnalysis;
  sampleValues: string[];
}) {
  const commitBatch = useMutation(api.app.commitBatch);
  const updateField = async (updates: Partial<Field>) => {
    try {
      await commitBatch({
        commands: [
          cmd("UpdateField", { nodeId: tableId, fieldId: field.id, updates }),
        ],
      });
      return true;
    } catch {
      return false;
    }
  };

  return (
    <ColumnInspector
      field={field}
      analysis={analysis}
      sampleValues={sampleValues}
      onRename={async (name) => {
        const saved = await updateField({ name });
        if (!saved) toast.error("Failed to rename column");
        return saved;
      }}
      // Confirming a classifier suggestion keeps its reasons; deliberate
      // marking or clearing is recorded as a user decision.
      onSetSensitivity={async (sensitivity, reasons) => {
        if (
          !(await updateField(buildSensitivityUpdate(sensitivity, reasons)))
        ) {
          toast.error("Failed to update column sensitivity");
          return;
        }
        toast.success(SENSITIVITY_TOASTS[sensitivity]);
      }}
    />
  );
}

function ConvexStatus({
  status,
  sourceId,
}: {
  status: unknown;
  sourceId: string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 px-2 py-1 text-sm text-neutral-fg-subtle">
      <span role="status">{convexStatus(status)}</span>
      {status === "review" && <ConvexReview sourceId={sourceId} />}
    </div>
  );
}
function convexStatus(status: unknown) {
  if (status === "error")
    return "Convex update failed. Check the connection and field types.";
  if (status === "review")
    return "Convex fields changed. New fields are excluded.";
  if (status === "live") return "Convex · Live";
  return "Connecting to Convex…";
}
