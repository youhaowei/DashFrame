/**
 * The rows and settings an MCP App view needs to draw one chart.
 *
 * Row values are read only through `readFrame`, the `query_data_frame` tool,
 * so a view can never show the chat more than that tool lets an agent read.
 */
import {
  buildChartPresentation,
  type ChartDensity,
  fieldIdToColumnAlias,
  getMetricDisplayLabel,
  metricIdToColumnAlias,
} from "@dashframe/engine";
import {
  CHART_MARK_LIMITS,
  CHART_TYPE_METADATA,
  parseEncoding,
  type Insight,
  type MeasureFormat,
  type Visualization,
  type VisualizationEncoding,
} from "@dashframe/types";
import type { ApplicationOperations } from "../host/application";

import { axisInput, dashboardEncoding, fetchInput } from "./chart-checks";
import type { McpTool } from "./tools";

type AxisInput = ReturnType<typeof axisInput>;

/** Rows sent with the tool result; the view pages through the rest. */
const FIRST_ROWS = 100;
/** The host fetches a few charts at a time and turns the rest away. */
const BUSY_RETRIES = 20;
const BUSY_WAIT_MS = 500;
/** Past this a view would spend its time loading, not showing. */
const MAX_ROWS = 2_000;
const DRAWN_TYPES = new Set(["barY", "barX", "line", "areaY", "dot"]);

interface Channel {
  column: string;
  label: string;
  kind: "category" | "date" | "number";
  format?: MeasureFormat;
}

export type ChartSide =
  | {
      status: "ready";
      chart: {
        name: string;
        type: string;
        x: Channel;
        y: Channel;
        color?: Channel;
        size?: Channel;
        seriesOrder?: string[];
        seriesColors?: VisualizationEncoding["seriesColors"];
        legend?: VisualizationEncoding["legend"];
        areaFill?: VisualizationEncoding["areaFill"];
      };
      dataFrameId: string;
      rows: Record<string, unknown>[];
      totalCount: number;
    }
  | {
      status: "unavailable";
      message: string;
      /** Which columns are held back and how to ask for them, for the agent. */
      withheld?: string;
    };

export interface ChartScope {
  principal: unknown;
  draftId?: string;
  signal?: AbortSignal;
}

export function unavailable(message: string): ChartSide {
  return { status: "unavailable", message };
}

/** Held back from the agent, and so from any view the agent can open. */
function held(withheld: string | undefined): ChartSide {
  return {
    status: "unavailable",
    message:
      "This chart uses columns that agents can't read yet. See it in DashFrame, or ask the agent to request a review of them.",
    ...(withheld ? { withheld } : {}),
  };
}

type FramePage = {
  status?: string;
  code?: string;
  message?: string;
  withheld?: string;
  schema?: { id: string; name: string; type: string; restricted?: true }[];
  rows?: Record<string, unknown>[];
  totalCount?: number;
};

/** The saved or drafted chart with the insight it draws. */
export async function readChart(
  app: ApplicationOperations,
  scope: ChartScope,
  id: string,
): Promise<{ chart: Visualization; insight: Insight | null } | null> {
  const chart = (await app.execute(
    "getVisualization",
    { id },
    scope,
  )) as Visualization | null;
  if (!chart) return null;
  const insight = (await app.execute(
    "getInsight",
    { id: chart.insightId },
    scope,
  )) as Insight | null;
  return { chart, insight };
}

function resolveChannel(
  value: string | undefined,
  insight: Insight,
  schema: NonNullable<FramePage["schema"]>,
): Channel | undefined {
  const parsed = parseEncoding(value);
  if (!parsed) return undefined;
  if (parsed.type === "metric") {
    const metric = insight.metrics.find(({ id }) => id === parsed.id);
    const column = metricIdToColumnAlias(parsed.id);
    if (!metric || !schema.some(({ id }) => id === column)) return undefined;
    return {
      column,
      label: getMetricDisplayLabel(metric),
      kind: "number",
      ...(metric.format ? { format: metric.format } : {}),
    };
  }
  const column = fieldIdToColumnAlias(parsed.id);
  const field = schema.find(({ id }) => id === column);
  if (!field) return undefined;
  const kind =
    field.type === "date" || field.type === "number" ? field.type : "category";
  return { column, label: field.name, kind };
}

/** The chart's columns, or nothing when one of them can't be read. */
function resolveChannels(
  { visualizationType }: Visualization,
  encoding: VisualizationEncoding,
  insight: Insight,
  schema: NonNullable<FramePage["schema"]>,
) {
  const channel = (value: string | undefined) =>
    resolveChannel(value, insight, schema);
  const sizeValue = visualizationType === "dot" ? encoding.size : undefined;
  const x = channel(encoding.x);
  const y = channel(encoding.y);
  const color = channel(encoding.color);
  const size = channel(sizeValue);
  // Dropping a color or size the chart has would draw a different chart.
  if (!x || !y || (encoding.color && !color) || (sizeValue && !size))
    return undefined;
  return { x, y, color, size };
}

/** Why a chart has too much to draw here, counted as DashFrame counts it. */
async function limitMessage(
  app: ApplicationOperations,
  { principal, signal }: ChartScope,
  { visualizationType }: Visualization,
  frame: { id: string; totalCount: number; x?: AxisInput; y?: AxisInput },
): Promise<string | undefined> {
  const { totalCount, x, y } = frame;
  const limit = CHART_MARK_LIMITS[visualizationType]?.limit ?? Infinity;
  // A stacked bar is one mark made of many rows, so rows alone don't decide.
  if (totalCount > limit && x && y) {
    const density = (await app.execute(
      "measureFrameDensity",
      { dataFrameId: frame.id, visualizationType, x, y, audience: "agent" },
      { principal, signal },
    )) as ChartDensity | undefined;
    if (density?.tooDense)
      return `This chart would draw ${density.count.toLocaleString("en-US")} ${density.mark}s, too many to read. DashFrame draws at most ${density.limit.toLocaleString("en-US")} for this chart type.`;
  }
  if (totalCount > MAX_ROWS)
    return `This chart has ${totalCount.toLocaleString("en-US")} points, too many to load in a chat. Open it in DashFrame.`;
  return undefined;
}

/**
 * An agent may show several charts at once, so a busy host means wait: there
 * is nobody at the view to retry until the call returns.
 */
async function fetchFrame(
  app: ApplicationOperations,
  { principal, signal }: ChartScope,
  input: ReturnType<typeof fetchInput>,
) {
  for (let attempt = 0; ; attempt++) {
    const frame = (await app.execute("fetchData", input, {
      principal,
      signal,
    })) as {
      status: string;
      code?: string;
      dataFrameId?: string;
      message?: string;
      leftOut?: true;
      withheld?: string;
    };
    if (frame.code !== "FETCH_BUSY" || attempt === BUSY_RETRIES) return frame;
    signal?.throwIfAborted();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, BUSY_WAIT_MS);
    });
  }
}

/** A column can be held back, or gone from the insight since it was charted. */
function missingColumn(isHeld: boolean, withheld?: string): ChartSide {
  return isHeld
    ? held(withheld)
    : unavailable(
        "This chart uses a field or metric that its insight no longer has. Fix the chart to show it.",
      );
}

/** The saved choices about how a chart looks, without the unset ones. */
function chartLook({
  seriesOrder,
  seriesColors,
  legend,
  areaFill,
}: VisualizationEncoding) {
  return {
    ...(seriesOrder ? { seriesOrder } : {}),
    ...(seriesColors ? { seriesColors } : {}),
    ...(legend ? { legend } : {}),
    ...(areaFill ? { areaFill } : {}),
  };
}

/** Loads one chart, or says in words a person can act on why it can't. */
export async function loadChart(
  app: ApplicationOperations,
  readFrame: McpTool["execute"],
  scope: ChartScope,
  { chart, insight }: { chart: Visualization; insight: Insight | null },
): Promise<ChartSide> {
  if (!insight || !chart.encoding?.x || !chart.encoding.y)
    return unavailable("This chart isn't set up yet.");
  if (!DRAWN_TYPES.has(chart.visualizationType)) {
    const type = CHART_TYPE_METADATA[chart.visualizationType]?.displayName;
    return unavailable(
      `${type ?? "This type of"} charts can only be drawn in DashFrame.`,
    );
  }
  const encoding = dashboardEncoding(chart.encoding, insight, chart);
  const presentation = buildChartPresentation(
    insight,
    encoding,
    chart.visualizationType,
  );
  if (!presentation && (encoding.xTransform || encoding.yTransform))
    return unavailable(
      "This chart groups dates without a metric, which can only be drawn in DashFrame.",
    );
  // The source is always the published one, so no draft goes along.
  const frame = await fetchFrame(app, scope, fetchInput(insight, presentation));
  if (frame.status !== "ready" || !frame.dataFrameId)
    return unavailable(frame.message ?? "This chart's data can't be read now.");
  // Rows computed without a held column are not the rows this chart draws.
  if (frame.leftOut) return held(frame.withheld);
  const read = await readFrame({
    dataFrameId: frame.dataFrameId,
    limit: FIRST_ROWS,
  });
  const page = (read.structuredContent ?? {}) as FramePage;
  if (page.code === "FRAME_RESTRICTED") return held(page.message);
  if (page.status !== "ready" || !page.schema || !page.rows)
    return unavailable(page.message ?? "This chart's data can't be read now.");
  const { rows, totalCount = rows.length } = page;
  // A held column keeps its name in the schema, but the rows leave it out.
  const schema = page.schema.filter(({ restricted }) => !restricted);
  const channels = resolveChannels(chart, encoding, insight, schema);
  if (!channels)
    return missingColumn(
      !!resolveChannels(chart, encoding, insight, page.schema),
      page.withheld,
    );
  const tooMany = await limitMessage(app, scope, chart, {
    id: frame.dataFrameId,
    totalCount,
    x: axisInput(encoding, "x", Boolean(presentation)),
    y: axisInput(encoding, "y", Boolean(presentation)),
  });
  if (tooMany) return unavailable(tooMany);
  const { x, y, color, size } = channels;
  const drawn = new Set(
    [x, y, color, size].flatMap((used) => (used ? [used.column] : [])),
  );
  return {
    status: "ready",
    chart: {
      name: chart.name,
      type: chart.visualizationType,
      x,
      y,
      ...(color ? { color } : {}),
      ...(size ? { size } : {}),
      ...chartLook(encoding),
    },
    dataFrameId: frame.dataFrameId,
    rows: rows.map((row) =>
      Object.fromEntries(Object.entries(row).filter(([key]) => drawn.has(key))),
    ),
    totalCount,
  };
}
