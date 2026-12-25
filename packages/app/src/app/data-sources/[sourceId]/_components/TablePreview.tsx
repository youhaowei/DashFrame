import {
  getFieldSensitivity,
  type DataFrameData,
  type Field,
  type FieldSensitivity,
} from "@dashframe/types";
import {
  OverlayScrollArea,
  VirtualTable,
  type VirtualTableColumnConfig,
} from "@dashframe/ui";
import { Button, LoadingState, cn } from "@wystack/ui-react";
import { useEffect, useRef, type ReactNode } from "react";
import { columnDecimalFormatter } from "@/lib/cell-formatter";
import { formatColumnValue } from "./ColumnInspector";

export type TablePreviewView = "grid" | "columns";

/** The frame column a field reads; frames keep source column names. */
export function fieldColumnName(field: Field): string {
  return field.columnName ?? field.name;
}

/** Whether a field matches the "Find column" text, by name or source column. */
export function matchesColumnQuery(field: Field, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return (
    field.name.toLowerCase().includes(needle) ||
    fieldColumnName(field).toLowerCase().includes(needle)
  );
}

/** Up to `limit` distinct, non-empty values of a field's column, in row order. */
export function sampleColumnValues(
  rows: readonly Record<string, unknown>[],
  field: Field,
  limit: number,
): string[] {
  const columnName = fieldColumnName(field);
  const values = new Set<string>();
  for (const row of rows) {
    const value = formatColumnValue(row[columnName], field.type);
    if (value) values.add(value);
    if (values.size >= limit) break;
  }
  return [...values];
}

/** An undecided column stays blank, so the decisions a person made stand out. */
const ACCESS_LABEL: Record<FieldSensitivity, string> = {
  cleared: "Agents can read",
  sensitive: "Sensitive",
  unclassified: "",
};

export interface TablePreviewProps {
  fields: Field[];
  view: TablePreviewView;
  columnQuery: string;
  selectedFieldId: string | null;
  onSelectField: (fieldId: string) => void;
  /** Whether the table's data has been stored yet (it has a data frame). */
  hasFrame: boolean;
  /**
   * Whether Refresh can fetch the rows again (a remote table). Without a
   * frame such a table has nothing cached rather than something preparing.
   */
  canRefresh?: boolean;
  preview: {
    data: DataFrameData | null;
    isLoading: boolean;
    error: string | null;
    reload: () => void;
  };
}

function CenteredStatus({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
      {children}
    </div>
  );
}

/**
 * The open table, preview first: a grid of its first rows, or for wide
 * tables a list of its columns. Both scroll inside themselves, so the page
 * never scrolls sideways.
 */
export function TablePreview({
  fields,
  view,
  columnQuery,
  selectedFieldId,
  onSelectField,
  hasFrame,
  canRefresh = false,
  preview,
}: TablePreviewProps) {
  const matchingFields = fields.filter((field) =>
    matchesColumnQuery(field, columnQuery),
  );
  const rows = preview.data?.rows ?? [];

  if (fields.length > 0 && matchingFields.length === 0) {
    return (
      <CenteredStatus>
        <p className="text-sm text-neutral-fg-subtle">
          No columns match &ldquo;{columnQuery.trim()}&rdquo;.
        </p>
      </CenteredStatus>
    );
  }

  // A remote table with no stored rows was never fetched or had its cache
  // cleared; Refresh, beside the title, fetches them.
  if (!hasFrame && canRefresh) {
    return (
      <CenteredStatus>
        <p className="text-sm font-medium text-neutral-fg">No cached data</p>
        <p className="text-sm text-neutral-fg-subtle">
          Refresh to fetch this table&apos;s rows from its source.
        </p>
      </CenteredStatus>
    );
  }

  // A table whose data has not been stored yet is not an empty table.
  if (!hasFrame) {
    return (
      <LoadingState
        size="sm"
        title="Preparing this table…"
        className="h-full"
      />
    );
  }

  // Both views read the preview rows, so its loading and failure states come
  // before either: a failed preview must not read as a list without samples.
  if (preview.isLoading) {
    return <LoadingState size="sm" title="Loading rows…" className="h-full" />;
  }

  // A failed load is not an empty table. Checked before the rows because the
  // hook clears them on failure, which would otherwise read as zero rows.
  if (preview.error) {
    return (
      <CenteredStatus>
        <p className="text-sm font-medium text-neutral-fg">
          Couldn&apos;t load the preview
        </p>
        <p className="text-sm text-neutral-fg-subtle">
          Something went wrong. Check your connection and try again.
        </p>
        <Button
          variant="outline"
          size="sm"
          label="Try again"
          onClick={preview.reload}
        />
      </CenteredStatus>
    );
  }

  if (view === "columns") {
    return (
      <OverlayScrollArea className="h-full">
        <ul aria-label="Columns" className="@container space-y-0.5 p-1.5">
          {matchingFields.map((field) => {
            const selected = field.id === selectedFieldId;
            const sample = sampleColumnValues(rows, field, 3).join(", ");
            return (
              <li key={field.id}>
                <button
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onSelectField(field.id)}
                  className={cn(
                    "grid w-full grid-cols-[minmax(0,1fr)_6.25rem] @md:grid-cols-[minmax(0,2fr)_3.75rem_6.25rem_minmax(0,3fr)] items-center gap-3 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors duration-150 motion-reduce:transition-none",
                    "hover:bg-neutral-bg-subtle focus-visible:ring-2 focus-visible:ring-neutral-ring focus-visible:outline-none",
                    selected && "bg-neutral-bg-muted hover:bg-neutral-bg-muted",
                  )}
                >
                  <span className="truncate font-medium text-neutral-fg">
                    {field.name}
                  </span>
                  <span className="hidden truncate text-neutral-fg-subtle capitalize @md:block">
                    {field.type}
                  </span>
                  <span className="truncate text-neutral-fg">
                    {ACCESS_LABEL[getFieldSensitivity(field)]}
                  </span>
                  <span className="hidden truncate font-mono text-[11px] text-neutral-fg-subtle @md:block">
                    {sample}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </OverlayScrollArea>
    );
  }

  if (!preview.data || rows.length === 0) {
    return (
      <CenteredStatus>
        <p className="text-sm text-neutral-fg-subtle">
          This table has no rows.
        </p>
      </CenteredStatus>
    );
  }

  const matchingColumns = new Set(matchingFields.map(fieldColumnName));
  const fieldByColumn = new Map(
    fields.map((field) => [fieldColumnName(field), field]),
  );
  const columns = preview.data.columns ?? [];
  const columnConfigs: VirtualTableColumnConfig[] = columns.map((column) => {
    const field = fieldByColumn.get(column.name);
    const numeric = (field?.type ?? column.type) === "number";
    const format = numeric
      ? columnDecimalFormatter(rows.map((row) => row[column.name]))
      : undefined;
    return {
      id: column.name,
      label: field?.name,
      // Numbers read right-aligned with one decimal count per column.
      ...(numeric ? { align: "right" as const } : {}),
      ...(format ? { format } : {}),
      hidden: field
        ? !matchingColumns.has(column.name)
        : columnQuery.trim() !== "",
      highlight:
        field !== undefined && field.id === selectedFieldId
          ? "selected"
          : false,
    };
  });

  return (
    <SelectedColumnInView selectedFieldId={selectedFieldId}>
      <VirtualTable
        rows={rows}
        columns={columns}
        columnConfigs={columnConfigs}
        height="100%"
        className="h-full"
        onHeaderClick={(columnName) => {
          const field = fieldByColumn.get(columnName);
          if (field) onSelectField(field.id);
        }}
      />
    </SelectedColumnInView>
  );
}

/**
 * Keeps the selected column on screen. Selecting a column opens the column
 * pane, which narrows the grid; without this a column near the right edge
 * (where numbers align) slides out of view as it is selected.
 */
function SelectedColumnInView({
  selectedFieldId,
  children,
}: {
  selectedFieldId: string | null;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = ref.current;
    // Layout APIs a test DOM may lack; without them there is nothing to keep
    // in view.
    if (
      !root ||
      selectedFieldId === null ||
      typeof ResizeObserver === "undefined"
    )
      return;
    // Fires once on observe and again as the pane opening resizes the grid.
    const observer = new ResizeObserver(() => {
      root
        .querySelector('button[aria-pressed="true"]')
        ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, [selectedFieldId]);
  return (
    <div ref={ref} className="h-full">
      {children}
    </div>
  );
}
