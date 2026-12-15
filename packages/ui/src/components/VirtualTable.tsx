"use client";

import type { ColumnType } from "@dashframe/types";
import { useVirtualizer } from "@tanstack/react-virtual";
import { cn, Spinner } from "@wystack/ui-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  cellTitle,
  defaultFormatValue,
} from "../lib/format-virtual-table-value";
import { OverlayScrollArea } from "./OverlayScrollArea";

// ============================================================================
// Types
// ============================================================================

/**
 * Numbers read and compare best right-aligned, so a numeric column defaults to
 * the right unless its config says otherwise.
 */
function columnAlign(
  config: VirtualTableColumnConfig | undefined,
  column: VirtualTableColumn,
): "left" | "center" | "right" {
  return config?.align ?? (column.type === "number" ? "right" : "left");
}

/** Highlight variant for columns; `selected` marks the column being inspected. */
type HighlightVariant = "primary" | "base" | "join" | "both" | "selected";

/**
 * Per-column configuration for customizing individual columns
 */
export interface VirtualTableColumnConfig {
  /** Column name/id to configure */
  id: string;
  /** Custom header label (default: column name) */
  label?: string;
  /** Custom cell formatter function */
  format?: (value: unknown) => string;
  /** Visual highlight - true for primary color, or specify variant */
  highlight?: boolean | HighlightVariant;
  /** Hide this column */
  hidden?: boolean;
  /** Custom width (default: minmax(120px, 1fr)) */
  width?: number | string;
  /** Text alignment */
  align?: "left" | "center" | "right";
}

/** Column definition passed to VirtualTable */
export interface VirtualTableColumn {
  name: string;
  type?: ColumnType;
}

/** Parameters for async data fetching */
export interface FetchDataParams {
  offset: number;
  limit: number;
  sortColumn?: string;
  sortDirection?: "asc" | "desc";
}

/** Result from async data fetching */
export interface FetchDataResult {
  rows: Record<string, unknown>[];
  totalCount: number;
}

export interface VirtualTableProps {
  // === Mode 1: Static data (for previews, small datasets) ===
  /** Static row data to display */
  rows?: Record<string, unknown>[];
  /** Column definitions for static data */
  columns?: VirtualTableColumn[];

  // === Mode 2: Async data fetching (for large datasets) ===
  /** Callback to fetch data with pagination and sorting */
  onFetchData?: (params: FetchDataParams) => Promise<FetchDataResult>;

  // === Column configuration (both modes) ===
  /** Per-column configuration overrides */
  columnConfigs?: VirtualTableColumnConfig[];

  // === UI options ===
  /** Container height (default: 400px) */
  height?: number | string;
  /** Limit the viewport to the header and actual rows for short tables. */
  fitRows?: boolean;
  /** Number of rows to fetch per page (default: 100) */
  pageSize?: number;
  /** Smaller padding/font for dense views */
  compact?: boolean;
  /**
   * Keep the first visible column in view while the grid scrolls sideways, so
   * a wide table's rows stay identifiable.
   */
  stickyFirstColumn?: boolean;
  /** Additional className for the container */
  className?: string;

  // === Event handlers ===
  /** Called when a cell is clicked */
  onCellClick?: (columnName: string, value: unknown, rowIndex: number) => void;
  /** Called when a column header is clicked */
  onHeaderClick?: (columnName: string) => void;
}

// ============================================================================
// Component
// ============================================================================

/**
 * VirtualTable - A virtualized table component with dual-mode support
 *
 * Supports two modes:
 * 1. **Static mode**: Pass `rows` + `columns` directly (client-side sorting)
 * 2. **Async mode**: Pass `onFetchData` callback (server-side pagination)
 *
 * Features:
 * - Virtualized rendering for large datasets (500k+ rows)
 * - Sortable columns with visual indicators
 * - Per-column configuration (format, highlight, hide, width, align)
 * - Sliding window memory management for async mode
 * - Debounced fetching to handle scrollbar dragging
 *
 * @example
 * ```tsx
 * // Static mode - for small datasets
 * <VirtualTable
 *   rows={previewData}
 *   columns={[{ name: "id" }, { name: "name" }]}
 * />
 *
 * // Async mode - for DuckDB queries
 * <VirtualTable
 *   onFetchData={async ({ offset, limit }) => {
 *     const result = await queryDuckDB(offset, limit);
 *     return { rows: result.rows, totalCount: result.count };
 *   }}
 * />
 * ```
 */
export function VirtualTable({
  rows: staticRows,
  columns: staticColumns,
  onFetchData,
  columnConfigs,
  height = 400,
  fitRows = false,
  pageSize = 100,
  compact = false,
  stickyFirstColumn = false,
  className,
  onCellClick,
  onHeaderClick,
}: VirtualTableProps) {
  // Sorting state
  const [sortColumn, setSortColumn] = useState<string | null>(null);
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("asc");

  // Async mode state
  const [data, setData] = useState<Record<string, unknown>[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [isLoading, setIsLoading] = useState(Boolean(onFetchData));
  const [inferredColumns, setInferredColumns] = useState<VirtualTableColumn[]>(
    [],
  );
  const tableContainerRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  // The overlay scroll area starts its top fade and scrollbar under the
  // sticky header, so track the header's height.
  const [headerHeight, setHeaderHeight] = useState(0);
  // Rows are absolutely positioned, so the body has no content width of its
  // own. When the header grows past the viewport (min-w-max), the body must
  // match it, or the shared column template resolves against two different
  // widths and the cells drift away from their headers.
  const [headerWidth, setHeaderWidth] = useState(0);
  const measureHeader = useCallback(() => {
    setHeaderHeight(headerRef.current?.offsetHeight ?? 0);
    setHeaderWidth(headerRef.current?.offsetWidth ?? 0);
  }, []);
  useEffect(() => {
    const header = headerRef.current;
    if (!header || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measureHeader);
    observer.observe(header);
    return () => observer.disconnect();
  }, [measureHeader]);

  // Track loaded page ranges for infinite scroll
  const loadedPagesRef = useRef<Set<number>>(new Set());
  const isFetchingRef = useRef(false);
  const fetchQueueRef = useRef<number[]>([]);

  // Sliding window: max pages to keep in memory (~1000 rows with pageSize=100)
  const MAX_CACHED_PAGES = 10;
  const centerPageRef = useRef<number>(0);

  // Determine mode
  const isAsyncMode = !!onFetchData;

  // Build column config map for quick lookup
  const configMap = useMemo(() => {
    const map = new Map<string, VirtualTableColumnConfig>();
    columnConfigs?.forEach((config) => map.set(config.id, config));
    return map;
  }, [columnConfigs]);

  // Compute effective columns
  const effectiveColumns = useMemo<VirtualTableColumn[]>(() => {
    if (isAsyncMode) {
      return inferredColumns;
    }
    if (staticColumns?.length) {
      return staticColumns;
    }
    // Infer from first row
    const firstRow = staticRows?.[0];
    if (firstRow) {
      return Object.keys(firstRow)
        .filter((key) => !key.startsWith("_"))
        .map((name) => ({ name }));
    }
    return [];
  }, [isAsyncMode, inferredColumns, staticColumns, staticRows]);

  // Filter out hidden columns
  const visibleColumns = useMemo(() => {
    return effectiveColumns
      .filter((col) => !col.name.startsWith("_"))
      .filter((col) => !configMap.get(col.name)?.hidden);
  }, [effectiveColumns, configMap]);

  // Sort static rows client-side
  const sortedStaticRows = useMemo(() => {
    if (isAsyncMode || !staticRows) return staticRows ?? [];
    if (!sortColumn) return staticRows;

    return [...staticRows].sort((a, b) => {
      const aVal = a[sortColumn];
      const bVal = b[sortColumn];

      if (aVal === bVal) return 0;
      if (aVal === null || aVal === undefined) return 1;
      if (bVal === null || bVal === undefined) return -1;

      const comparison = aVal < bVal ? -1 : 1;
      return sortDirection === "asc" ? comparison : -comparison;
    });
  }, [isAsyncMode, staticRows, sortColumn, sortDirection]);

  // Evict pages outside the sliding window
  const evictDistantPages = useCallback(
    (currentCenter: number) => {
      const halfWindow = Math.floor(MAX_CACHED_PAGES / 2);
      const windowStart = Math.max(0, currentCenter - halfWindow);
      const windowEnd = currentCenter + halfWindow;

      const pagesToEvict: number[] = [];
      loadedPagesRef.current.forEach((page) => {
        if (page < windowStart || page > windowEnd) {
          pagesToEvict.push(page);
        }
      });

      if (pagesToEvict.length === 0) return;

      pagesToEvict.forEach((page) => loadedPagesRef.current.delete(page));

      setData((prev) => {
        const newData = [...prev];
        for (const page of pagesToEvict) {
          const startIdx = page * pageSize;
          const endIdx = Math.min(startIdx + pageSize, newData.length);
          for (let i = startIdx; i < endIdx; i++) {
            newData[i] = {} as Record<string, unknown>;
          }
        }
        return newData;
      });
    },
    [pageSize, MAX_CACHED_PAGES],
  );

  // Process fetch queue
  const processQueue = useCallback(async () => {
    if (
      isFetchingRef.current ||
      fetchQueueRef.current.length === 0 ||
      !onFetchData
    )
      return;

    const pageIndex = fetchQueueRef.current.shift()!;

    if (loadedPagesRef.current.has(pageIndex)) {
      setTimeout(processQueue, 0);
      return;
    }

    isFetchingRef.current = true;
    const isInitialLoad = loadedPagesRef.current.size === 0;
    if (isInitialLoad) setIsLoading(true);

    try {
      const offset = pageIndex * pageSize;
      const result = await onFetchData({
        offset,
        limit: pageSize,
        sortColumn: sortColumn ?? undefined,
        sortDirection: sortColumn ? sortDirection : undefined,
      });

      setTotalCount(result.totalCount);

      const firstResultRow = result.rows[0];
      if (firstResultRow) {
        const cols = Object.keys(firstResultRow)
          .filter((key) => !key.startsWith("_"))
          .map((name) => ({ name }));
        // Functional update: the closure's `inferredColumns` can be stale when
        // a data-source reset cleared columns after this fetch started — a
        // closure-based emptiness check would skip the set and leave the table
        // with zero columns forever.
        setInferredColumns((prev) => (prev.length === 0 ? cols : prev));
      }

      setData((prev) => {
        const newData = [...prev];
        while (newData.length < offset + result.rows.length) {
          newData.push({} as Record<string, unknown>);
        }
        for (let i = 0; i < result.rows.length; i++) {
          const row = result.rows[i];
          if (row) newData[offset + i] = row;
        }
        return newData;
      });

      loadedPagesRef.current.add(pageIndex);

      if (loadedPagesRef.current.size > MAX_CACHED_PAGES) {
        evictDistantPages(centerPageRef.current);
      }
    } catch (error) {
      console.error("VirtualTable fetch error:", error);
    } finally {
      if (isInitialLoad) setIsLoading(false);
      isFetchingRef.current = false;
      setTimeout(processQueue, 10);
    }
  }, [
    onFetchData,
    pageSize,
    evictDistantPages,
    MAX_CACHED_PAGES,
    sortColumn,
    sortDirection,
  ]);

  // Queue a page for fetching
  const queuePage = useCallback(
    (pageIndex: number) => {
      if (loadedPagesRef.current.has(pageIndex)) return;
      if (fetchQueueRef.current.includes(pageIndex)) return;
      fetchQueueRef.current.push(pageIndex);
      processQueue();
    },
    [processQueue],
  );

  // Fetch with reset (for initial load or sort change)
  const fetchWithReset = useCallback(
    async (newSortColumn?: string, newSortDirection?: "asc" | "desc") => {
      if (!onFetchData) return;

      fetchQueueRef.current = [];
      loadedPagesRef.current.clear();
      isFetchingRef.current = true;
      setIsLoading(true);

      try {
        const result = await onFetchData({
          offset: 0,
          limit: pageSize,
          sortColumn: newSortColumn,
          sortDirection: newSortColumn ? newSortDirection : undefined,
        });

        setTotalCount(result.totalCount);

        const firstResetRow = result.rows[0];
        if (firstResetRow) {
          const cols = Object.keys(firstResetRow)
            .filter((key) => !key.startsWith("_"))
            .map((name) => ({ name }));
          // Functional update — see processQueue: a concurrent reset can clear
          // columns after this fetch started; the closure check would go stale.
          setInferredColumns((prev) => (prev.length === 0 ? cols : prev));
        }

        setData(result.rows);
        loadedPagesRef.current.add(0);
      } catch (error) {
        console.error("VirtualTable fetch error:", error);
      } finally {
        setIsLoading(false);
        isFetchingRef.current = false;
      }
    },
    [onFetchData, pageSize],
  );

  // Track if initial fetch has been done to prevent re-fetching on callback changes
  const initialFetchDoneRef = useRef(false);

  // Reset state when onFetchData changes (e.g., switching data sources)
  const onFetchDataRef = useRef(onFetchData);
  useEffect(() => {
    if (onFetchDataRef.current !== onFetchData) {
      // Data source changed - reset all state
      setInferredColumns([]);
      setData([]);
      setTotalCount(0);
      loadedPagesRef.current.clear();
      fetchQueueRef.current = [];
      onFetchDataRef.current = onFetchData;
      // Allow new initial fetch for the new data source
      initialFetchDoneRef.current = false;
    }
  }, [onFetchData]);

  // Initial fetch for async mode - only runs once per data source
  useEffect(() => {
    if (isAsyncMode && !initialFetchDoneRef.current) {
      initialFetchDoneRef.current = true;
      fetchWithReset();
    }
  }, [isAsyncMode, fetchWithReset]);

  // Handle column header click for sorting
  const handleSort = useCallback(
    (columnName: string) => {
      if (onHeaderClick) {
        onHeaderClick(columnName);
        return;
      }

      const newDirection =
        sortColumn === columnName && sortDirection === "asc" ? "desc" : "asc";
      setSortColumn(columnName);
      setSortDirection(newDirection);

      if (isAsyncMode) {
        fetchWithReset(columnName, newDirection);
      }
    },
    [sortColumn, sortDirection, isAsyncMode, fetchWithReset, onHeaderClick],
  );

  // Row count for virtualization
  const virtualRowCount = isAsyncMode ? totalCount : sortedStaticRows.length;

  // Virtualization
  const rowVirtualizer = useVirtualizer({
    count: virtualRowCount,
    getScrollElement: () => tableContainerRef.current,
    estimateSize: () => (compact ? 26 : 30),
    overscan: 10,
  });
  const totalSize = rowVirtualizer.getTotalSize();
  // The header only exists once columns do, which arrive with the first rows,
  // so re-measure its height (the scroll area's topInset) as content loads.
  useEffect(() => {
    measureHeader();
  }, [totalSize, measureHeader]);
  // Read once per render; TanStack memoizes the array, so it is a stable
  // effect dependency that changes only when the visible window changes.
  const virtualItems = rowVirtualizer.getVirtualItems();

  // Debounce timer for scroll-based fetching
  const scrollDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Fetch pages as user scrolls
  useEffect(() => {
    if (!isAsyncMode || totalCount === 0) return;
    if (virtualItems.length === 0) return;

    const firstVisibleIndex = virtualItems[0]!.index;
    const lastVisibleIndex = virtualItems[virtualItems.length - 1]!.index;

    const firstPage = Math.floor(firstVisibleIndex / pageSize);
    const lastPage = Math.floor(lastVisibleIndex / pageSize);
    const centerPage = Math.floor((firstPage + lastPage) / 2);

    centerPageRef.current = centerPage;

    if (scrollDebounceRef.current) {
      clearTimeout(scrollDebounceRef.current);
    }

    scrollDebounceRef.current = setTimeout(() => {
      const pagesToQueue: number[] = [];
      for (let page = firstPage; page <= lastPage; page++) {
        if (page * pageSize < totalCount) {
          pagesToQueue.push(page);
        }
      }
      if (firstPage > 0 && (firstPage - 1) * pageSize < totalCount) {
        pagesToQueue.push(firstPage - 1);
      }
      if ((lastPage + 1) * pageSize < totalCount) {
        pagesToQueue.push(lastPage + 1);
      }

      pagesToQueue.sort(
        (a, b) => Math.abs(a - centerPage) - Math.abs(b - centerPage),
      );
      fetchQueueRef.current = [];

      for (const page of pagesToQueue) {
        queuePage(page);
      }
    }, 150);

    return () => {
      if (scrollDebounceRef.current) {
        clearTimeout(scrollDebounceRef.current);
      }
    };
  }, [virtualItems, isAsyncMode, totalCount, pageSize, queuePage]);

  // Grid template columns
  // A leading row-number gutter sized to the largest row number.
  // The gutter is sized in rem, not ch, so the sticky first column's offset
  // (read in a cell with its own font size) matches the track exactly.
  const rowNumberDigits = Math.max(2, String(virtualRowCount).length);
  const gutterWidth = `calc(${rowNumberDigits} * 0.5rem + 1rem)`;
  const gridTemplateColumns = useMemo(() => {
    const columns = visibleColumns
      .map((col) => {
        const config = configMap.get(col.name);
        if (config?.width) {
          return typeof config.width === "number"
            ? `${config.width}px`
            : config.width;
        }
        // Wide enough for the header label (to a cap), so a short column
        // never truncates its own name ("Marketpla…") while the table has
        // room to scroll sideways.
        const label = config?.label || col.name;
        const labelWidth = `calc(${Math.min(label.length, 28)} * 0.45rem + 2rem)`;
        // Short headers can share a phone-sized report tile. Longer
        // labels still widen the grid inside its horizontal scroll area.
        const minimum = fitRows ? 88 : 120;
        return `minmax(max(${minimum}px, ${labelWidth}), 1fr)`;
      })
      .join(" ");
    // A trailing track keeps the overlay scrollbar off the last column,
    // where right-aligned numbers would otherwise lose their final digit.
    return `${gutterWidth} ${columns} 0.5rem`;
  }, [visibleColumns, configMap, gutterWidth, fitRows]);

  // Styles
  const cellPadding = compact ? "px-2 py-1" : "px-2 py-1.5";
  const fontSize = compact ? "text-[11px]" : "text-xs";

  // Headers stay neutral: a column's origin is a 2px accent bar along its
  // top edge, and its cells carry only a faint tint of the same accent.
  const highlightHeaderStyles = {
    primary:
      "text-neutral-fg font-semibold shadow-[inset_0_2px_0_var(--palette-primary)]",
    base: "text-neutral-fg shadow-[inset_0_2px_0_var(--table-origin-base)]",
    join: "text-neutral-fg shadow-[inset_0_2px_0_var(--table-origin-join)]",
    both: "text-neutral-fg font-semibold shadow-[inset_0_2px_0_var(--table-origin-both)]",
    selected: "bg-neutral-bg-emphasis text-neutral-fg font-semibold",
  };

  const highlightCellStyles = {
    primary: "bg-palette-primary/[0.06]",
    base: "bg-table-origin-base/[0.05]",
    join: "bg-table-origin-join/[0.05]",
    both: "bg-table-origin-both/[0.06]",
    selected: "bg-neutral-bg-muted",
  };

  // Get row data by index
  const getRowData = (index: number): Record<string, unknown> | null => {
    if (isAsyncMode) {
      const row = data[index];
      return row && Object.keys(row).length > 0 ? row : null;
    }
    return sortedStaticRows[index] ?? null;
  };

  const heightLimit = typeof height === "number" ? `${height}px` : height;
  // The body includes 4px of trailing space, plus the viewport's two borders.
  const heightValue =
    fitRows && headerHeight && virtualRowCount
      ? `min(${heightLimit}, ${headerHeight + totalSize + 6}px)`
      : heightLimit;

  return (
    <div
      aria-busy={isLoading}
      className={cn(
        "relative flex max-h-(--virtual-table-height) flex-col",
        className,
      )}
      style={
        {
          height: heightValue,
          "--virtual-table-height": heightValue,
          "--virtual-table-gutter": gutterWidth,
        } as React.CSSProperties
      }
    >
      {/* Loading indicator with animated spinner */}
      {isLoading && (
        <div
          className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-lg bg-neutral-bg-muted/50"
          role="status"
          aria-live="polite"
        >
          <div className="flex items-center gap-2 rounded-lg bg-neutral-bg/95 px-4 py-2 text-sm text-neutral-fg-subtle shadow-md">
            <Spinner size="sm" aria-hidden="true" />
            <span>Loading data...</span>
          </div>
        </div>
      )}

      {/* Table container */}
      <OverlayScrollArea
        orientation="both"
        topInset={headerHeight}
        className="min-h-0 flex-1 rounded-lg border border-neutral-border"
        viewportClassName="relative"
        viewportRef={tableContainerRef}
      >
        {/* Header. At rest it is a flat tonal bar with a bottom rule. Once rows
            sit under it (overflow-y-start on the scroll area root, which is
            root > viewport > header), its bar insets into a rounded, shadowed
            pill that floats over them. The bar is a pseudo-element so the
            header's height, and the rows below it, never move. */}
        <div
          ref={headerRef}
          className={cn(
            "sticky top-0 z-20 grid min-w-max px-1",
            "before:absolute before:inset-0 before:-z-10 before:border-b before:border-neutral-border before:bg-neutral-bg-muted",
            "before:transition-[inset,border-radius,box-shadow,border-color] before:duration-150 motion-reduce:before:transition-none",
            "[[data-overflow-y-start]>*>&]:before:inset-x-1 [[data-overflow-y-start]>*>&]:before:inset-y-0.5 [[data-overflow-y-start]>*>&]:before:rounded-md [[data-overflow-y-start]>*>&]:before:border-transparent [[data-overflow-y-start]>*>&]:before:shadow-md",
          )}
          style={{ gridTemplateColumns }}
        >
          {/* The row-number gutter stays put while columns scroll under it. */}
          <div
            aria-hidden="true"
            className={cn(
              "sticky left-0 z-10 bg-neutral-bg-muted",
              // Without a frozen column the gutter is the frozen edge, so it
              // takes the rule once columns have scrolled beneath it.
              !stickyFirstColumn &&
                "border-r border-transparent [[data-overflow-x-start]>*>*>&]:border-neutral-border",
            )}
          />
          {visibleColumns.map((col, columnIndex) => {
            const config = configMap.get(col.name);
            const isSticky = stickyFirstColumn && columnIndex === 0;
            const highlight = config?.highlight;
            const isHighlighted = !!highlight;
            const highlightVariant =
              typeof highlight === "string" ? highlight : "primary";
            const isSorted = sortColumn === col.name;
            const columnLabel = config?.label || col.name;
            const align = columnAlign(config, col);
            const sortDirectionLabel =
              sortDirection === "asc" ? "ascending" : "descending";
            const sortedSuffix = isSorted
              ? `, currently sorted ${sortDirectionLabel}`
              : "";

            return (
              <button
                type="button"
                key={col.name}
                className={cn(
                  // A header scrolled into view (focus, selection) clears the
                  // overlay scrollbar at the edge.
                  "scroll-mx-4 cursor-pointer overflow-hidden text-left font-medium text-neutral-fg-subtle select-none hover:text-neutral-fg",
                  "focus-visible:ring-2 focus-visible:ring-neutral-ring focus-visible:ring-offset-1 focus-visible:outline-none",
                  cellPadding,
                  fontSize,
                  // After fontSize, which would otherwise drop it. A whole-pixel
                  // line height keeps the sticky header off half-pixel offsets.
                  "leading-4",
                  // Opaque, so scrolled columns pass under it. Its right rule
                  // appears once columns have scrolled beneath (root > viewport
                  // > header > cell), so the frozen edge is legible.
                  isSticky &&
                    "sticky left-(--virtual-table-gutter) z-10 border-r border-transparent bg-neutral-bg-muted transition-colors duration-150 motion-reduce:transition-none [[data-overflow-x-start]>*>*>&]:border-neutral-border",
                  isHighlighted && highlightHeaderStyles[highlightVariant],
                )}
                // A host that handles header clicks decides what they do, so
                // the header names only its column rather than promise a sort.
                title={onHeaderClick ? columnLabel : `Sort by ${columnLabel}`}
                aria-label={
                  onHeaderClick
                    ? columnLabel
                    : `Sort by ${columnLabel}${sortedSuffix}`
                }
                aria-pressed={onHeaderClick ? isHighlighted : undefined}
                onClick={() => handleSort(col.name)}
              >
                <div
                  className={cn(
                    "flex items-center gap-1",
                    align === "right" && "flex-row-reverse",
                    align === "center" && "justify-center",
                  )}
                >
                  <span className="truncate">{columnLabel}</span>
                  {isSorted && (
                    <span className="text-[10px]" aria-hidden="true">
                      {sortDirection === "asc" ? "↑" : "↓"}
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div
          className="relative min-w-(--virtual-table-header-width) bg-neutral-bg"
          style={
            {
              height: `${totalSize + 4}px`,
              "--virtual-table-header-width":
                headerWidth > 0 ? `${headerWidth}px` : "max-content",
            } as React.CSSProperties
          }
        >
          {rowVirtualizer.getVirtualItems().map((virtualRow) => {
            const rowData = getRowData(virtualRow.index);

            // Placeholder for unloaded rows
            if (!rowData) {
              return (
                <div
                  key={virtualRow.index}
                  className="absolute inset-x-1 grid min-w-fit"
                  style={{
                    height: `${virtualRow.size}px`,
                    transform: `translateY(${virtualRow.start}px)`,
                    gridTemplateColumns,
                  }}
                >
                  <div aria-hidden="true" />
                  {visibleColumns.map((col) => (
                    <div
                      key={col.name}
                      className={cn(
                        "text-neutral-fg-subtle/50",
                        cellPadding,
                        fontSize,
                      )}
                    >
                      <div className="h-3 w-16 animate-pulse rounded bg-neutral-bg-muted/50" />
                    </div>
                  ))}
                </div>
              );
            }

            // Render row
            return (
              <div
                key={virtualRow.index}
                className={cn(
                  "group absolute inset-x-1 grid min-w-fit rounded hover:bg-neutral-bg-muted",
                  virtualRow.index % 2 === 1 && "bg-neutral-bg-subtle",
                )}
                style={{
                  height: `${virtualRow.size}px`,
                  transform: `translateY(${virtualRow.start}px)`,
                  gridTemplateColumns,
                }}
              >
                <div
                  aria-hidden="true"
                  className={cn(
                    cellPadding,
                    fontSize,
                    // Opaque, repeating the row's fill, so cells scrolling
                    // sideways pass under the row number instead of over it.
                    "sticky left-0 z-[2] rounded-l bg-neutral-bg pr-1.5 text-right text-neutral-fg-subtle tabular-nums transition-colors duration-150 group-hover:bg-neutral-bg-muted motion-reduce:transition-none",
                    virtualRow.index % 2 === 1 && "bg-neutral-bg-subtle",
                    !stickyFirstColumn &&
                      "border-r border-transparent [[data-overflow-x-start]>*>*>*>&]:border-neutral-border",
                  )}
                >
                  {virtualRow.index + 1}
                </div>
                {visibleColumns.map((col, columnIndex) => {
                  const config = configMap.get(col.name);
                  const isSticky = stickyFirstColumn && columnIndex === 0;
                  const highlight = config?.highlight;
                  const isHighlighted = !!highlight;
                  const highlightVariant =
                    typeof highlight === "string" ? highlight : "primary";
                  const align = columnAlign(config, col);

                  const rawValue = rowData[col.name];
                  const cellValue = config?.format
                    ? config.format(rawValue)
                    : defaultFormatValue(rawValue, col.type);
                  const isClickable = !!onCellClick;

                  const cell = (
                    <div
                      key={col.name}
                      className={cn(
                        "text-neutral-fg",
                        cellPadding,
                        fontSize,
                        isSticky && "h-full",
                        isHighlighted && highlightCellStyles[highlightVariant],
                        isClickable && "cursor-pointer",
                        align === "right" && "text-right tabular-nums",
                        align === "center" && "text-center",
                      )}
                      title={cellTitle(col.type, rawValue, cellValue)}
                      onClick={
                        isClickable
                          ? () =>
                              onCellClick(col.name, rawValue, virtualRow.index)
                          : undefined
                      }
                    >
                      <div
                        className={cn(
                          "flex min-w-0 items-center overflow-hidden",
                          align === "right" && "justify-end",
                          align === "center" && "justify-center",
                        )}
                      >
                        <span className="truncate">{cellValue}</span>
                      </div>
                    </div>
                  );
                  if (!isSticky) return cell;
                  // The sticky cell repeats the row's fill opaquely, so the
                  // columns scrolling under it never show through; a
                  // highlight stays a tint on top of that fill.
                  return (
                    <div
                      key={col.name}
                      className={cn(
                        "sticky left-(--virtual-table-gutter) z-[1] border-r border-transparent bg-neutral-bg transition-colors duration-150 group-hover:bg-neutral-bg-muted motion-reduce:transition-none [[data-overflow-x-start]>*>*>*>&]:border-neutral-border",
                        virtualRow.index % 2 === 1 && "bg-neutral-bg-subtle",
                      )}
                    >
                      {cell}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>

        {/* Empty state */}
        {virtualRowCount === 0 && !isLoading && (
          <div
            className="flex h-32 items-center justify-center"
            role="status"
            aria-live="polite"
          >
            <span className="text-sm text-neutral-fg-subtle">
              No data available
            </span>
          </div>
        )}
      </OverlayScrollArea>
    </div>
  );
}
