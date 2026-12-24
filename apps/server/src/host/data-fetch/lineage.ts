/**
 * Which source fields a materialized result was computed from.
 *
 * A result frame outlives the definition that produced it, and a field can be
 * marked sensitive after the frame was made. So the frame keeps the identity of
 * its source fields, and readers look up their current sensitivity.
 *
 * Every rule here errs toward naming too many fields. A reference that cannot
 * be matched becomes `UNKNOWN_SOURCE`, which no table owns, so readers treat it
 * as restricted.
 */
import { fieldIdToColumnAlias, metricIdToColumnAlias } from "@dashframe/engine";
import { measureCombinesOver } from "@dashframe/types";
import type {
  DataTable,
  GrainScope,
  InsightFilter,
  InsightMetric,
  MeasureExpression,
  UUID,
} from "@dashframe/types";

import type { EffectiveInsightDefinition } from "./materializer";

export type SourceFieldRef = { tableId: string; fieldId: string };

export type FrameLineage = {
  /** Source fields each result column's values were computed from. */
  columns: Array<{ id: string; sources: SourceFieldRef[] }>;
  /** Source fields that decided which rows are present, and in what order. */
  rows: SourceFieldRef[];
};

export const UNKNOWN_SOURCE: SourceFieldRef = {
  tableId: "unknown",
  fieldId: "unknown",
};

const METRIC_SUFFIXES = ["", "_previous", "_change", "_change_percent"];

type SourceColumn = {
  id: string;
  name: string;
  tableId: string;
  scope?: GrainScope;
  sources: SourceFieldRef[];
};

function unique(refs: readonly SourceFieldRef[]): SourceFieldRef[] {
  return [
    ...new Map(
      refs.map((ref) => [`${ref.tableId}/${ref.fieldId}`, ref]),
    ).values(),
  ];
}

/** Matches a column alias, including the `_j{n}` alias of a repeated join. */
function isAliasOf(alias: string, fieldId: string): boolean {
  const own = fieldIdToColumnAlias(fieldId);
  return (
    alias === own ||
    (alias.startsWith(own) && /^_j\d+$/.test(alias.slice(own.length)))
  );
}

function sourceColumns(
  insight: EffectiveInsightDefinition,
  tables: ReadonlyMap<UUID, DataTable>,
  upstream: FrameLineage | undefined,
): SourceColumn[] {
  const fromInsight = insight.source?.sourceType === "insight";
  return [...tables].flatMap(([tableId, table]) =>
    table.fields.map((field) => {
      const name = field.columnName ?? field.name;
      const column = { id: field.id, name, tableId, scope: field.scope };
      if (!fromInsight || tableId !== insight.baseTableId)
        return {
          ...column,
          sources: [{ tableId, fieldId: field.id }],
        };
      // An upstream Insight's output column is named by its result alias.
      const output = upstream?.columns.find((column) => column.id === name);
      return {
        ...column,
        sources: output?.sources ?? [UNKNOWN_SOURCE],
      };
    }),
  );
}

export function computeFrameLineage(args: {
  insight: EffectiveInsightDefinition;
  tables: ReadonlyMap<UUID, DataTable>;
  /** Result column ids, as the materialized frame names them. */
  columnIds: readonly string[];
  /** Lineage of the base Insight's result, when the base is an Insight. */
  upstream?: FrameLineage;
}): FrameLineage {
  const { insight, tables, columnIds, upstream } = args;
  const columns = sourceColumns(insight, tables, upstream);

  const matchingColumns = (reference: string): SourceColumn[] =>
    columns.filter(
      (column) =>
        column.name === reference ||
        fieldIdToColumnAlias(column.id) === fieldIdToColumnAlias(reference) ||
        isAliasOf(reference, column.id) ||
        isAliasOf(fieldIdToColumnAlias(reference), column.id),
    );
  const orUnknown = (refs: SourceFieldRef[], found: boolean) =>
    found ? refs : [UNKNOWN_SOURCE];
  const requireField = (reference: string) => {
    // A matched column can have no sources: an upstream count of all rows.
    const matches = matchingColumns(reference);
    return orUnknown(
      matches.flatMap((column) => column.sources),
      matches.length > 0,
    );
  };

  const expressionSources = (
    expression: MeasureExpression,
    visiting: readonly string[],
  ): SourceFieldRef[] => {
    switch (expression.kind) {
      case "constant":
        return [];
      case "measure": {
        const metric = insight.metrics.find(
          (candidate) => candidate.id === expression.measureId,
        );
        return metric ? metricSources(metric, visiting) : [UNKNOWN_SOURCE];
      }
      case "binary":
        return [
          ...expressionSources(expression.left, visiting),
          ...expressionSources(expression.right, visiting),
        ];
    }
  };
  /**
   * A measure that may not be added up over a dimension comes out empty when a
   * group holds several of its values, so that dimension shows in the result.
   */
  const contractSources = ({ contract, sourceTable }: InsightMetric) =>
    contract?.kind === "additive"
      ? columns
          .filter(
            ({ tableId, scope }) =>
              tableId === sourceTable &&
              scope !== undefined &&
              !measureCombinesOver(contract, [scope]),
          )
          .flatMap(({ sources }) => sources)
      : [];
  /** A measure reads its column from its own table, whatever else is joined. */
  const measuredSources = ({ columnName, sourceTable }: InsightMetric) => {
    if (!columnName) return [];
    const own = matchingColumns(columnName).filter(
      ({ tableId }) => tableId === sourceTable,
    );
    return own.length
      ? own.flatMap(({ sources }) => sources)
      : requireField(columnName);
  };
  const metricSources = (
    metric: InsightMetric,
    visiting: readonly string[] = [],
  ): SourceFieldRef[] => {
    if (visiting.includes(metric.id)) return [UNKNOWN_SOURCE];
    return [
      ...(metric.expression
        ? expressionSources(metric.expression, [...visiting, metric.id])
        : []),
      ...measuredSources(metric),
      ...(metric.filters ?? []).flatMap(({ field }) => requireField(field)),
      ...contractSources(metric),
    ];
  };

  /** A filter or sort names a field, a metric, or a metric's source column. */
  const predicateSources = (reference: string): SourceFieldRef[] => {
    const metrics = insight.metrics.filter(
      (metric) =>
        metric.id === reference ||
        metric.columnName === reference ||
        metricIdToColumnAlias(metric.id) === reference,
    );
    const fields = matchingColumns(reference);
    return orUnknown(
      [
        ...fields.flatMap((column) => column.sources),
        ...metrics.flatMap((metric) => metricSources(metric)),
      ],
      fields.length > 0 || metrics.length > 0,
    );
  };

  const resultSources = (id: string): SourceFieldRef[] => {
    if (id === "__report_grouping") return [];
    const metrics = insight.metrics.filter((metric) =>
      METRIC_SUFFIXES.some(
        (suffix) => id === `${metricIdToColumnAlias(metric.id)}${suffix}`,
      ),
    );
    const fields = columns.filter((column) => isAliasOf(id, column.id));
    return orUnknown(
      [
        ...fields.flatMap((column) => column.sources),
        ...metrics.flatMap((metric) => metricSources(metric)),
      ],
      fields.length > 0 || metrics.length > 0,
    );
  };

  const { dateRange, topN } = insight.reporting ?? {};
  const filters: readonly Pick<InsightFilter, "field">[] =
    insight.filters ?? [];
  return {
    columns: columnIds.map((id) => ({
      id,
      sources: unique(resultSources(id)),
    })),
    rows: unique([
      ...(upstream?.rows ?? []),
      ...(insight.source?.sourceType === "insight" && !upstream
        ? [UNKNOWN_SOURCE]
        : []),
      // Selected fields are grouped on, with or without metrics, so there is
      // one row per distinct value and counting the rows counts the values.
      ...insight.selectedFields.flatMap(requireField),
      ...filters.flatMap(({ field }) => predicateSources(field)),
      ...(insight.sorts ?? []).flatMap(({ field }) => predicateSources(field)),
      // Matching on a restricted key says what the key is through the other
      // table, even when neither key column is in the result.
      ...(insight.joins ?? []).flatMap(({ leftKey, rightKey }) => [
        ...requireField(leftKey),
        ...requireField(rightKey),
      ]),
      ...(dateRange ? requireField(dateRange.fieldId) : []),
      ...(topN
        ? [...requireField(topN.fieldId), ...predicateSources(topN.measureId)]
        : []),
    ]),
  };
}
