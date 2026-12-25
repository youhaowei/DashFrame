import { useInsightPagination } from "@/hooks/useInsightPagination";
import { formatCellValue, formatMetricValue } from "@/lib/cell-formatter";
import { formatDateGrainLabel } from "@/lib/insights/date-grain-label";
import {
  fieldIdToColumnAlias,
  formatMeasureValue,
  metricIdToColumnAlias,
  reportMeasureFormats,
} from "@dashframe/engine";
import type {
  ColumnType,
  Insight,
  InsightPresentation,
} from "@dashframe/types";
import { Button, Spinner, cn } from "@wystack/ui-react";
import { useMemo, type ReactNode } from "react";
import {
  groupGrain,
  groupName,
  groupedPresentation,
  periodNames,
  type DateGroups,
} from "./chart-dates";
import { inReadingOrder, orderRows, readingColumns } from "./reading-order";
import {
  compareResults,
  comparisonSummary,
  sameValue,
  type ComparedRow,
  type ResultData,
} from "./result-comparison";

const MAX_ROWS = 8;
const METRIC_COLUMN = /^metric_/;

type Row = Record<string, unknown>;

interface ReadColumn {
  id: string;
  label: string;
  metric: boolean;
  grain?: string;
  format: (value: unknown) => string;
}

function readColumns(
  insight: Insight,
  schema: readonly { id: string; type: string }[],
  labels: Readonly<Record<string, string>>,
  presentation: InsightPresentation | undefined,
): ReadColumn[] {
  const formats = reportMeasureFormats(insight);
  const formatted = new Set(
    insight.metrics
      .filter(({ format }) => format)
      .map(({ id }) => metricIdToColumnAlias(id)),
  );
  const grains = new Map(
    Object.entries(insight.reporting?.dateGrains ?? {}).map(([id, grain]) => [
      fieldIdToColumnAlias(id),
      grain,
    ]),
  );
  const groups = new Map(
    Object.entries(presentation?.transforms ?? {}).map(([id, group]) => [
      fieldIdToColumnAlias(id),
      group,
    ]),
  );
  return schema
    .filter(({ id }) => id !== "__report_grouping")
    .map(({ id, type }) => {
      const metric = METRIC_COLUMN.test(id);
      const group = groups.get(id);
      const grain = group ? groupGrain(group) : grains.get(id);
      const quarter =
        group?.kind === "categorical" && group.groupBy === "quarter";
      return {
        id,
        label: labels[id] ?? id,
        metric,
        // The host groups by the insight's own periods first: a year's total put
        // in January is not January's, so both groupings must match.
        grain: group ? `${grains.get(id) ?? ""}:${groupName(group)}` : grain,
        format: (value) => {
          if (metric)
            return formatted.has(id)
              ? formatMeasureValue(value, formats[id])
              : formatMetricValue(value, type as ColumnType);
          if (value === null || value === undefined) return "(empty)";
          if (quarter) return `Q${String(value)}`;
          return (
            (grain ? formatDateGrainLabel(value, grain) : null) ??
            formatCellValue(value, type as ColumnType)
          );
        },
      };
    });
}

function useResult(definition: Insight | undefined, dateGroups: DateGroups) {
  const presentation =
    definition && groupedPresentation(definition, dateGroups);
  const grouped = presentation !== undefined;
  const insight = useMemo(
    () => definition && inReadingOrder(definition, grouped),
    [definition, grouped],
  );
  const result = useInsightPagination({
    insight,
    presentation,
    showModelPreview: true,
    enabled: insight !== undefined,
  });
  const { schema, sampleRows, totalCount, columnDisplayNames } = result;
  const columns = useMemo(
    () =>
      insight
        ? readColumns(insight, schema, columnDisplayNames, presentation)
        : [],
    // oxlint-disable-next-line react-hooks-js/exhaustive-deps -- presentation is rebuilt each render from these.
    [insight, schema, columnDisplayNames, dateGroups],
  );
  const rows = useMemo(
    () =>
      insight && (grouped || insight !== definition)
        ? orderRows(sampleRows, readingColumns(insight))
        : sampleRows,
    [insight, definition, grouped, sampleRows],
  );
  // Total rows are left out of the sample but counted, so an insight with
  // totals is never taken as loaded whole.
  const data: ResultData = {
    columns,
    rows,
    complete: totalCount === sampleRows.length,
  };
  return {
    columns,
    data,
    presentation,
    totalCount,
    isReady: result.isReady,
    error: result.error,
    retry: result.retry,
  };
}

/** An insight's numbers, matched row by row with the ones saved now. */
export function InsightNumbers({
  before,
  after,
  dateGroups,
}: {
  before: Insight | undefined;
  after: Insight | undefined;
  /** How the charts on this insight group its dates; both sides follow it. */
  dateGroups: DateGroups;
}) {
  const prior = useResult(before, dateGroups);
  const next = useResult(after, dateGroups);
  const sides = [
    { label: "Before", insight: before, result: prior },
    { label: "After", insight: after, result: next },
  ].filter(({ insight }) => insight !== undefined);
  if (sides.length === 0) return null;

  const failed = sides.filter(({ result }) => result.error);
  if (failed.length > 0)
    return (
      <p className="flex items-center gap-2 text-xs text-neutral-fg-subtle">
        Couldn&apos;t load the numbers.
        <Button
          variant="ghost"
          size="sm"
          label="Try again"
          onClick={() => failed.forEach(({ result }) => result.retry())}
        />
      </p>
    );
  if (sides.some(({ result }) => !result.isReady))
    return (
      <div
        aria-busy="true"
        className="flex items-center gap-2 text-xs text-neutral-fg-subtle"
      >
        <Spinner size="sm" /> Loading the numbers…
      </div>
    );

  const compared =
    before && after ? compareResults(prior.data, next.data) : null;
  if (compared)
    return (
      <ComparedTable
        rows={compared}
        presentation={next.presentation}
        columns={[
          ...next.columns,
          ...prior.columns.filter(
            ({ id }) => !next.columns.some((column) => column.id === id),
          ),
        ]}
      />
    );
  return (
    <div className="@container">
      <div
        className={cn("grid gap-2", sides.length > 1 && "@[560px]:grid-cols-2")}
      >
        {sides.map(({ label, result }) => (
          <ResultTable
            key={label}
            // A new insight has nothing to tell its result apart from.
            title={sides.length > 1 || label === "Before" ? label : undefined}
            columns={result.columns}
            rowCount={result.totalCount}
            presentation={result.presentation}
          >
            {result.data.rows.slice(0, MAX_ROWS).map((row, index) => (
              <tr key={index}>
                {result.columns.map((column) => (
                  <Cell key={column.id} metric={column.metric}>
                    {column.format(row[column.id])}
                  </Cell>
                ))}
              </tr>
            ))}
          </ResultTable>
        ))}
      </div>
    </div>
  );
}

function ComparedTable({
  rows,
  presentation,
  columns,
}: {
  rows: ComparedRow[];
  presentation: InsightPresentation | undefined;
  columns: ReadColumn[];
}) {
  // A long table leads with what the reviewer came for.
  const ordered =
    rows.length > MAX_ROWS
      ? rows.toSorted(
          (a, b) => Number(a.change === "same") - Number(b.change === "same"),
        )
      : rows;
  return (
    <ResultTable
      title={comparisonSummary(rows)}
      columns={columns}
      rowCount={rows.length}
      presentation={presentation}
    >
      {ordered.slice(0, MAX_ROWS).map((row) => (
        <tr key={row.key}>
          {columns.map((column, index) => (
            <Cell key={column.id} metric={column.metric}>
              {column.metric ? (
                <MetricChange
                  column={column}
                  before={row.before}
                  after={row.after}
                />
              ) : (
                <>
                  <span
                    className={cn(
                      row.change === "removed" && "text-neutral-fg-subtle",
                    )}
                  >
                    {column.format((row.after ?? row.before)?.[column.id])}
                  </span>
                  {index === 0 && row.change === "added" && (
                    <RowMark className="text-palette-success">New</RowMark>
                  )}
                  {index === 0 && row.change === "removed" && (
                    <RowMark className="text-palette-danger">Gone</RowMark>
                  )}
                </>
              )}
            </Cell>
          ))}
        </tr>
      ))}
    </ResultTable>
  );
}

function RowMark({
  className,
  children,
}: {
  className: string;
  children: ReactNode;
}) {
  return (
    <span className={cn("ml-2 text-[11px] font-medium", className)}>
      {children}
    </span>
  );
}

function MetricChange({
  column,
  before,
  after,
}: {
  column: ReadColumn;
  before: Row | undefined;
  after: Row | undefined;
}) {
  const format = (row: Row | undefined) => column.format(row?.[column.id]);
  if (!after) return <s className="text-neutral-fg-subtle">{format(before)}</s>;
  if (!before || sameValue(before[column.id], after[column.id]))
    return format(after);
  return (
    <>
      <span className="whitespace-nowrap text-neutral-fg-subtle">
        {format(before)} →
      </span>{" "}
      <span className="font-medium whitespace-nowrap">{format(after)}</span>
    </>
  );
}

function Cell({ metric, children }: { metric: boolean; children: ReactNode }) {
  return (
    <td
      className={cn(
        "px-2 py-1 align-top text-neutral-fg",
        // A narrow card wraps "before → after" rather than cutting it off.
        metric ? "text-right tabular-nums" : "max-w-64 truncate",
      )}
    >
      {children}
    </td>
  );
}

function ResultTable({
  title,
  columns,
  rowCount,
  presentation,
  children,
}: {
  title: string | undefined;
  columns: ReadColumn[];
  rowCount: number;
  presentation: InsightPresentation | undefined;
  children: ReactNode;
}) {
  return (
    <figure className="min-w-0 rounded-md bg-neutral-bg p-2 dark:bg-neutral-bg-subtle">
      {title && (
        <figcaption className="px-2 pb-1 text-[11px] font-medium text-neutral-fg-subtle">
          {title}
        </figcaption>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr>
              {columns.map(({ id, label, metric }) => (
                <th
                  key={id}
                  scope="col"
                  className={cn(
                    "px-2 py-1 align-bottom font-normal text-neutral-fg-subtle",
                    metric ? "text-right" : "text-left",
                  )}
                >
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      </div>
      {rowCount === 0 && (
        <p className="px-2 py-1 text-xs text-neutral-fg-subtle">No rows</p>
      )}
      {rowCount > MAX_ROWS && (
        <p className="px-2 pt-1 text-[11px] text-neutral-fg-subtle tabular-nums">
          {`Showing ${MAX_ROWS} of ${rowCount.toLocaleString("en-US")} rows`}
        </p>
      )}
      {presentation && (
        <p className="px-2 pt-1 text-[11px] text-neutral-fg-subtle">
          {`Grouped by ${periodNames(presentation)}, like the chart.`}
        </p>
      )}
    </figure>
  );
}
