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
  formatAbsoluteDateTime,
  formatRecentTime,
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
  LoadingState,
  Badge,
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

/** The name the host gives an insight's saved result: `Insight <id>`. */
function isGeneratedInsightFrameName(entry: DataFrameEntry): boolean {
  return !!entry.insightId && entry.name === `Insight ${entry.insightId}`;
}

/** What produced a frame, in the reader's terms. */
interface FrameProvenance {
  name: string;
  /** One short line: where the frame's rows came from. */
  source: string;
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

const CONNECTOR_LABELS: Record<string, string> = {
  local: "Local",
  rest: "REST",
  postgres: "Postgres",
  notion: "Notion",
  convex: "Convex",
};

/** The connector a live fetch read from, e.g. "Notion"; "Live fetch" when unknown. */
function liveFetchSource(entry: DataFrameEntry): string {
  const kind = (
    entry.analysis as
      | { provenance?: { connectorKind?: unknown } }
      | null
      | undefined
  )?.provenance?.connectorKind;
  if (typeof kind !== "string" || !kind) return "Live fetch";
  return CONNECTOR_LABELS[kind] ?? kind.charAt(0).toUpperCase() + kind.slice(1);
}

/** "Warehouse / Orders" for a table-backed frame. */
function tableFrameSource(
  sourceName: string | null,
  tableName: string | null,
): string {
  if (sourceName && tableName) return `${sourceName} / ${tableName}`;
  return sourceName ?? tableName ?? "Direct load";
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
  if (loading) return { name: frameName("Insight result"), source: "…" };
  if (insightsUnavailable)
    return { name: frameName("Insight result"), source: "Insight" };
  if (!insight)
    return {
      name: frameName("Result of a deleted insight"),
      source: "Deleted insight",
    };
  // Only the insight's current result — refreshed at or after the insight's
  // last edit — was computed from what the insight reads and computes now.
  if (entry.currentInsightResult !== true)
    return {
      name: frameName(`${insight.name} (previous result)`),
      source: `Previous result · ${insight.name}`,
    };
  const refreshedAt = entry.lastRefreshedAt ?? entry.createdAt;
  if (typeof insight.updatedAt === "number" && insight.updatedAt > refreshedAt)
    return {
      name: frameName(insight.name),
      source: `Insight · ${insight.name} (edited)`,
    };
  return {
    name: frameName(insight.name),
    source: describeInsightSource(
      insight,
      tablesUnavailable,
      tableName,
      insightName,
    ),
  };
}

/** "Insight · Orders": what the insight reads; legacy insights may have no source. */
function describeInsightSource(
  insight: Insight,
  tablesUnavailable: boolean,
  tableName: (id: string) => string | undefined,
  insightName: (id: string) => string | undefined,
): string {
  const source = insight.source as Insight["source"] | null | undefined;
  if (!source?.sourceId) return "Insight";
  if (source.sourceType !== "dataTable")
    return `Insight · ${insightName(source.sourceId) ?? "Deleted insight"}`;
  const table = tableName(source.sourceId);
  if (table) return `Insight · ${table}`;
  return tablesUnavailable ? "Insight" : "Insight · Deleted table";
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
    const source =
      provenance?.source ??
      (liveFetch
        ? liveFetchSource(entry)
        : tableFrameSource(
            resolveSourceName(
              entry.sourceId,
              isLoadingDataSources,
              dataSourceNameById,
            ),
            resolveDefinitionName(
              entry.definitionId,
              isLoadingDataTables,
              dataTableNameById,
            ),
          ));
    const refreshedAt = entry.lastRefreshedAt;
    const updatedTitle = `Created ${formatAbsoluteDateTime(entry.createdAt)}${
      refreshedAt ? ` · refreshed ${formatAbsoluteDateTime(refreshedAt)}` : ""
    }`;

    return (
      <tr
        key={entry.id}
        className="group border-b border-neutral-border-subtle transition-colors duration-150 last:border-b-0 hover:bg-neutral-bg-muted focus-within:bg-neutral-bg-muted motion-reduce:transition-none dark:hover:bg-neutral-fg/[0.05] dark:focus-within:bg-neutral-fg/[0.05]"
      >
        <td className="py-2 pr-4 pl-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <TableIcon
              aria-hidden
              className="h-4 w-4 shrink-0 text-neutral-fg-subtle"
            />
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <span
                  data-slot="frame-name"
                  className="min-w-0 truncate font-medium text-neutral-fg"
                  title={name}
                >
                  {name}
                </span>
                {liveFetch && (
                  <Badge variant="soft" color="secondary" className="shrink-0">
                    Temporary
                  </Badge>
                )}
              </div>
              {/* Narrow windows fold the Source column under the name. */}
              <div
                data-slot="frame-source-folded"
                className="truncate text-xs text-neutral-fg-subtle sm:hidden"
                title={source}
              >
                {source}
              </div>
            </div>
          </div>
        </td>
        <td
          data-slot="frame-source"
          className="hidden truncate py-2 pr-4 text-neutral-fg-subtle sm:table-cell"
          title={source}
        >
          {source}
        </td>
        <td
          className="py-2 pr-1 text-right whitespace-nowrap tabular-nums text-neutral-fg-subtle"
          title={updatedTitle}
        >
          {formatRecentTime(now, refreshedAt ?? entry.createdAt)}
        </td>
        <td className="py-1 pr-1 text-right">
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
        </td>
      </tr>
    );
  };

  // Show loading state
  if (isLoading) {
    return <LoadingState title="Loading data frames..." className="flex-1" />;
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
            <Button
              variant="ghost"
              size="sm"
              label="Show live fetches"
              active={showLiveFetches}
              onClick={() => setShowLiveFetches((value) => !value)}
              className="h-7 gap-1.5 px-2"
            >
              Show live fetches
              <span className="text-xs tabular-nums text-neutral-fg-subtle">
                {liveFetchCount}
              </span>
            </Button>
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
        <table className="-mx-2 w-[calc(100%+1rem)] table-fixed border-collapse text-[13px] leading-5">
          <colgroup>
            <col />
            <col className="hidden w-[38%] sm:table-column" />
            <col className="w-24" />
            <col className="w-10" />
          </colgroup>
          <thead>
            <tr className="border-b border-neutral-border text-left text-xs text-neutral-fg-subtle">
              <th scope="col" className="py-1.5 pr-4 pl-2 font-medium">
                Name
              </th>
              <th
                scope="col"
                className="hidden py-1.5 pr-4 font-medium sm:table-cell"
              >
                Source
              </th>
              <th scope="col" className="py-1.5 pr-1 text-right font-medium">
                Updated
              </th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>{filteredDataFrames.map(renderDataFrameRow)}</tbody>
        </table>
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
