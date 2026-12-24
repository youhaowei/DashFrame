import { ReportTableLayout } from "./ReportTableLayout";
import { ReportKpis } from "./ReportKpis";
import { formatDateGrainLabel } from "@/lib/insights/date-grain-label";
import {
  buildReportGrid,
  fieldIdToColumnAlias,
  formatReportValue,
  metricIdToColumnAlias,
} from "@dashframe/engine";
import type { ColumnType, DateGrain, Insight } from "@dashframe/types";
import {
  formatDateValue,
  VirtualTable,
  type FetchDataParams,
  type FetchDataResult,
  type VirtualTableColumn,
  type VirtualTableColumnConfig,
} from "@dashframe/ui";
import { ErrorState, Spinner } from "@wystack/ui-react";
import { useEffect, useMemo, useState } from "react";
import { formatMetricValue } from "@/lib/cell-formatter";
import { useReportRows } from "@/hooks/useReportRows";

interface ReportDataTableProps {
  insight: Insight;
  fetchData: (params: FetchDataParams) => Promise<FetchDataResult>;
  totalCount: number;
  columnDisplayNames: Record<string, string>;
  fitRows?: boolean;
}

const REPORT_DIMENSION_COLUMN_WIDTH = 140;
const REPORT_MEASURE_COLUMN_WIDTH = 180;

function dimensionLabel(value: unknown, grain?: DateGrain): string {
  if (value === null || value === undefined) return "(empty)";
  const bucket = grain ? formatDateGrainLabel(value, grain) : null;
  if (bucket) return bucket;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value);
}

export function hasReportTable(
  insight: Insight | undefined,
): insight is Insight {
  return Boolean(
    insight?.metrics.length &&
    (insight.reporting || insight.metrics.some((metric) => metric.format)),
  );
}

type TileTableProps = Omit<ReportDataTableProps, "insight"> & {
  insight?: Insight;
  columns: VirtualTableColumn[];
};

function measureFormat(
  { format }: Insight["metrics"][number],
  type: ColumnType,
  comparison: "previous" | "change" | "change_percent" | undefined,
): (value: unknown) => string {
  return comparison || format
    ? (value) => formatReportValue(value, { format, comparison })
    : (value) => formatMetricValue(value, type);
}

function configureMeasure(
  configs: Map<string, VirtualTableColumnConfig>,
  metric: Insight["metrics"][number],
  type: ColumnType,
) {
  const alias = metricIdToColumnAlias(metric.id);
  for (const comparison of [
    undefined,
    "previous",
    "change",
    "change_percent",
  ] as const) {
    const id = comparison ? alias + "_" + comparison : alias;
    const config = configs.get(id);
    if (!config) continue;
    config.align = "right";
    config.format = measureFormat(metric, type, comparison);
    if (comparison)
      config.label =
        metric.name +
        " · " +
        (comparison === "change_percent" ? "change %" : comparison);
  }
}

/** Dates arrive as epoch milliseconds; the totals row holds "Total" instead. */
function dateLabel(value: unknown): string {
  return formatDateValue(value) ?? String(value ?? "—");
}

function tileColumns({
  insight,
  columns,
  columnDisplayNames,
}: Pick<TileTableProps, "insight" | "columns" | "columnDisplayNames">) {
  const configs = new Map<string, VirtualTableColumnConfig>();
  for (const { name, type } of columns) {
    configs.set(name, {
      id: name,
      label: columnDisplayNames[name] ?? name,
      align: type === "number" ? "right" : undefined,
      format: type === "date" ? dateLabel : undefined,
    });
  }
  for (const [field, grain] of Object.entries(
    insight?.reporting?.dateGrains ?? {},
  )) {
    const config = configs.get(fieldIdToColumnAlias(field));
    if (config) config.format = (value) => dimensionLabel(value, grain);
  }
  const types = new Map(columns.map(({ name, type }) => [name, type]));
  for (const metric of insight?.metrics ?? []) {
    const type = types.get(metricIdToColumnAlias(metric.id)) ?? "number";
    configureMeasure(configs, metric, type);
  }
  return [...configs.values()];
}

// Non-pivot totals are ordered last in the canonical result. Fetch just that
// row for the summary, independently of the table's current sort and page.
function TileTotals({ insight, fetchData, totalCount }: ReportDataTableProps) {
  const [result, setResult] = useState<{
    fetchData: ReportDataTableProps["fetchData"];
    totalCount: number;
    rows: FetchDataResult["rows"];
  }>();
  useEffect(() => {
    let current = true;
    fetchData({ offset: totalCount - 1, limit: 1 })
      .then((page) => {
        if (current) setResult({ fetchData, totalCount, rows: page.rows });
      })
      .catch(() => {
        if (current) setResult(undefined);
      });
    return () => {
      current = false;
    };
  }, [fetchData, totalCount]);
  if (result?.fetchData !== fetchData || result.totalCount !== totalCount)
    return null;
  return <ReportKpis tile insight={insight} rows={result.rows} />;
}

function tilePage(
  fetchData: TileTableProps["fetchData"],
  firstDimension?: string,
) {
  if (!firstDimension) return fetchData;
  const alias = fieldIdToColumnAlias(firstDimension);
  return async (params: FetchDataParams) => {
    const page = await fetchData(params);
    return {
      ...page,
      rows: page.rows.map((row) =>
        Number(row.__report_grouping ?? 0) === 0
          ? row
          : { ...row, [alias]: "Total" },
      ),
    };
  };
}

export function TileResultTable(props: TileTableProps) {
  const { insight, fetchData, totalCount, columnDisplayNames, columns } = props;
  const configs = useMemo(
    () => tileColumns({ insight, columns, columnDisplayNames }),
    [insight, columns, columnDisplayNames],
  );
  const firstDimension = insight?.reporting?.totals
    ? insight.selectedFields[0]
    : undefined;
  const fetchPage = useMemo(
    () => tilePage(fetchData, firstDimension),
    [fetchData, firstDimension],
  );
  if (insight?.reporting?.pivotFields?.length)
    return <ReportDataTable {...props} insight={insight} fitRows />;
  return (
    <ReportTableLayout
      tile
      summary={
        insight?.reporting?.totals && totalCount > 0 ? (
          <TileTotals {...props} insight={insight} />
        ) : null
      }
    >
      <VirtualTable
        className={insight?.reporting?.totals ? "min-h-40" : undefined}
        onFetchData={fetchPage}
        columnConfigs={configs}
        height="100%"
        fitRows
      />
    </ReportTableLayout>
  );
}

/** Render the shared result frame; never aggregate cells in the browser. */
export function ReportDataTable({
  insight,
  fetchData,
  totalCount,
  columnDisplayNames,
  fitRows,
}: ReportDataTableProps) {
  const state = useReportRows(fetchData, totalCount);
  const table = useMemo(() => {
    if (state?.fetch !== fetchData || !state.rows) return null;
    const grid = buildReportGrid(state.rows, insight);
    const dimensionColumns = grid.rowDimensions.map((id) => ({
      id: fieldIdToColumnAlias(id),
      label: columnDisplayNames[fieldIdToColumnAlias(id)] ?? id,
      width: REPORT_DIMENSION_COLUMN_WIDTH,
      format: (value: unknown) =>
        dimensionLabel(value, insight.reporting?.dateGrains?.[id]),
    }));
    if (!dimensionColumns.length)
      dimensionColumns.push({
        id: "report_label",
        label: "Records",
        width: REPORT_DIMENSION_COLUMN_WIDTH,
        format: dimensionLabel,
      });
    const pivotDimensions = insight.selectedFields.filter((id) =>
      insight.reporting?.pivotFields?.includes(id),
    );
    const measureColumns = grid.columns.map((column) => ({
      id: column.key,
      label: [
        ...(column.total
          ? ["Total"]
          : column.values.map((value, index) =>
              dimensionLabel(
                value,
                insight.reporting?.dateGrains?.[pivotDimensions[index]!],
              ),
            )),
        column.label,
      ].join(" · "),
      width: REPORT_MEASURE_COLUMN_WIDTH,
      align: "right" as const,
      format: (value: unknown) => formatReportValue(value, column),
    }));
    const configs = [...dimensionColumns, ...measureColumns];
    return {
      configs,
      columns: configs.map(({ id }) => ({ name: id })),
      rows: grid.rows.map((row) => ({
        ...row.cells,
        ...Object.fromEntries(
          dimensionColumns.map((column, index) => {
            let value: unknown = "All records";
            if (row.total) value = index === 0 ? "Total" : "";
            else if (grid.rowDimensions.length) value = row.values[index];
            return [column.id, value];
          }),
        ),
      })),
    };
  }, [state, fetchData, insight, columnDisplayNames]);
  if (state?.fetch === fetchData && state.error)
    return (
      <ErrorState
        title="Couldn't load table"
        description={state.error}
        retryAction={{ label: "Retry", onClick: state.retry }}
        size="sm"
      />
    );
  if (!table)
    return (
      <div
        className="flex h-full items-center justify-center"
        role="status"
        aria-busy="true"
        aria-label="Loading table"
      >
        <Spinner />
      </div>
    );
  return (
    <ReportTableLayout
      tile={fitRows}
      summary={
        insight.reporting?.totals ? (
          <ReportKpis
            tile={fitRows}
            insight={insight}
            rows={state?.rows ?? []}
          />
        ) : null
      }
    >
      <VirtualTable
        rows={table.rows}
        columns={table.columns}
        columnConfigs={table.configs}
        height="100%"
        className={
          fitRows && insight.reporting?.totals ? "min-h-40" : undefined
        }
        fitRows={fitRows}
        compact
      />
    </ReportTableLayout>
  );
}
