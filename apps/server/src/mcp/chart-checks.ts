/**
 * Tells an agent when a chart it just drafted has too many marks to read.
 * DashFrame reports the facts and the limit; the agent picks the fix.
 */
import {
  buildChartPresentation,
  canGroupDates,
  fieldIdToColumnAlias,
  metricIdToColumnAlias,
  pivotColor,
  DATE_GRAINS,
  type ChartDensity,
} from "@dashframe/engine";
import {
  CHART_MARK_LIMITS,
  parseEncoding,
  type DateTransform,
  type Insight,
  type InsightPresentation,
  type Visualization,
  type VisualizationEncoding,
} from "@dashframe/types";
import type { ApplicationOperations } from "../host/application";

const CHART_COMMANDS = new Set([
  "CreateVisualization",
  "SetChartType",
  "SetChartEncoding",
]);

/** Checks run one after another; past this, unfinished ones stay unchecked. */
const CHECK_BUDGET_MS = 20_000;

export type ChartCheck = {
  visualizationId: string;
  status: "ready" | "too_dense" | "unchecked";
  code?: "CHART_TOO_DENSE";
  message?: string;
} & Partial<Pick<ChartDensity, "mark" | "count" | "limit" | "dates">>;

/** The charts a batch creates or restyles, in order and once each. */
export function draftedChartIds(
  commands: ReadonlyArray<{ type: string; args: Record<string, unknown> }>,
): string[] {
  return [
    ...new Set(
      commands
        .filter(({ type }) => CHART_COMMANDS.has(type))
        .map(({ args }) => args.id)
        .filter((id): id is string => typeof id === "string"),
    ),
  ];
}

export async function checkDraftedCharts(
  app: ApplicationOperations,
  scope: { principal: unknown; draftId: string },
  ids: readonly string[],
): Promise<ChartCheck[]> {
  if (ids.length === 0) return [];
  const budget = new AbortController();
  const { signal } = budget;
  const expired = new Promise<undefined>((resolve) => {
    signal.addEventListener("abort", () => resolve(undefined), { once: true });
  });
  const timer = setTimeout(() => budget.abort(), CHECK_BUDGET_MS);
  const checks: ChartCheck[] = [];
  try {
    for (const id of ids) {
      // The batch is already saved, so no failure here may read as its failure,
      // and a query that ignores the signal may not hold back the answer.
      const check = signal.aborted
        ? undefined
        : await Promise.race([
            checkChart(app, { ...scope, signal }, id).catch(() => undefined),
            expired,
          ]);
      checks.push(check ?? { visualizationId: id, status: "unchecked" });
    }
  } finally {
    clearTimeout(timer);
  }
  return checks;
}

async function checkChart(
  app: ApplicationOperations,
  scope: { principal: unknown; draftId: string; signal: AbortSignal },
  id: string,
): Promise<ChartCheck | undefined> {
  const chart = (await app.execute(
    "getVisualization",
    { id },
    scope,
  )) as Visualization | null;
  if (!chart) return undefined;
  if (!CHART_MARK_LIMITS[chart.visualizationType])
    return { visualizationId: id, status: "ready" };
  if (!chart.encoding?.x || !chart.encoding.y) return undefined;
  const insight = (await app.execute(
    "getInsight",
    { id: chart.insightId },
    scope,
  )) as Insight | null;
  if (!insight) return undefined;
  const encoding = dashboardEncoding(chart.encoding, insight, chart);

  const presentation = buildChartPresentation(
    insight,
    encoding,
    chart.visualizationType,
  );
  const frame = (await app.execute(
    "fetchData",
    fetchInput(insight, presentation),
    { principal: scope.principal, signal: scope.signal },
  )) as { status: string; dataFrameId?: string; leftOut?: true };
  // Without a column the chart uses, the marks counted are not its marks.
  if (frame.leftOut) return undefined;
  if (frame.status !== "ready" || !frame.dataFrameId) return undefined;

  const x = axisInput(encoding, "x", Boolean(presentation));
  const y = axisInput(encoding, "y", Boolean(presentation));
  if (!x || !y) return undefined;
  const density = (await app.execute(
    "measureFrameDensity",
    {
      dataFrameId: frame.dataFrameId,
      visualizationType: chart.visualizationType,
      x,
      y,
      audience: "agent",
    },
    { principal: scope.principal, signal: scope.signal },
  )) as ChartDensity | undefined;
  if (!density) return undefined;
  const { mark, count, limit } = density;
  const dates = usableDates(encoding, chart, density);
  if (!density.tooDense)
    return { visualizationId: id, status: "ready", mark, count, limit };
  return {
    visualizationId: id,
    status: "too_dense",
    code: "CHART_TOO_DENSE",
    message: denseMessage(chart, { ...density, dates }),
    mark,
    count,
    limit,
    ...(dates ? { dates } : {}),
  };
}

/** The `fetchData` request for an insight's own definition, saved or not. */
export function fetchInput(
  insight: Insight,
  presentation: InsightPresentation | undefined,
) {
  return {
    insight: {
      baseTableId: insight.source.sourceId,
      selectedFields: insight.selectedFields,
      metrics: insight.metrics,
      ...(insight.reporting ? { reporting: insight.reporting } : {}),
      ...(insight.filters ? { filters: insight.filters } : {}),
      ...(insight.sorts ? { sorts: insight.sorts } : {}),
      ...(insight.joins ? { joins: insight.joins } : {}),
    },
    ...(presentation ? { presentation } : {}),
    audience: "agent" as const,
  };
}

/** Date groupings are offered only where the chart can take one. */
function usableDates(
  encoding: VisualizationEncoding,
  { visualizationType }: Visualization,
  { dates }: ChartDensity,
): ChartDensity["dates"] {
  const axis = visualizationType === "barX" ? "y" : "x";
  return canGroupDates(encoding, axis) ? dates : undefined;
}

/** Dashboards split a chart without a color by a pivot, which adds marks. */
export function dashboardEncoding(
  encoding: VisualizationEncoding,
  insight: Insight,
  { visualizationType }: Visualization,
): VisualizationEncoding {
  const color =
    encoding.color ??
    pivotColor(encoding, insight, insight.selectedFields, visualizationType);
  return { ...encoding, color };
}

function axisInput(
  encoding: VisualizationEncoding,
  axis: "x" | "y",
  presentationApplied: boolean,
): { column: string; transform?: DateTransform } | undefined {
  const parsed = parseEncoding(encoding[axis]);
  if (!parsed) return undefined;
  if (parsed.type === "metric")
    return { column: metricIdToColumnAlias(parsed.id) };
  // A presentation frame already holds the grouped dates.
  const transform = presentationApplied
    ? undefined
    : encoding[`${axis}Transform`]?.transform;
  return {
    column: fieldIdToColumnAlias(parsed.id),
    ...(transform ? { transform } : {}),
  };
}

function denseMessage(chart: Visualization, density: ChartDensity): string {
  const { mark, count, limit, dates } = density;
  const number = (value: number) => value.toLocaleString("en-US");
  const parts = [
    `Chart "${chart.name}" (${chart.id}) would draw ${number(count)} ${mark}s; ` +
      `${chart.visualizationType} draws at most ${number(limit)}, so people ` +
      "see a notice instead of the chart.",
  ];
  if (dates) {
    const counts = DATE_GRAINS.map(
      ({ grain, aggregation }) =>
        `${aggregation} ${number(dates.counts[grain])}`,
    ).join(", ");
    parts.push(
      `Its dates run from ${dates.from} to ${dates.to}. Bars per date grouping: ${counts}.`,
    );
  }
  parts.push(
    mark === "point"
      ? "hexbin and heatmap have no point limit on two numeric axes."
      : "line and areaY have no point limit on a date or numeric x axis.",
  );
  return parts.join(" ");
}
