import { ArtifactEmptyState } from "@/components/artifacts/ArtifactCollection";
import { PageHeader } from "@/components/shell/PageHeader";
import { InlineNameInput } from "@/components/InlineNameInput";
import { DataPickerModal } from "@/components/data-sources/DataPickerModal";
import {
  APP_SECTIONS,
  useAppBreadcrumbs,
} from "@/components/shell/app-breadcrumbs";
import { queryStatus } from "@/data/query-status";
import { useArtifactList } from "@/data/artifact-lists";
import { useCreateInsight } from "@/hooks/useCreateInsight";
import { CHART_ICONS, type WorkbenchTabItem } from "@dashframe/ui";
import { useMutation } from "convex/react";
import {
  controlInputType,
  DashboardControlBar,
} from "@/components/dashboards/DashboardControlBar";
import { DashboardControlsManager } from "@/components/dashboards/DashboardControlsManager";
import { DashboardGrid } from "@/components/dashboards/DashboardGrid";
import { PublishHistorySheet } from "@/components/publish-history/PublishHistorySheet";
import { ReportChartTab } from "@/components/dashboards/ReportChartTab";
import { useTopBarTabs } from "@/components/shell/topbar-tabs";
import {
  resolveInsightAvailableFields,
  type CombinedField,
} from "@/lib/insights/compute-combined-fields";
import {
  disambiguateLabels,
  NEW_CHART_SIZE,
  buildAddTileCommands,
  resolveChartTabs,
  startNewChartTab,
  tabAfterClose,
  useReportChartTabs,
  type ChartTab,
} from "@/lib/reports/chart-tabs";
import {
  pendingDraftLabel,
  usePendingReportDrafts,
} from "@/lib/reports/use-pending-report-drafts";
import { useWebMCPPageStore } from "@/lib/stores/webmcp-page-store";
import { api } from "@dashframe/convex-backend/api";
import {
  cmd,
  type DashboardItem,
  type DashboardItemType,
  type InsightFilter,
  type UUID,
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
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  LoadingState,
} from "@wystack/ui-react";
import {
  ChartIcon,
  CheckIcon,
  DashboardIcon,
  EditIcon,
  FileIcon,
  PlusIcon,
} from "@wystack/ui-react/icons";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BookmarkIcon, HistoryIcon } from "lucide-react";
import { toast } from "sonner";

const REPORT_TRAIL = [APP_SECTIONS.reports];

interface DashboardDetailContentProps {
  dashboardId: string;
  /** The chart tab open in the URL; the report itself when absent. */
  chartId?: string | null;
  /** Opens a chart tab, or the report with `null`. */
  onSelectChart?: (chartId: string | null) => void;
  /** Open with the chart picker showing: a project's first report. */
  openChartPicker?: boolean;
}

const REPORT_TAB_ID = "report";
const REPORT_PANEL_ID = "report-panel";
const NO_CHART_TABS: ChartTab[] = [];

/** "3 charts · 1 note": what the report holds, in the words its tiles use. */
export function formatReportContentsCount(
  items: readonly Pick<DashboardItem, "type">[],
): string {
  const charts = items.filter((item) => item.type === "visualization").length;
  const notes = items.length - charts;
  const parts = [
    charts > 0 && `${charts} chart${charts === 1 ? "" : "s"}`,
    notes > 0 && `${notes} note${notes === 1 ? "" : "s"}`,
  ].filter(Boolean);
  return parts.join(" · ");
}

export default function DashboardDetailContent({
  dashboardId,
  chartId = null,
  onSelectChart,
  openChartPicker = false,
}: DashboardDetailContentProps) {
  const navigate = useNavigate();

  const {
    data: dashboards = [],
    isLoading,
    isFetching,
    isError: dashboardsLoadError,
  } = queryStatus(useArtifactList({ query: api.app.listDashboards, args: {} }));
  const {
    data: visualizations = [],
    isLoading: visualizationsLoading,
    isError: visualizationsLoadError,
  } = queryStatus(
    useArtifactList({ query: api.app.listVisualizations, args: {} }),
  );
  const {
    data: insights = [],
    isLoading: insightsLoading,
    isError: insightsLoadError,
  } = queryStatus(useArtifactList({ query: api.app.listInsights, args: {} }));
  const {
    data: dataTables = [],
    isLoading: dataTablesLoading,
    isError: dataTablesLoadError,
  } = queryStatus(useArtifactList({ query: api.app.listDataTables, args: {} }));
  const commitBatch = useMutation(api.app.commitBatch);
  const { createChartInsight } = useCreateInsight();

  // Find the dashboard
  const dashboard = useMemo(
    () => dashboards.find((d) => d.id === dashboardId),
    [dashboards, dashboardId],
  );
  const pendingDraft = usePendingReportDrafts(
    dashboards,
    visualizations,
  ).pendingDrafts.get(dashboardId);
  const questionMetadataAvailable = !insightsLoading && !insightsLoadError;
  // The report's own tab, first in the top-bar strip, stands in for its name:
  // the trail stops at the section so the name is not shown twice.
  useAppBreadcrumbs(REPORT_TRAIL);

  // ── Chart tabs ───────────────────────────────────────────────────────────
  const storedChartTabs =
    useReportChartTabs((state) => state.tabsByReport[dashboardId]) ??
    NO_CHART_TABS;
  const openChartTab = useReportChartTabs((state) => state.open);
  const closeStoredChartTab = useReportChartTabs((state) => state.close);
  const landChartTab = useReportChartTabs((state) => state.land);
  const loadedReportId = dashboard?.id;
  const retireUnowned = useMutation(api.charts.retireUnowned);
  useEffect(() => {
    if (
      !loadedReportId ||
      !questionMetadataAvailable ||
      visualizationsLoading ||
      visualizationsLoadError
    )
      return;
    let active = true;
    const cleanup = async () => {
      let more = true;
      while (active && more)
        more = await retireUnowned({ reportId: loadedReportId });
    };
    cleanup().catch(() =>
      toast.error(
        "Couldn't clean up old unfinished charts. Reopen this dashboard to retry.",
      ),
    );
    return () => {
      active = false;
    };
  }, [
    loadedReportId,
    questionMetadataAvailable,
    visualizationsLoading,
    visualizationsLoadError,
    retireUnowned,
  ]);
  const unfinished = useMemo(
    () =>
      insights.flatMap((insight) => {
        const mark = insight.unfinishedChart;
        return mark?.reportId === dashboardId
          ? [
              {
                id: mark.chartId,
                insightId: insight.id,
                revision: mark.revision,
                name: insight.name,
              },
            ]
          : [];
      }),
    [insights, dashboardId],
  );
  const chartIds = useMemo(
    () =>
      visualizationsLoading || visualizationsLoadError
        ? null
        : new Set(visualizations.map((visualization) => visualization.id)),
    [visualizations, visualizationsLoading, visualizationsLoadError],
  );
  // The tab just closed. Its id stays in the URL until navigation opens the
  // next tab; until then it must neither show nor count as a stale link.
  const [closedChartId, setClosedChartId] = useState<string | null>(null);
  // Once the URL has moved on, a later link to the closed chart opens it.
  if (closedChartId !== null && chartId !== closedChartId) {
    setClosedChartId(null);
  }
  const chartTabs = useMemo(
    () =>
      resolveChartTabs(
        storedChartTabs,
        chartId === closedChartId ? null : chartId,
        chartIds,
        unfinished,
      ),
    [storedChartTabs, chartId, chartIds, closedChartId, unfinished],
  );
  const activeChartTab = chartTabs.find((tab) => tab.id === chartId) ?? null;

  const selectChart = useCallback(
    (id: string | null) => onSelectChart?.(id),
    [onSelectChart],
  );

  // A chart opened by link joins the open tabs, so it stays open when the
  // report tab is selected. A link to a chart that is gone opens the report.
  useEffect(() => {
    if (!activeChartTab) return;
    if (storedChartTabs.some((tab) => tab.id === activeChartTab.id)) return;
    const { id, insightId } = activeChartTab;
    openChartTab(dashboardId, { id, insightId });
  }, [activeChartTab, dashboardId, openChartTab, storedChartTabs]);
  useEffect(() => {
    if (!chartId || !chartIds || !questionMetadataAvailable || activeChartTab)
      return;
    if (chartId === closedChartId) return;
    selectChart(null);
  }, [
    activeChartTab,
    chartId,
    chartIds,
    closedChartId,
    selectChart,
    questionMetadataAvailable,
  ]);

  const editChart = useCallback(
    (visualizationId: string) => {
      setClosedChartId(null);
      openChartTab(dashboardId, { id: visualizationId });
      selectChart(visualizationId);
    },
    [dashboardId, openChartTab, selectChart],
  );

  // Close only changes this session. The report menu is backed by the
  // server, including after another window updates or discards a chart.
  const closeChartTab = useCallback(
    (tabId: string) => {
      if (tabId === chartId) setClosedChartId(tabId);
      closeStoredChartTab(dashboardId, tabId);
      const next = tabAfterClose(chartTabs, tabId, chartId);
      if (next !== chartId) selectChart(next);
    },
    [chartId, chartTabs, closeStoredChartTab, dashboardId, selectChart],
  );

  const handleChartLanded = useCallback(
    (tabId: string) => landChartTab(dashboardId, tabId),
    [dashboardId, landChartTab],
  );

  const [isChartPickerOpen, setIsChartPickerOpen] = useState(openChartPicker);
  // A double click on a table must start one chart, not two.
  const startingChartRef = useRef(false);
  const startNewChart = async (tableId: string, tableName: string) => {
    if (startingChartRef.current) return null;
    startingChartRef.current = true;
    const tabId = await startNewChartTab(dashboardId, (id) =>
      createChartInsight(tableId, tableName, id),
    ).finally(() => {
      startingChartRef.current = false;
    });
    if (!tabId) return null;
    setIsChartPickerOpen(false);
    selectChart(tabId);
    return tabId;
  };

  const visualizationById = useMemo(
    () =>
      new Map(
        visualizations.map((visualization) => [
          visualization.id,
          visualization,
        ]),
      ),
    [visualizations],
  );
  const topBarTabItems = useMemo<WorkbenchTabItem[]>(() => {
    const labels = disambiguateLabels(
      chartTabs.map(
        (tab) =>
          visualizationById.get(tab.id)?.name ||
          unfinished.find((chart) => chart.id === tab.id)?.name ||
          "Untitled chart",
      ),
    );
    return [
      {
        id: REPORT_TAB_ID,
        label: dashboard?.name || "Untitled dashboard",
        icon: <DashboardIcon className="size-3.5" />,
        pinned: "start",
      },
      ...chartTabs.map((tab, index): WorkbenchTabItem => {
        const visualization = visualizationById.get(tab.id);
        const Icon = visualization
          ? CHART_ICONS[visualization.visualizationType]
          : ChartIcon;
        return {
          id: tab.id,
          label: labels[index]!,
          icon: <Icon className="size-3.5" />,
          closable: true,
          dashed: tab.insightId !== undefined,
        };
      }),
    ];
  }, [chartTabs, dashboard?.name, visualizationById, unfinished]);
  const activeTabId = activeChartTab?.id ?? REPORT_TAB_ID;
  const topBarTabs = useMemo(
    () =>
      dashboard
        ? {
            label: "Dashboard and its charts",
            tabs: topBarTabItems,
            activeId: activeTabId,
            onSelect: (id: string) =>
              selectChart(id === REPORT_TAB_ID ? null : id),
            onClose: closeChartTab,
            panelId: REPORT_PANEL_ID,
            findLabel: "Find a chart",
            findEmptyLabel: "No matching charts.",
          }
        : null,
    [activeTabId, closeChartTab, dashboard, selectChart, topBarTabItems],
  );
  useTopBarTabs(topBarTabs);

  // ── Controls ─────────────────────────────────────────────────────────────
  // View-local transient values for dashboard controls.  A viewer (or author)
  // turning a control writes here, NOT back to the saved dashboard.  This is
  // the ephemeral overlay described in the spec; the full promote-to-saved UX
  // is deferred to a later ticket.  Reset when the dashboard changes.
  const [controlTransientValues, setControlTransientValues] = useState<
    Map<string, InsightFilter["value"]>
  >(new Map());
  // Build fieldsByName map from all data tables referenced by the dashboard's
  // visualizations/insights.  Used by DashboardControlBar to detect field type
  // so the correct input (text/number/date) is rendered per control.
  const fieldsByName = useMemo<Map<string, CombinedField>>(() => {
    const map = new Map<string, CombinedField>();
    if (!dashboard) return map;

    const vizIds = new Set(
      dashboard.items
        .filter((i) => i.type === "visualization")
        .map((i) => i.visualizationId)
        .filter(Boolean),
    );
    const insightIds = new Set(
      visualizations.filter((v) => vizIds.has(v.id)).map((v) => v.insightId),
    );
    for (const insight of insights.filter((candidate) =>
      insightIds.has(candidate.id),
    )) {
      const fields = resolveInsightAvailableFields(
        insight,
        dataTables,
        insights,
      );
      for (const field of fields) {
        const key = field.columnName ?? field.name;
        if (!map.has(key)) map.set(key, field);
      }
    }
    return map;
  }, [dashboard, visualizations, insights, dataTables]);

  // WebMCP reads the controls on screen from here, and turns them the way the
  // person would.
  const setWebMCPDashboard = useWebMCPPageStore((state) => state.setDashboard);
  const controls = dashboard?.controls;
  useEffect(() => {
    setWebMCPDashboard({
      dashboardId,
      transientControlValues: Object.fromEntries(controlTransientValues),
      controlTypes: Object.fromEntries(
        (controls ?? []).map((control) => [
          control.id,
          controlInputType(control, fieldsByName),
        ]),
      ),
      setTransientControlValues: setControlTransientValues,
    });
    return () => setWebMCPDashboard(null);
  }, [
    controlTransientValues,
    controls,
    dashboardId,
    fieldsByName,
    setWebMCPDashboard,
  ]);

  // ── Local UI state ────────────────────────────────────────────────────────
  const [isEditable, setIsEditable] = useState(false);
  const [isSavedViewOpen, setIsSavedViewOpen] = useState(false);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isAddPending, setIsAddPending] = useState(false);
  const [selectedVizId, setSelectedVizId] = useState<string>("");

  // Redirect if not found — but only once any in-flight fetch has settled.
  // Guard on isFetching as well as isLoading: TanStack Query sets isLoading=false
  // when stale cached data exists even while a background refetch runs.  Without
  // the isFetching guard, navigating to /dashboards/<id> right after creation
  // sees stale cache → isLoading=false, dashboard=undefined → instant redirect
  // before the mutation invalidation re-fetch completes.
  useEffect(() => {
    if (!isLoading && !isFetching && !dashboardsLoadError && !dashboard) {
      navigate({ to: "/dashboards" });
    }
  }, [isLoading, isFetching, dashboardsLoadError, dashboard, navigate]);

  if (dashboardsLoadError || visualizationsLoadError || insightsLoadError) {
    return (
      <div className="flex h-full items-center justify-center px-6 text-center">
        <div>
          <h1 className="text-lg font-semibold text-neutral-fg">
            Couldn&apos;t load dashboard contents
          </h1>
          <p className="mt-2 text-sm text-neutral-fg-subtle">
            Something went wrong. Check your connection and try again.
          </p>
        </div>
      </div>
    );
  }

  // Show loading state until we have the dashboard (or any fetch is in progress)
  if (isLoading || isFetching || visualizationsLoading || !dashboard) {
    return <LoadingState title="Loading dashboard..." className="h-full" />;
  }

  const addItem = async (
    type: DashboardItemType,
    visualizationId?: string,
  ): Promise<boolean> => {
    setIsAddPending(true);
    try {
      await commitBatch({
        commands: buildAddTileCommands(dashboard.id, dashboard.items, {
          id: crypto.randomUUID() as UUID,
          type,
          ...(type === "visualization"
            ? NEW_CHART_SIZE
            : { width: 4, height: 3 }),
          visualizationId:
            type === "visualization" ? (visualizationId as UUID) : undefined,
          // A new note starts empty; its tile offers to write it.
          content: type === "markdown" ? "" : undefined,
        }),
      });
      return true;
    } catch (error) {
      console.error("Failed to add dashboard item", error);
      toast.error("Couldn't add dashboard item");
      return false;
    } finally {
      setIsAddPending(false);
    }
  };

  const handleAddSavedView = async () => {
    // Keep the dialog open on failure so the user's selection isn't lost.
    if (!(await addItem("visualization", selectedVizId))) return;
    setIsSavedViewOpen(false);
    setSelectedVizId("");
  };

  const handleSaveControls = async (
    controls: NonNullable<typeof dashboard.controls>,
  ) => {
    await commitBatch({
      commands: [
        cmd("SetDashboardControls", {
          dashboardId: dashboardId as UUID,
          controls,
        }),
      ],
    });
  };

  const chartPicker = (
    <DataPickerModal
      isOpen={isChartPickerOpen}
      onClose={() => setIsChartPickerOpen(false)}
      title="New chart"
      onTableSelect={startNewChart}
    />
  );

  if (activeChartTab) {
    return (
      <div
        id={REPORT_PANEL_ID}
        role="tabpanel"
        aria-label="Chart"
        className="h-full"
      >
        <ReportChartTab
          key={activeChartTab.id}
          report={dashboard}
          tab={activeChartTab}
          reports={dashboards}
          visualizations={visualizations}
          insights={insights}
          insightsLoaded={!insightsLoading}
          dataTables={dataTables}
          dataTablesLoaded={!dataTablesLoading && !dataTablesLoadError}
          onLanded={handleChartLanded}
          onClose={closeChartTab}
        />
      </div>
    );
  }

  return (
    <div
      id={REPORT_PANEL_ID}
      role="tabpanel"
      aria-label="Dashboard"
      // The report reads as a gallery: paper tiles on a tinted canvas.
      className="flex h-full flex-col bg-gallery-canvas"
    >
      <PageHeader
        // On the gallery canvas the header is part of the page, not a bar.
        className="border-transparent"
        title={
          <InlineNameInput
            key={dashboard.id}
            id={dashboard.id}
            name={dashboard.name}
            label="Dashboard name"
            placeholder="Untitled dashboard"
            failureMessage="Couldn't rename the dashboard"
            // Sized to the name, so the contents count stays beside it.
            className="-ml-1 field-sizing-content max-w-[calc(100%+0.25rem)]"
          />
        }
        meta={
          dashboard.items.length === 0
            ? "Nothing on it yet"
            : formatReportContentsCount(dashboard.items)
        }
        actions={
          <>
            {pendingDraft && (
              <Button
                size="sm"
                variant="ghost"
                icon={FileIcon}
                label={pendingDraftLabel(pendingDraft)}
                className="text-palette-warning"
                onClick={() =>
                  void navigate({
                    to: "/drafts/$draftId",
                    params: { draftId: pendingDraft.draftId },
                  })
                }
              />
            )}
            {unfinished.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={ChartIcon}
                      label={`Unfinished charts (${unfinished.length})`}
                    />
                  }
                />
                <DropdownMenuContent align="end">
                  {unfinished.map((chart) => (
                    <DropdownMenuItem
                      key={chart.id}
                      onClick={() => selectChart(chart.id)}
                    >
                      {chart.name}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon={HistoryIcon}
              label="Publish history"
              onClick={() => setIsHistoryOpen(true)}
            />
            {isEditable ? (
              <Button
                size="sm"
                icon={CheckIcon}
                label="Done editing"
                onClick={() => setIsEditable(false)}
              />
            ) : (
              <Button
                size="sm"
                variant="ghost"
                icon={EditIcon}
                label="Edit dashboard"
                onClick={() => setIsEditable(true)}
              />
            )}
            {isEditable && questionMetadataAvailable && (
              <DashboardControlsManager
                controls={dashboard.controls ?? []}
                items={dashboard.items}
                visualizations={visualizations}
                insights={insights}
                dataTables={dataTables}
                onSave={handleSaveControls}
              />
            )}
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    size="sm"
                    variant="outline"
                    icon={PlusIcon}
                    label="Add item"
                  />
                }
              />
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => setIsChartPickerOpen(true)}>
                  <ChartIcon className="mr-2 h-4 w-4" />
                  New chart
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setIsSavedViewOpen(true)}>
                  <BookmarkIcon aria-hidden className="mr-2 h-4 w-4" />
                  Existing chart
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={isAddPending}
                  onClick={() => void addItem("markdown")}
                >
                  <FileIcon className="mr-2 h-4 w-4" />
                  Note
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      />

      {/* Control Bar — only rendered when the dashboard has controls */}
      {questionMetadataAvailable && (dashboard.controls ?? []).length > 0 && (
        <DashboardControlBar
          controls={dashboard.controls!}
          fieldsByName={fieldsByName}
          transientValues={controlTransientValues}
          onTransientChange={setControlTransientValues}
        />
      )}

      {/* The report is the grid. An empty report is one invitation, not a
          set of zero counts. */}
      <div className="flex-1 overflow-y-auto px-2 pt-1 pb-8 sm:px-3">
        {dashboard.items.length === 0 ? (
          <div className="flex h-full items-center justify-center">
            <ArtifactEmptyState
              title="Put something on this dashboard"
              description="Build a chart from your data, or add one you already have."
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Button
                    label="Add a chart"
                    icon={PlusIcon}
                    onClick={() => setIsChartPickerOpen(true)}
                  />
                  <Button
                    variant="outline"
                    label="Use an existing chart"
                    onClick={() => setIsSavedViewOpen(true)}
                  />
                </div>
              }
            />
          </div>
        ) : (
          <DashboardGrid
            dashboard={dashboard}
            isEditable={isEditable}
            controlTransientValues={controlTransientValues}
            onEditChart={editChart}
          />
        )}
      </div>

      {chartPicker}

      <PublishHistorySheet
        open={isHistoryOpen}
        onOpenChange={setIsHistoryOpen}
        dashboardId={dashboardId}
      />

      <Dialog open={isSavedViewOpen} onOpenChange={setIsSavedViewOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add an existing chart</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 py-4">
            <Label>Chart</Label>
            <Select
              value={selectedVizId}
              onValueChange={(v) => setSelectedVizId(v ?? "")}
            >
              <SelectTrigger>
                <SelectValue placeholder="Choose a chart..." />
              </SelectTrigger>
              <SelectContent>
                {visualizations.map((viz) => (
                  <SelectItem key={viz.id} value={viz.id}>
                    {viz.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              label="Cancel"
              onClick={() => setIsSavedViewOpen(false)}
            />
            <Button
              label="Add item"
              onClick={handleAddSavedView}
              disabled={isAddPending || !selectedVizId}
            />
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
