import { RoutedCardActionMenuTrigger } from "@/components/RoutedCardActionMenuTrigger";
import {
  sectionTrail,
  useAppBreadcrumbs,
} from "@/components/shell/app-breadcrumbs";
import {
  ArtifactCollection,
  ArtifactEmptyState,
} from "@/components/artifacts/ArtifactCollection";
import { useMutation } from "convex/react";
import { queryStatus } from "@/data/query-status";
import { useArtifactList } from "@/data/artifact-lists";
import { useNow } from "@/hooks/useNow";
import {
  removeDataFrame,
  type DataFrameEntry,
} from "@/lib/data-access/data-frames";
import {
  formatAbsoluteDate,
  formatAbsoluteDateTime,
  formatRelativeTimeWithVerb,
} from "@/lib/format-relative-time";
import { useConfirmDialogStore } from "@/lib/stores/confirm-dialog-store";
import { api } from "@dashframe/convex-backend/api";
import type { Insight } from "@dashframe/types";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@wystack/ui-react";
import { DeleteIcon, TableIcon } from "@wystack/ui-react/icons";
import { useMemo, useState } from "react";
import { toast } from "sonner";

const SORT_OPTIONS = [
  { value: "name-asc", label: "Name (A–Z)" },
  { value: "name-desc", label: "Name (Z–A)" },
  { value: "createdAt-asc", label: "Created (oldest)" },
  { value: "createdAt-desc", label: "Created (newest)" },
] as const;

type SortValue = (typeof SORT_OPTIONS)[number]["value"];

function resolveSourceName(
  sourceId: string | undefined,
  isLoadingDataSources: boolean,
  dataSourceNameById: Map<string, string>,
): string | null {
  if (!sourceId) return null;
  if (isLoadingDataSources) return "…";
  return dataSourceNameById.get(sourceId) ?? "Unknown source";
}

function resolveDefinitionName(
  definitionId: string | undefined,
  isLoadingDataTables: boolean,
  dataTableNameById: Map<string, string>,
): string | null {
  if (!definitionId) return null;
  if (isLoadingDataTables) return "…";
  return dataTableNameById.get(definitionId) ?? "Unknown table";
}

/** "800 rows × 7 cols"; unknown counts stay "?". */
function formatDimensions(entry: DataFrameEntry): string {
  const rows = entry.rowCount;
  const cols = entry.columnCount;
  return `${countText(rows, "row")} × ${countText(cols, "col")}`;
}

function countText(count: number | undefined, noun: string): string {
  const word = count === 1 ? noun : noun + "s";
  return `${count === undefined ? "?" : count.toLocaleString("en-US")} ${word}`;
}

/** The name the host gives an insight's saved result: `Insight <id>`. */
function isGeneratedInsightFrameName(entry: DataFrameEntry): boolean {
  return !!entry.insightId && entry.name === `Insight ${entry.insightId}`;
}

/** What produced a frame, in the reader's terms. */
interface FrameProvenance {
  name: string;
  source: string;
  /** What the insight computes; null when it cannot be told truthfully. */
  definition: string | null;
}

/**
 * A workbench preview the host materialized for one session ("Live fetch").
 * Older hosts wrote these without a lifecycle, so the generated name of a
 * frame bound to nothing also counts.
 */
export function isLiveFetchFrame(entry: DataFrameEntry): boolean {
  const lifecycle = (
    entry.analysis as { lifecycle?: { kind?: unknown } } | null | undefined
  )?.lifecycle;
  if (lifecycle?.kind === "serverSession") return true;
  return (
    entry.name === "Live fetch" &&
    !entry.insightId &&
    !entry.definitionId &&
    !entry.sourceId
  );
}

/**
 * Metrics, then how many filters, e.g. "Revenue, Orders · 2 filters". Legacy
 * insights can lack metrics or filters (stored as null), so neither is assumed.
 */
function summarizeInsightDefinition(insight: Insight): string {
  const parts: string[] = [];
  const metrics = Array.isArray(insight.metrics)
    ? insight.metrics.map((metric) => metric?.name).filter(Boolean)
    : [];
  parts.push(metrics.length > 0 ? metrics.join(", ") : "No metrics");
  const filters = Array.isArray(insight.filters) ? insight.filters.length : 0;
  if (filters > 0)
    parts.push(`${filters} ${filters === 1 ? "filter" : "filters"}`);
  return parts.join(" · ");
}

function insightFrameProvenance(
  entry: DataFrameEntry & { insightId: string },
  insight: Insight | undefined,
  loading: boolean,
  insightsUnavailable: boolean,
  tablesUnavailable: boolean,
  tableName: (id: string) => string | undefined,
  insightName: (id: string) => string | undefined,
): FrameProvenance {
  const frameName = (fallback: string) =>
    isGeneratedInsightFrameName(entry) ? fallback : entry.name;
  if (loading)
    return {
      name: frameName("Insight result"),
      source: "…",
      definition: "…",
    };
  if (insightsUnavailable)
    return {
      name: frameName("Insight result"),
      source: "From Insight",
      definition: null,
    };
  if (!insight)
    return {
      name: frameName("Result of a deleted insight"),
      source: "Deleted insight",
      definition: null,
    };
  // Only the insight's current result — refreshed at or after the insight's
  // last edit — was computed from what the insight reads and computes now.
  if (entry.currentInsightResult !== true)
    return {
      name: frameName(`${insight.name} (previous result)`),
      source: `Previous result of insight “${insight.name}”`,
      definition: null,
    };
  const refreshedAt = entry.lastRefreshedAt ?? entry.createdAt;
  if (typeof insight.updatedAt === "number" && insight.updatedAt > refreshedAt)
    return {
      name: frameName(insight.name),
      source: `Result of insight “${insight.name}” (edited since refresh)`,
      definition: null,
    };
  return {
    name: frameName(insight.name),
    source: describeInsightSource(
      insight,
      tablesUnavailable,
      tableName,
      insightName,
    ),
    definition: summarizeInsightDefinition(insight),
  };
}

/** "Insight “X” on table “Orders”"; legacy insights may have no source. */
function describeInsightSource(
  insight: Insight,
  tablesUnavailable: boolean,
  tableName: (id: string) => string | undefined,
  insightName: (id: string) => string | undefined,
): string {
  const source = insight.source as Insight["source"] | null | undefined;
  if (!source?.sourceId) return `Insight “${insight.name}”`;
  const missingTable = tablesUnavailable
    ? "unavailable table"
    : "deleted table";
  const upstream =
    source.sourceType === "dataTable"
      ? `table “${tableName(source.sourceId) ?? missingTable}”`
      : `insight “${insightName(source.sourceId) ?? "deleted insight"}”`;
  return `Insight “${insight.name}” on ${upstream}`;
}

export default function DataFramesPage() {
  useAppBreadcrumbs(sectionTrail("dataFrames"));
  const { data: dataFrames, isLoading } = queryStatus(
    useArtifactList({ query: api.app.listDataFrames, args: {} }),
  );
  const { data: dataSources, isLoading: isLoadingDataSources } = queryStatus(
    useArtifactList({ query: api.app.listDataSources, args: {} }),
  );
  const {
    data: dataTables,
    isLoading: isLoadingDataTables,
    isError: isDataTablesError,
  } = queryStatus(useArtifactList({ query: api.app.listDataTables, args: {} }));
  const {
    data: insights,
    isLoading: isLoadingInsights,
    isError: isInsightsError,
  } = queryStatus(useArtifactList({ query: api.app.listInsights, args: {} }));
  const updateDataFrameEntry = useMutation(api.app.updateDataFrameEntry);
  const { confirm } = useConfirmDialogStore();

  const [editingFrame, setEditingFrame] = useState<DataFrameEntry | null>(null);
  const [editedName, setEditedName] = useState("");
  const [initialEditedName, setInitialEditedName] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [sortValue, setSortValue] = useState<SortValue>("name-asc");
  const [showLiveFetches, setShowLiveFetches] = useState(false);

  const now = useNow();

  /* oxlint-disable react-hooks-js/preserve-manual-memoization -- Convex query snapshots are replaced rather than mutated in place. */
  const dataSourceNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const source of dataSources ?? []) map.set(source.id, source.name);
    return map;
  }, [dataSources]);

  const dataTableNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const table of dataTables ?? []) map.set(table.id, table.name);
    return map;
  }, [dataTables]);

  const insightById = useMemo(() => {
    const map = new Map<string, Insight>();
    for (const insight of insights ?? []) map.set(insight.id, insight);
    return map;
  }, [insights]);
  /* oxlint-enable react-hooks-js/preserve-manual-memoization */

  // A frame saved from an insight is named and described by that insight;
  // other frames by their source and table.
  const provenanceOf = (entry: DataFrameEntry): FrameProvenance | null => {
    const { insightId } = entry;
    if (!insightId) return null;
    return insightFrameProvenance(
      { ...entry, insightId },
      insightById.get(insightId),
      isLoadingInsights || isLoadingDataTables,
      isInsightsError,
      isDataTablesError,
      (id) => dataTableNameById.get(id),
      (id) => insightById.get(id)?.name,
    );
  };
  const displayName = (entry: DataFrameEntry) =>
    provenanceOf(entry)?.name ?? entry.name;

  const liveFetchCount = (dataFrames ?? []).filter(isLiveFetchFrame).length;
  const listedFrames = showLiveFetches
    ? (dataFrames ?? [])
    : (dataFrames ?? []).filter((entry) => !isLiveFetchFrame(entry));
  let emptyDescription =
    "Create visualizations from your data sources to generate data frames.";
  if (searchQuery.trim())
    emptyDescription = `No data frames match "${searchQuery}"`;
  else if (liveFetchCount > 0)
    emptyDescription = `Only temporary live fetches so far (${liveFetchCount}). Save an insight or import a table to keep a data frame.`;

  const filteredDataFrames = (() => {
    const query = searchQuery.trim().toLowerCase();
    const [sortKey, sortDirection] = sortValue.split("-") as [
      "name" | "createdAt",
      "asc" | "desc",
    ];

    return listedFrames
      .map((entry) => ({ entry, name: displayName(entry) }))
      .filter(({ name }) => name.toLowerCase().includes(query))
      .sort((left, right) => {
        const comparison =
          sortKey === "name"
            ? left.name.localeCompare(right.name)
            : left.entry.createdAt - right.entry.createdAt;
        return sortDirection === "asc" ? comparison : -comparison;
      })
      .map(({ entry }) => entry);
  })();

  const handleEdit = (entry: DataFrameEntry) => {
    const current = displayName(entry);
    setEditingFrame(entry);
    setEditedName(current);
    setInitialEditedName(current);
  };

  const handleSaveEdit = async () => {
    if (editingFrame && editedName !== initialEditedName) {
      await updateDataFrameEntry({
        id: editingFrame.id,
        updates: { name: editedName },
      });
    }
    setEditingFrame(null);
  };

  const handleDelete = (entry: DataFrameEntry) => {
    confirm({
      title: "Delete data frame",
      description: `Are you sure you want to delete "${displayName(entry)}"? Data tables that reference it may remain and stop working; dependent insights and visualizations may also stop working. This action cannot be undone.`,
      confirmLabel: "Delete",
      variant: "destructive",
      onConfirm: async () => {
        try {
          await removeDataFrame(entry.id);
        } catch {
          toast.error("Couldn't delete the data frame");
        }
      },
    });
  };

  const renderDataFrameRow = (entry: DataFrameEntry) => {
    const provenance = provenanceOf(entry);
    const liveFetch = isLiveFetchFrame(entry);
    const name = provenance?.name ?? entry.name;
    const sourceName = resolveSourceName(
      entry.sourceId,
      isLoadingDataSources,
      dataSourceNameById,
    );
    const tableName = resolveDefinitionName(
      entry.definitionId,
      isLoadingDataTables,
      dataTableNameById,
    );
    const source =
      provenance?.source ??
      (liveFetch ? "Workbench preview" : (sourceName ?? "Direct load"));
    const definition = provenance ? provenance.definition : null;
    const refreshedAt = entry.lastRefreshedAt;

    return (
      <li
        key={entry.id}
        className="group relative flex min-w-0 items-start gap-2.5 rounded-md px-2 py-2 transition-colors duration-150 hover:bg-neutral-bg-muted focus-within:bg-neutral-bg-muted motion-reduce:transition-none dark:hover:bg-neutral-fg/[0.05] dark:focus-within:bg-neutral-fg/[0.05]"
      >
        <TableIcon
          aria-hidden
          className="mt-0.5 h-4 w-4 shrink-0 text-neutral-fg-subtle"
        />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-baseline gap-2 text-[13px] leading-5">
            <h2 className="min-w-0 truncate font-medium text-neutral-fg">
              {name}
            </h2>
            {liveFetch && (
              <span className="shrink-0 rounded-sm bg-neutral-bg-muted px-1.5 text-[11px] font-medium text-neutral-fg-subtle dark:bg-neutral-fg/[0.06]">
                Temporary
              </span>
            )}
            <span className="shrink-0 text-xs tabular-nums text-neutral-fg-subtle">
              {formatDimensions(entry)}
            </span>
          </div>
          <p
            data-slot="frame-provenance"
            className="mt-0.5 text-xs leading-4 break-words text-neutral-fg-subtle"
          >
            <span className="text-neutral-fg-subtle">Source </span>
            <span className="text-neutral-fg/80">{source}</span>
            {!provenance && tableName && (
              <>
                <span aria-hidden="true"> · </span>
                <span className="text-neutral-fg-subtle">Table </span>
                <span className="text-neutral-fg/80">{tableName}</span>
              </>
            )}
            {definition && (
              <>
                <span aria-hidden="true"> · </span>
                <span className="text-neutral-fg-subtle">Definition </span>
                <span className="text-neutral-fg/80">{definition}</span>
              </>
            )}
          </p>
        </div>
        <span
          className="mt-0.5 shrink-0 pr-8 text-xs leading-4 tabular-nums text-neutral-fg-subtle"
          title={`Created ${formatAbsoluteDate(entry.createdAt)}${
            refreshedAt
              ? ` · refreshed ${formatAbsoluteDateTime(refreshedAt)}`
              : ""
          }`}
        >
          {refreshedAt
            ? formatRelativeTimeWithVerb("Refreshed", now, refreshedAt)
            : `Created ${formatAbsoluteDate(entry.createdAt)}`}
        </span>
        <div className="absolute top-1.5 right-1.5">
          <DropdownMenu>
            <RoutedCardActionMenuTrigger />
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => handleEdit(entry)}>
                Rename
              </DropdownMenuItem>
              <DropdownMenuItem
                className="text-palette-danger"
                onClick={() => handleDelete(entry)}
              >
                <DeleteIcon className="mr-2 h-4 w-4" />
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </li>
    );
  };

  // Show loading state
  if (isLoading) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <p className="text-neutral-fg-subtle">Loading data frames...</p>
      </div>
    );
  }

  return (
    <ArtifactCollection
      title="Data frames"
      count={listedFrames.length}
      searchLabel="Search data frames"
      searchPlaceholder="Search data frames..."
      itemCount={(dataFrames ?? []).length}
      searchQuery={searchQuery}
      onSearchQueryChange={setSearchQuery}
      tools={
        <>
          {liveFetchCount > 0 && (
            <button
              type="button"
              aria-pressed={showLiveFetches}
              onClick={() => setShowLiveFetches((value) => !value)}
              className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-palette-primary motion-reduce:transition-none ${
                showLiveFetches
                  ? "bg-neutral-bg-emphasis text-neutral-fg"
                  : "text-neutral-fg-subtle hover:bg-neutral-bg-muted hover:text-neutral-fg"
              }`}
            >
              Show live fetches
              <span className="text-xs tabular-nums text-neutral-fg-subtle">
                {liveFetchCount}
              </span>
            </button>
          )}
          <div className="flex items-center gap-2 text-[13px] text-neutral-fg-subtle">
            <span>Sort</span>
            <Select
              value={sortValue}
              onValueChange={(value) => {
                if (value) setSortValue(value as SortValue);
              }}
            >
              <SelectTrigger
                aria-label="Sort data frames"
                size="sm"
                className="h-7 w-auto min-w-36 text-[13px]"
              >
                <SelectValue>
                  {(value) =>
                    SORT_OPTIONS.find((option) => option.value === value)
                      ?.label ?? value
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {SORT_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </>
      }
    >
      {filteredDataFrames.length > 0 ? (
        <ul className="-mx-2 flex flex-col">
          {filteredDataFrames.map(renderDataFrameRow)}
        </ul>
      ) : (
        <ArtifactEmptyState
          title={
            searchQuery.trim() ? "No data frames found" : "No data frames yet"
          }
          description={emptyDescription}
          action={
            searchQuery.trim() ? (
              <Button
                variant="outline"
                label="Clear search"
                onClick={() => setSearchQuery("")}
              />
            ) : undefined
          }
        />
      )}

      <Dialog open={!!editingFrame} onOpenChange={() => setEditingFrame(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename data frame</DialogTitle>
            <DialogDescription>
              Update the name of this data frame.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="grid gap-2">
              <Label htmlFor="name">Name</Label>
              <Input
                id="name"
                value={editedName}
                onChange={(e) => setEditedName(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              label="Cancel"
              onClick={() => setEditingFrame(null)}
            />
            <Button label="Save changes" onClick={handleSaveEdit} />
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </ArtifactCollection>
  );
}
