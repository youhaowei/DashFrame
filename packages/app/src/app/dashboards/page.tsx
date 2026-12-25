import {
  useMutation,
  useQueries,
  useQuery_experimental as useQuery,
} from "convex/react";
import { ConvexError } from "convex/values";
import { queryStatus } from "@/data/query-status";
import { useArtifactList } from "@/data/artifact-lists";
import { useConfirmDialogStore, useToastStore } from "@/lib/stores";
import { useCollectionView, useShellStore } from "@/lib/stores/shell-store";
import { useNow } from "@/hooks/useNow";
import {
  formatRelativeTime,
  formatRelativeTimeWithVerb,
} from "@/lib/format-relative-time";
import {
  indexReportContents,
  resolveReportContents,
} from "@/lib/reports/report-contents";
import {
  pendingDraftsByReport,
  type PendingReportDraft,
} from "@/lib/reports/report-attention";
import {
  ArtifactCard,
  ArtifactCollection,
  ArtifactEmptyState,
  ArtifactGrid,
  ArtifactRow,
  ArtifactRowGroups,
  ArtifactRowOpen,
  ArtifactSection,
  ArtifactTile,
} from "@/components/artifacts/ArtifactCollection";
import {
  groupByRecency,
  type CollectionGroup,
} from "@/components/artifacts/collection-groups";
import { ReportMiniature } from "@/components/artifacts/ReportMiniature";
import {
  useWelcomeSession,
  WorkspaceWelcome,
} from "./_components/WorkspaceWelcome";
import { RoutedCardActionMenuTrigger } from "@/components/RoutedCardActionMenuTrigger";
import {
  sectionTrail,
  useAppBreadcrumbs,
} from "@/components/shell/app-breadcrumbs";
import { resolveInsightSourceDataTable } from "@/hooks/useInsightPagination";
import { api } from "@dashframe/convex-backend/api";
import {
  cmd,
  type Dashboard,
  type UUID,
  type Visualization,
} from "@dashframe/types";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Label,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  Input,
  LoadingState,
} from "@wystack/ui-react";
import {
  AlertCircleIcon,
  ArrowUpDownIcon,
  DashboardIcon,
  DeleteIcon,
  EditIcon,
  ExternalLinkIcon,
  FileIcon,
  PlusIcon,
} from "@wystack/ui-react/icons";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";

const RECENT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_START_QUESTIONS = 5;
const UNTITLED_REPORT = "Untitled dashboard";

type CreateReport = (
  name: string,
  options?: {
    firstVisualizationId?: UUID;
    /** Open the new report with its chart picker showing. */
    openChartPicker?: boolean;
  },
) => Promise<boolean>;

type ReportSort = "recent" | "name";

const SORT_LABELS: Record<ReportSort, string> = {
  recent: "Recent",
  name: "Name",
};

function touchedAt(row: { createdAt: number; updatedAt?: number }) {
  return Math.max(row.createdAt, row.updatedAt ?? 0);
}

/**
 * The reports each pending draft would change, read from the drafts' command
 * logs and traced through the charts and questions each report depends on.
 * Reports whether any query needed for that mapping failed so the page can
 * flag incomplete attention status without blocking browsing.
 */
function usePendingReportDrafts(
  dashboards: readonly Dashboard[],
  visualizations: readonly Visualization[],
) {
  const insightsQuery = queryStatus(
    useArtifactList({ query: api.app.listInsights, args: {} }),
  );
  const draftsQuery = queryStatus(
    useQuery({ query: api.app.listDrafts, args: {} }),
  );
  const insights = insightsQuery.data;
  const drafts = draftsQuery.data;
  // One stable request per set of drafts: `useQueries` resubscribes whenever
  // it is handed a new request object.
  const draftIdsKey = (drafts ?? []).map((draft) => draft.draftId).join(",");
  const requests = useMemo(
    () =>
      Object.fromEntries(
        (draftIdsKey ? draftIdsKey.split(",") : []).map((draftId) => [
          draftId,
          { query: api.app.getDraftLog, args: { draftId } },
        ]),
      ),
    [draftIdsKey],
  );
  const logs = useQueries(requests);
  const draftLogFailed = Object.values(logs).some(
    (entry) => entry instanceof Error,
  );
  const pendingDrafts = useMemo(() => {
    const loaded = (drafts ?? []).flatMap((draft) => {
      const commands = logs[draft.draftId];
      return Array.isArray(commands)
        ? [{ draftId: draft.draftId, commands }]
        : [];
    });
    return pendingDraftsByReport(
      { reports: dashboards, visualizations, insights: insights ?? [] },
      loaded,
    );
  }, [dashboards, visualizations, insights, drafts, logs]);

  return {
    pendingDrafts,
    unavailable: insightsQuery.isError || draftsQuery.isError || draftLogFailed,
  };
}

function pendingDraftLabel(draft: PendingReportDraft) {
  return `Draft · ${draft.changes} change${draft.changes === 1 ? "" : "s"} to review`;
}

/** "1 chart can't load": a report's actionable failure, worded once. */
function missingChartsLabel(count: number) {
  return `${count} chart${count === 1 ? "" : "s"} can't load`;
}

/**
 * "Is this report worth opening?": Empty only when nothing is placed on it;
 * otherwise its live chart count, which may be 0 on a text-only report.
 */
function contentLabel(itemCount: number, chartCount: number) {
  if (itemCount === 0) return "Empty";
  return `${chartCount} chart${chartCount === 1 ? "" : "s"}`;
}

/**
 * Recent questions that are on no report, each paired with the saved view that
 * would become the report's first tile. A report item places a saved view, so
 * a question without one has nothing to place and is left out.
 */
function useUnplacedRecentQuestions(
  dashboards: readonly Dashboard[],
  visualizations: readonly Visualization[],
) {
  const insightsQuery = queryStatus(
    useArtifactList({ query: api.app.listInsights, args: {} }),
  );
  const tablesQuery = queryStatus(
    useArtifactList({ query: api.app.listDataTables, args: {} }),
  );
  const sourcesQuery = queryStatus(
    useArtifactList({ query: api.app.listDataSources, args: {} }),
  );
  const insights = insightsQuery.data;
  const dataTables = tablesQuery.data;
  const dataSources = sourcesQuery.data;
  // "Recent" is judged once, when the empty state opens.
  const [openedAt] = useState(() => Date.now());

  const candidates = useMemo(() => {
    if (!insights) return [];
    const indexes = indexReportContents(visualizations);
    const placed = new Set(
      dashboards.flatMap(
        (dashboard) => resolveReportContents(dashboard, indexes).questionIds,
      ),
    );
    const latestViewByQuestion = new Map<string, Visualization>();
    for (const view of visualizations) {
      const current = latestViewByQuestion.get(view.insightId);
      if (!current || touchedAt(view) > touchedAt(current)) {
        latestViewByQuestion.set(view.insightId, view);
      }
    }
    const cutoff = openedAt - RECENT_WINDOW_MS;

    return insights
      .filter(
        (insight) =>
          !placed.has(insight.id) &&
          latestViewByQuestion.has(insight.id) &&
          touchedAt(insight) >= cutoff,
      )
      .sort((a, b) => touchedAt(b) - touchedAt(a))
      .slice(0, MAX_START_QUESTIONS)
      .map((insight) => {
        const table = resolveInsightSourceDataTable(
          insight,
          dataTables ?? [],
          insights,
        );
        return {
          insight,
          viewId: latestViewByQuestion.get(insight.id)!.id,
          tableName: table?.name,
          sourceType: dataSources?.find(
            (source) => source.id === table?.dataSourceId,
          )?.type,
        };
      });
  }, [dashboards, visualizations, insights, dataTables, dataSources, openedAt]);

  return {
    // Cards name their table, so wait for tables too or they flash "Unknown".
    isLoading:
      insightsQuery.isLoading ||
      tablesQuery.isLoading ||
      sourcesQuery.isLoading,
    candidates,
    // Unknown is not zero: a failed load must not claim there is no data.
    hasNoDataSources: !sourcesQuery.isError && dataSources?.length === 0,
    hasNoQuestions: !insightsQuery.isError && insights?.length === 0,
    // A failed question load is not an empty candidate list either.
    questionsLoadError: insightsQuery.isError,
    // Unknown tables are not zero tables: the welcome's import needs them.
    tablesLoadError: tablesQuery.isError,
  };
}

/**
 * The empty reports list. A recent question that is not on a report yet is the
 * likeliest first tile, so those come first; otherwise one action creates the
 * report and the first chart is added from inside it.
 */
function ReportsStart({
  dashboards,
  visualizations,
  isCreating,
  onCreate,
  onSampleReady,
}: {
  dashboards: readonly Dashboard[];
  visualizations: readonly Visualization[];
  isCreating: boolean;
  onCreate: CreateReport;
  onSampleReady: (dashboardId: string) => void;
}) {
  const {
    isLoading,
    candidates,
    hasNoDataSources,
    hasNoQuestions,
    questionsLoadError,
    tablesLoadError,
  } = useUnplacedRecentQuestions(dashboards, visualizations);
  const welcome = useWelcomeSession({
    isCreating,
    // With nothing to place yet, the first report opens on the chart picker,
    // which can also connect data.
    onCreateBlank: () => onCreate(UNTITLED_REPORT, { openChartPicker: true }),
    onSampleReady,
  });

  // The welcome's own import creates Local Files before its table, so the
  // project stops looking new mid-import; the welcome stays until that import
  // leaves the page or its failure can be retried.
  if (welcome.held) return <WorkspaceWelcome session={welcome} />;

  if (isLoading) return null;

  // A project with nothing in it is the one place the product introduces
  // itself; a project that lost its data, or whose load failed, is not new.
  if (
    candidates.length === 0 &&
    hasNoDataSources &&
    hasNoQuestions &&
    !tablesLoadError
  ) {
    return <WorkspaceWelcome session={welcome} />;
  }

  let loadErrorMessage: string | null = null;
  if (questionsLoadError)
    loadErrorMessage =
      "Couldn't load your recent insights. Check your connection and reload.";
  else if (tablesLoadError)
    loadErrorMessage =
      "Couldn't load your data tables. Check your connection and reload.";

  if (candidates.length === 0) {
    return (
      <ArtifactEmptyState
        title="No dashboards yet"
        description="A dashboard is a page of charts and tables over your data. Create one and add the first chart from inside it."
        action={
          <div className="flex flex-col items-center gap-3">
            {/* Creating a report needs no question, so the action stays; the
                notice says why no recent question is offered. */}
            {loadErrorMessage && (
              <p role="alert" className="text-[13px] text-palette-danger">
                {loadErrorMessage}
              </p>
            )}
            <Button
              icon={PlusIcon}
              label="Create your first dashboard"
              loading={isCreating}
              onClick={() => onCreate(UNTITLED_REPORT)}
            />
            {hasNoDataSources && (
              // Reads as a link at rest, not only on hover.
              <Link
                to="/data-sources"
                className="rounded-sm text-[13px] text-neutral-fg-subtle underline decoration-neutral-fg/25 underline-offset-4 transition-colors hover:text-neutral-fg hover:decoration-neutral-fg/60 focus-visible:ring-2 focus-visible:ring-neutral-ring focus-visible:outline-none motion-reduce:transition-none"
              >
                or connect data first
              </Link>
            )}
          </div>
        }
      />
    );
  }

  return (
    <section aria-labelledby="reports-start-title" className="space-y-4">
      <div>
        <h2
          id="reports-start-title"
          className="text-[15px] font-semibold tracking-[-0.01em]"
        >
          No dashboards yet
        </h2>
        <p className="mt-1 text-[13px] text-neutral-fg-subtle">
          Start one from a recent insight, or from a blank page.
        </p>
      </div>
      <ArtifactGrid>
        {candidates.map(({ insight, viewId, tableName, sourceType }) => (
          <ArtifactCard
            key={insight.id}
            name={insight.name}
            headingLevel={3}
            icon={<FileIcon className="size-4" />}
            metadata={
              <>
                {tableName || "Unknown table"}
                {sourceType && (
                  <>
                    <span aria-hidden="true"> · </span> {sourceType}
                  </>
                )}
              </>
            }
            footer={
              <Button
                size="sm"
                variant="outline"
                label="Start dashboard"
                disabled={isCreating}
                onClick={() =>
                  onCreate(UNTITLED_REPORT, { firstVisualizationId: viewId })
                }
              />
            }
          />
        ))}
        {/* Dashed: an unset report, the house mark for "choose". */}
        <button
          type="button"
          disabled={isCreating}
          onClick={() => onCreate(UNTITLED_REPORT)}
          className="flex min-h-24 items-center justify-center gap-2 rounded-[var(--inner-radius)] border border-dashed border-neutral-fg/[0.16] p-4 text-[13px] text-neutral-fg-subtle transition-colors hover:bg-neutral-bg-subtle hover:text-neutral-fg focus-visible:ring-2 focus-visible:ring-neutral-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none"
        >
          <PlusIcon aria-hidden className="size-3.5" />
          Blank dashboard
        </button>
      </ArtifactGrid>
    </section>
  );
}

function ReportsCollectionContent({
  hasLoadError,
  isEmpty,
  searchQuery,
  onClearSearch,
  emptyState,
  children,
}: {
  hasLoadError: boolean;
  isEmpty: boolean;
  searchQuery: string;
  onClearSearch: () => void;
  emptyState: ReactNode;
  children: ReactNode;
}) {
  if (hasLoadError) {
    return (
      <ArtifactEmptyState
        title="Couldn't load dashboards"
        description="Something went wrong. Check your connection and try again."
      />
    );
  }

  if (!isEmpty) return children;

  if (searchQuery) {
    return (
      <ArtifactEmptyState
        title="No dashboards found"
        description={`No dashboards match "${searchQuery}"`}
        action={
          <Button
            variant="outline"
            label="Clear search"
            onClick={onClearSearch}
          />
        }
      />
    );
  }

  return emptyState;
}

export default function DashboardsPage() {
  const navigate = useNavigate();
  useAppBreadcrumbs(sectionTrail("reports"));
  const {
    data: dashboards = [],
    isLoading: dashboardsLoading,
    isError: dashboardsLoadError,
  } = queryStatus(useArtifactList({ query: api.app.listDashboards, args: {} }));
  const {
    data: visualizations = [],
    isLoading: visualizationsLoading,
    isError: visualizationsLoadError,
  } = queryStatus(
    useArtifactList({ query: api.app.listVisualizations, args: {} }),
  );
  const commitBatch = useMutation(api.app.commitBatch);
  const { showError } = useToastStore();
  const { confirm } = useConfirmDialogStore();

  // The name dialog: naming a new report, or renaming the one it holds.
  const [naming, setNaming] = useState<
    { kind: "create" } | { kind: "rename"; report: Dashboard } | null
  >(null);
  const [isRenaming, setIsRenaming] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [newDashboardName, setNewDashboardName] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [sort, setSort] = useState<ReportSort>("recent");
  const { pendingDrafts, unavailable: attentionUnavailable } =
    usePendingReportDrafts(dashboards, visualizations);
  const view = useCollectionView("report");
  const setCollectionView = useShellStore((state) => state.setCollectionView);
  const now = useNow();

  const handleDelete = (id: string, name: string) => {
    confirm({
      title: "Delete dashboard",
      description: `Are you sure you want to delete "${name}"? This action cannot be undone.`,
      confirmLabel: "Delete",
      variant: "destructive",
      onConfirm: async () => {
        try {
          await commitBatch({
            commands: [cmd("DeleteNode", { id: id as UUID })],
          });
        } catch (error) {
          showError(
            error instanceof ConvexError && error.data === "unfinished_charts"
              ? "Open the dashboard and finish or discard its unfinished charts before deleting it."
              : "Failed to delete dashboard. Please try again.",
          );
        }
      },
    });
  };

  /** Create a report, optionally with a saved view as its first tile, and open it. */
  const createReport: CreateReport = async (
    name,
    { firstVisualizationId, openChartPicker } = {},
  ) => {
    const id = crypto.randomUUID() as UUID;
    setIsCreating(true);
    try {
      await commitBatch({
        commands: [
          cmd("CreateDashboard", { id, name }),
          ...(firstVisualizationId
            ? [
                cmd("AddDashboardItem", {
                  dashboardId: id,
                  item: {
                    id: crypto.randomUUID() as UUID,
                    type: "visualization",
                    visualizationId: firstVisualizationId,
                    x: 0,
                    y: 0,
                    width: 6,
                    height: 6,
                  },
                }),
              ]
            : []),
        ],
      });
    } catch {
      showError("Failed to create dashboard. Please try again.");
      return false;
    } finally {
      setIsCreating(false);
    }

    navigate({
      to: `/dashboards/${id}`,
      ...(openChartPicker ? { search: { pickChart: true } } : {}),
    } as never);
    return true;
  };

  // A sample that settles after the reader left must not pull them back.
  const activeRef = useRef(true);
  useEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
    };
  }, []);
  const openSample = (id: string) => {
    if (activeRef.current) navigate({ to: `/dashboards/${id}` } as never);
  };

  const openNaming = (next: NonNullable<typeof naming>) => {
    setNewDashboardName(next.kind === "rename" ? next.report.name : "");
    setNaming(next);
  };

  const renameReport = async (report: Dashboard, name: string) => {
    if (name === report.name) return true;
    setIsRenaming(true);
    try {
      await commitBatch({
        commands: [cmd("RenameNode", { id: report.id, name })],
      });
      return true;
    } catch {
      showError("Failed to rename dashboard. Please try again.");
      return false;
    } finally {
      setIsRenaming(false);
    }
  };

  const isSavingName = isCreating || isRenaming;
  const handleSaveName = async () => {
    const name = newDashboardName.trim();
    if (!name || !naming || isSavingName) return;
    const saved =
      naming.kind === "rename"
        ? await renameReport(naming.report, name)
        : await createReport(name);
    if (saved) setNaming((open) => (open === naming ? null : open));
  };

  // Newest first by default: the report worked on last is the likeliest one
  // to reopen.
  const filteredDashboards = (
    searchQuery.trim()
      ? dashboards.filter((dashboard) =>
          dashboard.name
            .toLowerCase()
            .includes(searchQuery.trim().toLowerCase()),
        )
      : [...dashboards]
  ).sort((a, b) =>
    sort === "name"
      ? a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
      : touchedAt(b) - touchedAt(a),
  );
  const reportContentIndexes = useMemo(
    () => indexReportContents(visualizations),
    [visualizations],
  );
  const hasLoadError = dashboardsLoadError || visualizationsLoadError;
  const contentsOf = (dashboard: Dashboard) =>
    resolveReportContents(dashboard, reportContentIndexes);
  const reportContentLabel = (dashboard: Dashboard) =>
    contentLabel(
      dashboard.items.length,
      contentsOf(dashboard).savedViews.length,
    );
  // Reports with a chart that can't load lead the page; routine healthy
  // reports stay quiet below them.
  const needsAttentionFor = (dashboard: Dashboard) =>
    contentsOf(dashboard).missingCharts > 0 || pendingDrafts.has(dashboard.id);
  const needsAttention = filteredDashboards.filter(needsAttentionFor);
  const healthy = filteredDashboards.filter(
    (dashboard) => !needsAttentionFor(dashboard),
  );
  const reportMeta = (dashboard: Dashboard) => {
    const missing = contentsOf(dashboard).missingCharts;
    if (missing > 0)
      return (
        // Body-colour text keeps AA contrast on the gallery paper; the
        // warning hue stays on the icon as the signal.
        <span className="inline-flex max-w-full items-center gap-1 text-neutral-fg">
          <AlertCircleIcon
            aria-hidden
            className="size-3 shrink-0 text-palette-warning"
          />
          <span className="truncate">{missingChartsLabel(missing)}</span>
        </span>
      );
    const draft = pendingDrafts.get(dashboard.id);
    if (draft)
      return (
        <span className="rounded-full bg-neutral-bg-muted px-1.5 py-px text-neutral-fg dark:bg-neutral-fg/[0.08]">
          {pendingDraftLabel(draft)}
        </span>
      );
    return reportContentLabel(dashboard);
  };
  const listGroups: CollectionGroup<Dashboard>[] = [
    ...(needsAttention.length
      ? [{ key: "attention", label: "Needs attention", items: needsAttention }]
      : []),
    ...(sort === "name"
      ? [{ key: "reports", label: "Other dashboards", items: healthy }].filter(
          (group) => needsAttention.length > 0 && group.items.length > 0,
        )
      : groupByRecency(healthy, now, touchedAt)),
  ];
  const renderTile = (dashboard: Dashboard, headingLevel: 2 | 3) => (
    <ArtifactTile
      key={dashboard.id}
      to={`/dashboards/${dashboard.id}`}
      headingLevel={headingLevel}
      media={
        <ReportMiniature
          items={dashboard.items}
          visualizationById={reportContentIndexes.visualizationById}
          controls={dashboard.controls}
        />
      }
      name={dashboard.name}
      meta={
        <>
          {reportMeta(dashboard)}
          <span aria-hidden="true"> · </span>
          {formatRelativeTimeWithVerb("updated", now, touchedAt(dashboard))}
        </>
      }
      actions={renderReportMenu(dashboard)}
    />
  );

  const renderReportMenu = (dashboard: Dashboard) => (
    <DropdownMenu>
      <RoutedCardActionMenuTrigger />
      <DropdownMenuContent align="end">
        <DropdownMenuItem
          onClick={(event) => {
            event.stopPropagation();
            navigate({ to: `/dashboards/${dashboard.id}` } as never);
          }}
        >
          <ExternalLinkIcon className="mr-2 h-4 w-4" />
          Open
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={(event) => {
            event.stopPropagation();
            openNaming({ kind: "rename", report: dashboard });
          }}
        >
          <EditIcon className="mr-2 h-4 w-4" />
          Rename
        </DropdownMenuItem>
        {pendingDrafts.has(dashboard.id) && (
          <DropdownMenuItem
            onClick={(event) => {
              event.stopPropagation();
              navigate({
                to: `/drafts/${pendingDrafts.get(dashboard.id)!.draftId}`,
              } as never);
            }}
          >
            <FileIcon className="mr-2 h-4 w-4" />
            Review draft
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          className="text-palette-danger"
          onClick={(event) => {
            event.stopPropagation();
            handleDelete(dashboard.id, dashboard.name);
          }}
        >
          <DeleteIcon className="mr-2 h-4 w-4" />
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  if (dashboardsLoading || visualizationsLoading) {
    return <LoadingState title="Loading dashboards..." className="h-full" />;
  }

  // Grid view: actionable reports first, only when there are some.
  const gridView =
    needsAttention.length > 0 ? (
      <>
        <ArtifactSection title="Needs attention" count={needsAttention.length}>
          <ArtifactGrid compact>
            {needsAttention.map((dashboard) => renderTile(dashboard, 3))}
          </ArtifactGrid>
        </ArtifactSection>
        {healthy.length > 0 && (
          <ArtifactSection title="Other dashboards" count={healthy.length}>
            <ArtifactGrid compact>
              {healthy.map((dashboard) => renderTile(dashboard, 3))}
            </ArtifactGrid>
          </ArtifactSection>
        )}
      </>
    ) : (
      <ArtifactGrid compact>
        {healthy.map((dashboard) => renderTile(dashboard, 2))}
      </ArtifactGrid>
    );

  return (
    <ArtifactCollection
      title="Dashboards"
      surface="gallery"
      count={hasLoadError ? undefined : dashboards.length}
      tools={
        dashboards.length > 1 && !hasLoadError ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  size="sm"
                  variant="ghost"
                  icon={ArrowUpDownIcon}
                  label={SORT_LABELS[sort]}
                  aria-label={`Sort dashboards: ${SORT_LABELS[sort]}`}
                  className="h-7 text-[13px] text-neutral-fg-subtle hover:text-neutral-fg"
                />
              }
            />
            <DropdownMenuContent align="end">
              <DropdownMenuRadioGroup
                value={sort}
                onValueChange={(value) => setSort(value as ReportSort)}
              >
                <DropdownMenuRadioItem value="recent">
                  Recently updated
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="name">Name</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : undefined
      }
      actions={
        <Button
          size="sm"
          icon={PlusIcon}
          label="New dashboard"
          onClick={() => openNaming({ kind: "create" })}
        />
      }
      searchLabel="Search dashboards"
      searchPlaceholder="Search dashboards..."
      itemCount={hasLoadError ? undefined : dashboards.length}
      searchQuery={searchQuery}
      onSearchQueryChange={setSearchQuery}
      view={view}
      onViewChange={(next) => setCollectionView("report", next)}
    >
      <ReportsCollectionContent
        hasLoadError={hasLoadError}
        isEmpty={filteredDashboards.length === 0}
        searchQuery={searchQuery}
        onClearSearch={() => setSearchQuery("")}
        emptyState={
          <ReportsStart
            dashboards={dashboards}
            visualizations={visualizations}
            isCreating={isCreating}
            onCreate={createReport}
            onSampleReady={openSample}
          />
        }
      >
        {attentionUnavailable && (
          <div
            role="status"
            className="mb-4 flex items-center gap-2 rounded-lg bg-neutral-bg-subtle px-3 py-2 text-xs text-neutral-fg-subtle"
          >
            <AlertCircleIcon
              aria-hidden
              className="size-3.5 shrink-0 text-palette-warning"
            />
            <span>
              Pending draft status is unavailable; some dashboards needing
              review may not be highlighted.
            </span>
          </div>
        )}
        {view === "list" ? (
          <ArtifactRowGroups
            groups={
              listGroups.length
                ? listGroups
                : [{ key: "reports", label: "Dashboards", items: healthy }]
            }
            renderRow={(dashboard, { headingLevel }) => (
              <ArtifactRow
                key={dashboard.id}
                to={`/dashboards/${dashboard.id}`}
                headingLevel={headingLevel}
                glyph={<DashboardIcon className="h-4 w-4" />}
                name={dashboard.name}
                meta={reportMeta(dashboard)}
                time={formatRelativeTime(now, touchedAt(dashboard))}
                actions={
                  <>
                    <ArtifactRowOpen to={`/dashboards/${dashboard.id}`} />
                    {renderReportMenu(dashboard)}
                  </>
                }
              />
            )}
          />
        ) : (
          gridView
        )}
      </ReportsCollectionContent>

      <Dialog
        open={naming !== null}
        onOpenChange={(open) => !open && setNaming(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {naming?.kind === "rename"
                ? "Rename dashboard"
                : "Create dashboard"}
            </DialogTitle>
          </DialogHeader>
          <div className="py-4">
            <Label htmlFor="name" className="mb-2 block">
              Dashboard name
            </Label>
            <Input
              id="name"
              value={newDashboardName}
              onChange={(e) => setNewDashboardName(e.target.value)}
              placeholder="e.g., Sales overview"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing)
                  void handleSaveName();
              }}
            />
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              label="Cancel"
              onClick={() => setNaming(null)}
            />
            <Button
              label={naming?.kind === "rename" ? "Rename" : "Create"}
              onClick={() => void handleSaveName()}
              disabled={!newDashboardName.trim() || isSavingName}
            />
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </ArtifactCollection>
  );
}
