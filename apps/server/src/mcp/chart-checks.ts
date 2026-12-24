/**
 * Tells an agent when a chart it just drafted has too many marks to read.
 * DashFrame reports the facts and the limit; the agent picks the fix.
 */
import {
  buildChartPresentation,
  fieldIdToColumnAlias,
  metricIdToColumnAlias,
  DATE_GRAINS,
  type ChartDensity,
} from "@dashframe/engine";
import {
  CHART_MARK_LIMITS,
  parseEncoding,
  type DateTransform,
  type Insight,
  type Visualization,
  type VisualizationEncoding,
} from "@dashframe/types";
import type { ApplicationOperations } from "../host/application";

const CHART_COMMANDS = new Set([
  "CreateVisualization",
  "SetChartType",
  "SetChartEncoding",
]);

/** Checks run one after another; past this, the rest are left unchecked. */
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
  const deadline = Date.now() + CHECK_BUDGET_MS;
  const checks: ChartCheck[] = [];
  for (const id of ids) {
    // The batch is already saved, so no failure here may read as its failure.
    const check =
      Date.now() > deadline
        ? undefined
        : await checkChart(app, scope, id).catch(() => undefined);
    checks.push(check ?? { visualizationId: id, status: "unchecked" });
  }
  return checks;
}

async function checkChart(
  app: ApplicationOperations,
  scope: { principal: unknown; draftId: string },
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
  const { encoding } = chart;
  if (!encoding?.x || !encoding.y) return undefined;
  const insight = (await app.execute(
    "getInsight",
    { id: chart.insightId },
    scope,
  )) as Insight | null;
  if (!insight) return undefined;

  const presentation = buildChartPresentation(
    insight,
    encoding,
    chart.visualizationType,
  );
  const frame = (await app.execute(
    "fetchData",
    {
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
    },
    { principal: scope.principal },
  )) as { status: string; dataFrameId?: string };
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
    },
    { principal: scope.principal },
  )) as ChartDensity | undefined;
  if (!density) return undefined;
  const { mark, count, limit, dates } = density;
  if (!density.tooDense)
    return { visualizationId: id, status: "ready", mark, count, limit };
  return {
    visualizationId: id,
    status: "too_dense",
    code: "CHART_TOO_DENSE",
    message: denseMessage(chart, density),
    mark,
    count,
    limit,
    ...(dates ? { dates } : {}),
  };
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
