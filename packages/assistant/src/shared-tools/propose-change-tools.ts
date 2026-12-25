/** Tools that change an Insight or a chart the project already has. */
import {
  CHART_APPEARANCE,
  CHART_APPEARANCE_KEYS,
  cmd,
  validateVisualizationEncoding,
  type Command,
  type Field,
  type Insight,
  type InsightFilter,
  type InsightMetric,
  type UUID,
  type Visualization,
  type VisualizationEncoding,
  type VisualizationType,
} from "@dashframe/types";
import type { SharedTool, SharedToolPort } from "./contract.js";
import { GROUP_DATES_SCHEMA, groupChartDates } from "./dates.js";
import {
  inputRecord,
  optionalDraftId,
  optionalString,
  parseFilters,
  parseMetrics,
  parseSorts,
  requiredStringArray,
  stringValue,
} from "./input.js";
import {
  assertChartOutput,
  assertSelectable,
  insightAvailableFields,
  insightOutputFields,
  resolveColumns,
} from "./insight-fields.js";
import {
  CHANNEL_PROPERTIES,
  CHANNELS,
  CHART_TYPES,
  DRAFT_PROPERTIES,
  FILTERS_SCHEMA,
  METRIC_PROPERTIES,
  parseEncoding,
  proposal,
  proposalOutput,
  SORT_SCHEMA,
  stage,
  withWarnings,
} from "./propose-tools.js";

const CHANGES_EXISTING = {
  readOnlyHint: false,
  // The summary names the Insight or chart.
  untrustedContentHint: true,
} as const;

/** `{ id }` keeps a metric as it is, so charts that use it keep working. */
function nextMetrics(
  value: unknown,
  insight: Insight,
  fields: readonly Field[],
): InsightMetric[] {
  if (!Array.isArray(value) || value.length > 20)
    throw new Error("metrics must be an array of at most 20 metrics.");
  return value.flatMap((candidate) => {
    const metric = inputRecord(candidate);
    if (metric.id === undefined)
      return parseMetrics([metric], insight.source.sourceId, fields);
    const kept = insight.metrics?.find(({ id }) => id === metric.id);
    if (!kept) throw new Error("metrics keeps an id this Insight lacks.");
    if (Object.keys(metric).length > 1)
      throw new Error(
        "A metric with an id is kept as it is. To change one, leave the id out and describe the new metric.",
      );
    return [kept];
  });
}

/** Keeps a filter's identity when only its value changed. */
function nextFilters(
  value: unknown,
  current: readonly InsightFilter[],
  columns: readonly Field[],
): InsightFilter[] {
  const unused = [...current];
  const filters = resolveColumns("filters", parseFilters(value), columns);
  return filters.map((filter) => {
    const index = unused.findIndex(
      ({ field, operator }) =>
        field === filter.field && operator === filter.operator,
    );
    if (index < 0) return filter;
    const [match] = unused.splice(index, 1);
    return match?.id ? { ...filter, id: match.id } : filter;
  });
}

/** Charts that would lose a column or metric they show. */
function brokenCharts(
  charts: readonly Visualization[],
  insightId: UUID,
  outputIds: ReadonlySet<string>,
): string[] {
  return charts
    .filter(
      (chart) =>
        chart.insightId === insightId &&
        CHANNELS.some((channel) => {
          const id = /^(?:field|metric):(.+)$/.exec(
            chart.encoding?.[channel] ?? "",
          )?.[1];
          return id !== undefined && !outputIds.has(id);
        }),
    )
    .map(
      ({ id, name }) =>
        `Chart “${name}” (${id}) uses a field or metric this removes. Fix it with propose_chart_change in this draft.`,
    );
}

async function projectAsDrafted(port: SharedToolPort, draftId?: string) {
  const [insights, tables, charts] = await Promise.all([
    port.list("insights", draftId),
    port.list("dataTables", draftId),
    port.list("visualizations", draftId),
  ]);
  return { insights, tables, charts };
}

const proposeInsightChange: SharedTool = {
  name: "propose_insight_change",
  title: "Propose insight change",
  description:
    "Stage a change to an existing Insight as a draft for human review: its name, fields, metrics, filters, or sort. Each part you give replaces that whole part, so include what should stay; parts you leave out do not change. Every chart on the Insight shows the change once a person publishes it. Prefer this over propose_insight when the person asks to adjust what they already have.",
  inputSchema: {
    type: "object",
    properties: {
      insightId: { type: "string" },
      name: { type: "string", minLength: 1, maxLength: 120 },
      selectedFieldIds: {
        type: "array",
        items: { type: "string" },
        maxItems: 100,
      },
      metrics: {
        type: "array",
        maxItems: 20,
        description:
          "The Insight's full list of metrics after the change. Give { id } alone to keep one it already has, or name, aggregation, and fieldId for a new one.",
        items: {
          type: "object",
          properties: {
            id: { type: "string", description: "An existing metric to keep." },
            ...METRIC_PROPERTIES,
          },
          additionalProperties: false,
        },
      },
      filters: FILTERS_SCHEMA,
      sort: SORT_SCHEMA,
      ...DRAFT_PROPERTIES,
    },
    required: ["insightId"],
    additionalProperties: false,
  },
  outputSchema: proposalOutput(
    {
      insightId: { type: "string" },
      metrics: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            name: { type: "string" },
            encoding: { type: "string" },
          },
          required: ["id", "name", "encoding"],
        },
      },
    },
    ["insightId", "metrics"],
  ),
  annotations: CHANGES_EXISTING,
  async run(port, rawInput) {
    const input = inputRecord(rawInput);
    const id = stringValue(input, "insightId") as UUID;
    const { insights, tables, charts } = await projectAsDrafted(
      port,
      optionalDraftId(input),
    );
    const insight = insights.find((candidate) => candidate.id === id);
    if (!insight) throw new Error("Insight not found.");
    const fields = insightAvailableFields(insight, tables, insights).filter(
      (field) => !field.name.startsWith("_"),
    );
    const commands: Command[] = [];
    const changed: string[] = [];
    const next = { ...insight };

    const name = optionalString(input, "name", 120);
    if (name !== undefined) {
      commands.push(cmd("RenameNode", { id, name }));
      changed.push("name");
    }
    // Each command is checked against the sort of that moment, so an old sort
    // must not outlive the field it uses.
    if (
      input.sort !== undefined &&
      insight.sorts?.length &&
      (input.metrics !== undefined || input.selectedFieldIds !== undefined)
    )
      commands.push(cmd("SetInsightSort", { id, sorts: [] }));
    // Metrics go before the filters and sort that may rely on them.
    if (input.metrics !== undefined) {
      next.metrics = nextMetrics(input.metrics, insight, fields);
      commands.push(cmd("SetInsightMetrics", { id, metrics: next.metrics }));
      changed.push("metrics");
    }
    if (input.selectedFieldIds !== undefined) {
      const fieldIds = requiredStringArray(input, "selectedFieldIds") as UUID[];
      assertSelectable(fieldIds, fields);
      next.selectedFields = fieldIds;
      commands.push(cmd("SelectFields", { id, fieldIds }));
      changed.push("fields");
    }
    const output = insightOutputFields(next, tables, insights);
    const outputIds = new Set<string>(output.map((field) => field.id));
    const metricColumns = output.filter((column) =>
      next.metrics?.some((metric) => metric.id === column.id),
    );
    if (input.filters !== undefined) {
      const filters = nextFilters(input.filters, insight.filters ?? [], [
        ...fields,
        ...metricColumns,
      ]);
      commands.push(cmd("SetInsightFilter", { id, filters }));
      changed.push("filters");
    }
    if (input.sort !== undefined) {
      const sorts = resolveColumns("sort", parseSorts(input.sort), [
        ...fields.filter((field) => outputIds.has(field.id)),
        ...metricColumns,
      ]);
      commands.push(cmd("SetInsightSort", { id, sorts }));
      changed.push("sort");
    }
    if (!commands.length)
      throw new Error(
        "Give at least one of name, selectedFieldIds, metrics, filters, or sort.",
      );
    const staged = await stage(port, input, commands);
    return proposal(
      withWarnings(staged, brokenCharts(charts, id, outputIds)),
      `Change the ${changed.join(", ")} of “${insight.name}”.`,
      {
        insightId: id,
        metrics: (next.metrics ?? []).map((metric) => ({
          id: metric.id,
          name: metric.name,
          encoding: `metric:${metric.id}`,
        })),
      },
    );
  },
};

/** What a channel's old field leaves behind that would misread the new one. */
const CHANNEL_SETTINGS: Record<
  (typeof CHANNELS)[number],
  readonly (keyof VisualizationEncoding)[]
> = {
  x: ["xType", "xTransform"],
  y: ["yType", "yTransform"],
  color: ["seriesColors", "seriesOrder"],
  size: [],
};

function mergeEncoding(
  current: VisualizationEncoding,
  changes: Record<string, unknown>,
): VisualizationEncoding {
  const next: VisualizationEncoding = { ...current };
  for (const channel of CHANNELS) {
    const reference = changes[channel];
    if (reference === undefined || reference === current[channel]) continue;
    for (const setting of CHANNEL_SETTINGS[channel]) delete next[setting];
    if (reference === "") delete next[channel];
    else next[channel] = reference as VisualizationEncoding["x"];
  }
  return next;
}

const APPEARANCE_SCHEMA = {
  type: "object",
  description:
    "How the chart is drawn. The defaults pick what reads well, so set these only when the person asks. valueLabels: numbers on bars. legend: auto names lines at their ends when the names fit. areaFill: soft is a light fill under a strong edge.",
  properties: Object.fromEntries(
    CHART_APPEARANCE_KEYS.map((key) => [
      key,
      { type: "string", enum: CHART_APPEARANCE[key] },
    ]),
  ),
  additionalProperties: false,
} as const;

function parseChartType(value: unknown): VisualizationType {
  const known = CHART_TYPES.find((type) => type === value);
  if (!known) throw new Error("Unsupported chartType.");
  return known;
}

/** Checked with the rest of the encoding when the draft is written. */
function parseAppearance(value: unknown): Partial<VisualizationEncoding> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("appearance must be an object.");
  const unknown = Object.keys(value).find(
    (key) => !CHART_APPEARANCE_KEYS.some((known) => known === key),
  );
  if (unknown !== undefined)
    throw new Error(`appearance has no setting “${unknown}”.`);
  const problem = validateVisualizationEncoding(value);
  if (problem) throw new Error(problem.replace("encoding.", "appearance."));
  return value;
}

const proposeChartChange: SharedTool = {
  name: "propose_chart_change",
  title: "Propose chart change",
  description:
    "Stage a change to an existing chart as a draft for human review: its name, chart type, what its channels show, how it groups dates, or how it looks. Channels you leave out do not change. Every dashboard with this chart shows the change once a person publishes it. To change the data behind it, use propose_insight_change.",
  inputSchema: {
    type: "object",
    properties: {
      visualizationId: { type: "string" },
      name: { type: "string", minLength: 1, maxLength: 120 },
      chartType: { type: "string", enum: CHART_TYPES },
      encoding: {
        type: "object",
        description:
          "Only the channels to change. barY, line, and areaY need a metric on y; barX needs one on x.",
        properties: CHANNEL_PROPERTIES,
        additionalProperties: false,
      },
      groupDates: GROUP_DATES_SCHEMA,
      appearance: APPEARANCE_SCHEMA,
      ...DRAFT_PROPERTIES,
    },
    required: ["visualizationId"],
    additionalProperties: false,
  },
  outputSchema: proposalOutput({ visualizationId: { type: "string" } }, [
    "visualizationId",
  ]),
  annotations: CHANGES_EXISTING,
  async run(port, rawInput) {
    const input = inputRecord(rawInput);
    const id = stringValue(input, "visualizationId") as UUID;
    const { insights, tables, charts } = await projectAsDrafted(
      port,
      optionalDraftId(input),
    );
    const chart = charts.find((candidate) => candidate.id === id);
    if (!chart) throw new Error("Visualization not found.");
    const commands: Command[] = [];
    const changed: string[] = [];

    const name = optionalString(input, "name", 120);
    if (name !== undefined) {
      commands.push(cmd("RenameNode", { id, name }));
      changed.push("name");
    }
    let chartType = chart.visualizationType;
    if (input.chartType !== undefined) {
      chartType = parseChartType(input.chartType);
      commands.push(cmd("SetChartType", { id, visualizationType: chartType }));
      changed.push("chart type");
    }
    let encoding = chart.encoding ?? {};
    if (input.encoding !== undefined) {
      encoding = mergeEncoding(encoding, parseEncoding(input.encoding));
      changed.push("channels");
    }
    if (input.groupDates !== undefined) changed.push("date grouping");
    if (input.appearance !== undefined) {
      encoding = { ...encoding, ...parseAppearance(input.appearance) };
      changed.push("appearance");
    }
    if (!changed.length)
      throw new Error(
        "Give at least one of name, chartType, encoding, groupDates, or appearance.",
      );
    let warnings: string[] = [];
    // A new name alone needs no Insight to check it against.
    if (changed.some((part) => part !== "name")) {
      const insight = insights.find(
        (candidate) => candidate.id === chart.insightId,
      );
      if (!insight) throw new Error("This chart's Insight is gone.");
      assertChartOutput({ ...encoding }, chartType, insight, tables, insights);
      if (input.encoding !== undefined || input.groupDates !== undefined) {
        ({ encoding, warnings } = groupChartDates(
          encoding,
          input.groupDates,
          insightOutputFields(insight, tables, insights),
        ));
      }
      if (changed.some((part) => part !== "name" && part !== "chart type"))
        commands.push(cmd("SetChartEncoding", { id, encoding }));
    }
    return proposal(
      withWarnings(await stage(port, input, commands), warnings),
      `Change the ${changed.join(", ")} of chart “${chart.name}”.`,
      { visualizationId: id },
    );
  },
};

export const PROPOSE_CHANGE_TOOLS: readonly SharedTool[] = [
  proposeInsightChange,
  proposeChartChange,
];
