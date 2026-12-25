import {
  AGGREGATIONS,
  cmd,
  isEncodingValue,
  validateVisualizationEncoding,
  type Command,
  type DashboardItem,
  type DataTable,
  type Insight,
  type UUID,
  type VisualizationEncoding,
  type VisualizationType,
} from "@dashframe/types";
import type { SharedTool, SharedToolPort, StagedDraft } from "./contract.js";
import { GROUP_DATES_SCHEMA, groupChartDates } from "./dates.js";
import {
  boundedInteger,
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
  insightOutputFields,
  resolveColumns,
} from "./insight-fields.js";

export const CHART_TYPES: VisualizationType[] = [
  "barY",
  "barX",
  "line",
  "areaY",
  "dot",
  "hexbin",
  "heatmap",
  "raster",
];
const GRID_COLUMNS = 12;
const MAX_NOTE_LENGTH = 20_000;

/** Every propose tool can continue a draft and say what the draft is for. */
export const DRAFT_PROPERTIES = {
  draftId: {
    type: "string",
    description:
      "Existing draft id to append this proposal to. Pass the draftId an earlier proposal returned to keep related changes in one draft.",
  },
  intent: {
    type: "string",
    minLength: 1,
    maxLength: 300,
    description:
      "What the whole draft is for, in one plain sentence to the person who reviews it. It titles the draft, so set it when you open one; a later value replaces it.",
  },
} as const;

/** The fields every propose tool returns, plus the ids it created. */
export function proposalOutput(
  ids: Record<string, unknown>,
  required: string[],
) {
  return {
    type: "object",
    properties: {
      draftId: { type: "string" },
      status: { type: "string", enum: ["draft"] },
      summary: { type: "string" },
      reviewUrl: {
        type: "string",
        description: "Give this to the person who will review the draft.",
      },
      warnings: {
        type: "array",
        items: { type: "string" },
        description:
          "Problems a person would see in the saved draft. Fix them before handing it over.",
      },
      ...ids,
    },
    required: ["draftId", "status", "summary", ...required],
  };
}

const STAGES_DRAFT = {
  readOnlyHint: false,
  untrustedContentHint: false,
} as const;

export function stage(
  port: SharedToolPort,
  input: Record<string, unknown>,
  commands: readonly Command[],
): Promise<StagedDraft> {
  const draftId = optionalDraftId(input);
  const intent = optionalString(input, "intent", 300);
  return port.stageDraft({
    commands,
    ...(draftId === undefined ? {} : { draftId }),
    ...(intent === undefined ? {} : { intent }),
  });
}

export function withWarnings(
  staged: StagedDraft,
  warnings: readonly string[],
): StagedDraft {
  return { ...staged, warnings: [...(staged.warnings ?? []), ...warnings] };
}

export function proposal(
  staged: StagedDraft,
  summary: string,
  ids: Record<string, unknown>,
) {
  return {
    draftId: staged.draftId,
    status: "draft" as const,
    ...ids,
    summary,
    ...(staged.reviewUrl ? { reviewUrl: staged.reviewUrl } : {}),
    ...(staged.warnings?.length ? { warnings: [...staged.warnings] } : {}),
  };
}

/** Shared by the tools that create an Insight and that change one. */
export const METRIC_PROPERTIES = {
  name: { type: "string", minLength: 1, maxLength: 120 },
  aggregation: { type: "string", enum: AGGREGATIONS },
  fieldId: {
    type: "string",
    description:
      "Source column id from describe_table. Required except for count, which counts rows and must omit fieldId. sum and avg require a number field.",
  },
} as const;
const COLUMN_REFERENCE =
  "Field id, or its sourceName from describe_table. To use a metric the Insight already has, give the metric's id.";

export const FILTERS_SCHEMA = {
  description:
    "Grouped dimension filters apply before aggregation. A filter on a metric's source column applies to its aggregate unless that column is also a selected dimension. To filter rows before aggregating that same column, first propose a filtered Insight without metrics, then aggregate it in a second Insight.",
  type: "array",
  maxItems: 20,
  items: {
    type: "object",
    properties: {
      field: { type: "string", description: COLUMN_REFERENCE },
      operator: {
        type: "string",
        enum: [
          "eq",
          "ne",
          "gt",
          "gte",
          "lt",
          "lte",
          "contains",
          "in",
          "between",
        ],
      },
      value: {
        description:
          "between requires an object { low, high }, not an array; contains requires a string. in accepts an array of values or one scalar. eq and ne accept null for null comparisons.",
      },
    },
    allOf: [
      {
        if: { properties: { operator: { const: "between" } } },
        // oxlint-disable-next-line unicorn/no-thenable -- JSON Schema `if`/`then` keyword, not a thenable
        then: {
          properties: {
            value: {
              type: "object",
              properties: { low: {}, high: {} },
              required: ["low", "high"],
            },
          },
        },
      },
      {
        if: { properties: { operator: { const: "contains" } } },
        // oxlint-disable-next-line unicorn/no-thenable -- JSON Schema `if`/`then` keyword, not a thenable
        then: { properties: { value: { type: "string" } } },
      },
    ],
    required: ["field", "operator", "value"],
    additionalProperties: false,
  },
};
export const SORT_SCHEMA = {
  type: "array",
  maxItems: 3,
  items: {
    type: "object",
    properties: {
      field: { type: "string", description: COLUMN_REFERENCE },
      direction: { type: "string", enum: ["asc", "desc"] },
    },
    required: ["field", "direction"],
    additionalProperties: false,
  },
};

const proposeInsight: SharedTool = {
  name: "propose_insight",
  title: "Propose insight",
  description:
    "Stage a new Insight as a draft for human review. Optional metrics aggregate source fields; selectedFieldIds become the group-by dimensions when metrics are present. Never changes the published project.",
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string", minLength: 1, maxLength: 120 },
      sourceType: { type: "string", enum: ["dataTable", "insight"] },
      sourceId: {
        type: "string",
        description:
          "Data table id from list_data_sources, or an Insight id to build on.",
      },
      selectedFieldIds: {
        type: "array",
        items: { type: "string" },
        maxItems: 100,
      },
      metrics: {
        type: "array",
        maxItems: 20,
        description:
          "Optional aggregations. With metrics, selectedFieldIds are group-by dimensions; an empty selection aggregates all rows. Returns stable metric ids and encoding references for propose_chart.",
        items: {
          type: "object",
          properties: METRIC_PROPERTIES,
          required: ["name", "aggregation"],
          additionalProperties: false,
        },
      },
      filters: FILTERS_SCHEMA,
      sort: SORT_SCHEMA,
      ...DRAFT_PROPERTIES,
    },
    required: ["name", "sourceType", "sourceId", "selectedFieldIds"],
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
            aggregation: { type: "string" },
            encoding: {
              type: "string",
              description: "Use this reference in propose_chart.",
            },
          },
          required: ["id", "name", "aggregation", "encoding"],
        },
      },
    },
    ["insightId", "metrics"],
  ),
  annotations: STAGES_DRAFT,
  async run(port, rawInput) {
    const input = inputRecord(rawInput);
    const name = stringValue(input, "name");
    const sourceId = stringValue(input, "sourceId") as UUID;
    if (input.sourceType !== "dataTable" && input.sourceType !== "insight")
      throw new Error("sourceType must be dataTable or insight.");
    const draftId = optionalDraftId(input);
    // An Insight source needs the tables behind it to work out its columns.
    const [tables, insights] = await Promise.all([
      port.list("dataTables", draftId),
      input.sourceType === "insight" ? port.list("insights", draftId) : [],
    ]);
    const source =
      input.sourceType === "dataTable"
        ? tables.find((table) => table.id === sourceId)
        : insights.find((insight) => insight.id === sourceId);
    if (!source) throw new Error("Insight source not found.");
    const selectedFieldIds = requiredStringArray(
      input,
      "selectedFieldIds",
    ) as UUID[];
    const sourceFields = (
      input.sourceType === "dataTable"
        ? (source as DataTable).fields
        : insightOutputFields(source as Insight, tables, insights)
    ).filter((field) => !field.name.startsWith("_"));
    assertSelectable(selectedFieldIds, sourceFields);
    const metrics = parseMetrics(input.metrics, sourceId, sourceFields);
    const resultFields = sourceFields.filter((field) =>
      selectedFieldIds.length
        ? selectedFieldIds.includes(field.id)
        : metrics.length === 0,
    );
    const filters = resolveColumns(
      "filters",
      parseFilters(input.filters),
      sourceFields,
    );
    const sorts = resolveColumns("sort", parseSorts(input.sort), resultFields);
    const id = crypto.randomUUID() as UUID;
    const commands: Command[] = [
      cmd("CreateInsight", {
        id,
        name,
        source: { sourceType: input.sourceType, sourceId },
        selectedFields: selectedFieldIds,
        metrics,
      }),
    ];
    if (filters.length) commands.push(cmd("SetInsightFilter", { id, filters }));
    if (sorts.length) commands.push(cmd("SetInsightSort", { id, sorts }));
    const staged = await stage(port, input, commands);
    return proposal(
      staged,
      `Create “${name}” from ${input.sourceType} ${sourceId} with ${selectedFieldIds.length} fields, ${metrics.length} metrics, ${filters.length} filters, and ${sorts.length} sort keys.`,
      {
        insightId: id,
        metrics: metrics.map((metric) => ({
          id: metric.id,
          name: metric.name,
          aggregation: metric.aggregation,
          encoding: `metric:${metric.id}`,
        })),
      },
    );
  },
};

export const CHANNELS = ["x", "y", "color", "size"] as const;
export const CHANNEL_PROPERTIES = Object.fromEntries(
  CHANNELS.map((channel) => [
    channel,
    {
      type: "string",
      description:
        "A field:<id> or metric:<id> reference; an empty string clears the channel.",
    },
  ]),
);

/** The encoding a tool was given, refused when a channel names a column. */
export function parseEncoding(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("encoding must be an object.");
  const problem = validateVisualizationEncoding(value);
  if (problem) throw new Error(problem);
  const encoding = value as Record<string, unknown>;
  for (const channel of CHANNELS) {
    const reference = encoding[channel];
    if (
      reference !== undefined &&
      reference !== "" &&
      !isEncodingValue(reference)
    )
      throw new Error(
        `encoding.${channel} must use field:<id> or metric:<id>, not a column name.`,
      );
  }
  return encoding;
}

const proposeChart: SharedTool = {
  name: "propose_chart",
  title: "Propose chart",
  description:
    "Stage a visualization on an existing Insight as a draft for human review.",
  inputSchema: {
    type: "object",
    properties: {
      insightId: {
        type: "string",
        description: "Insight id, for example from propose_insight.",
      },
      name: { type: "string", minLength: 1, maxLength: 120 },
      chartType: { type: "string", enum: CHART_TYPES },
      encoding: {
        type: "object",
        description:
          "Chart channels use stable field:<id> or metric:<id> references, never column names. Use selected column ids from describe_table and metric references returned by propose_insight. barY requires a metric on y; barX requires a metric on x; line and areaY require a metric on y. Example barY: {x: 'field:<region-column-id>', y: 'metric:<sum-revenue-metric-id>'}. Supply draftId when the Insight is staged in that draft.",
        properties: CHANNEL_PROPERTIES,
      },
      groupDates: GROUP_DATES_SCHEMA,
      ...DRAFT_PROPERTIES,
    },
    required: ["insightId", "name", "chartType", "encoding"],
    additionalProperties: false,
  },
  outputSchema: proposalOutput({ visualizationId: { type: "string" } }, [
    "visualizationId",
  ]),
  annotations: STAGES_DRAFT,
  async run(port, rawInput) {
    const input = inputRecord(rawInput);
    const draftId = optionalDraftId(input);
    const insightId = stringValue(input, "insightId") as UUID;
    const name = stringValue(input, "name");
    if (!CHART_TYPES.includes(input.chartType as VisualizationType))
      throw new Error("Unsupported chartType.");
    const encoding = parseEncoding(input.encoding);
    const [insights, tables] = await Promise.all([
      port.list("insights", draftId),
      port.list("dataTables", draftId),
    ]);
    const insight = insights.find((item) => item.id === insightId);
    if (!insight) throw new Error("Insight not found.");
    assertChartOutput(
      encoding,
      input.chartType as VisualizationType,
      insight,
      tables,
      insights,
    );
    const grouped = groupChartDates(
      encoding as VisualizationEncoding,
      input.groupDates,
      insightOutputFields(insight, tables, insights),
    );
    const id = crypto.randomUUID() as UUID;
    const staged = await stage(port, input, [
      cmd("CreateVisualization", {
        id,
        name,
        insightId,
        visualizationType: input.chartType as VisualizationType,
        encoding: grouped.encoding,
        spec: {},
      }),
    ]);
    return proposal(
      withWarnings(staged, grouped.warnings),
      `Create a ${input.chartType} chart named “${name}” on Insight ${insightId}.`,
      { visualizationId: id },
    );
  },
};

const WIDGET_SIZE = {
  width: { type: "integer", minimum: 2, maximum: 12, default: 6 },
  height: { type: "integer", minimum: 2, maximum: 12, default: 6 },
} as const;
const WIDGET_CONTENT = {
  visualizationId: {
    type: "string",
    description:
      "Chart to show, for example from propose_chart. Give this or note, not both.",
  },
  note: {
    type: "string",
    minLength: 1,
    maxLength: MAX_NOTE_LENGTH,
    description:
      "Markdown text to show instead of a chart. State only what the data shows.",
  },
} as const;

/** A chart or a note, sized but not yet placed on the grid. */
function widgetContent(input: Record<string, unknown>, chartIds: Set<string>) {
  const note = optionalString(input, "note", MAX_NOTE_LENGTH);
  if ((note === undefined) === (input.visualizationId === undefined))
    throw new Error("Give either visualizationId or note, not both.");
  const size = {
    id: crypto.randomUUID() as UUID,
    width: boundedInteger(input.width, 6, 2, GRID_COLUMNS, "width"),
    height: boundedInteger(input.height, 6, 2, 12, "height"),
  };
  if (note !== undefined)
    return { ...size, type: "markdown" as const, content: note };
  const visualizationId = stringValue(input, "visualizationId") as UUID;
  if (!chartIds.has(visualizationId))
    throw new Error("Visualization not found.");
  return { ...size, type: "visualization" as const, visualizationId };
}

function bottomOf(items: readonly DashboardItem[]): number {
  return items.reduce(
    (bottom, item) => Math.max(bottom, item.y + item.height),
    0,
  );
}

async function chartIdsIn(port: SharedToolPort, draftId: string | undefined) {
  return new Set<string>(
    (await port.list("visualizations", draftId)).map(({ id }) => id),
  );
}

const addToDashboard: SharedTool = {
  name: "add_to_dashboard",
  title: "Add to dashboard",
  description:
    "Stage adding an existing visualization or a text note to a dashboard as a draft for human review. Supply draftId when the chart or the dashboard is staged in that draft. Use propose_dashboard for a new dashboard.",
  inputSchema: {
    type: "object",
    properties: {
      dashboardId: { type: "string" },
      ...WIDGET_CONTENT,
      ...WIDGET_SIZE,
      ...DRAFT_PROPERTIES,
    },
    required: ["dashboardId"],
    additionalProperties: false,
  },
  outputSchema: proposalOutput(
    {
      dashboardId: { type: "string" },
      visualizationId: { type: "string" },
      widgetId: { type: "string" },
    },
    ["dashboardId", "widgetId"],
  ),
  // The summary names the dashboard.
  annotations: { readOnlyHint: false, untrustedContentHint: true },
  async run(port, rawInput) {
    const input = inputRecord(rawInput);
    const draftId = optionalDraftId(input);
    const dashboardId = stringValue(input, "dashboardId") as UUID;
    const dashboard = (await port.list("dashboards", draftId)).find(
      (item) => item.id === dashboardId,
    );
    if (!dashboard) throw new Error("Dashboard not found.");
    const widget = widgetContent(
      input,
      input.visualizationId === undefined
        ? new Set()
        : await chartIdsIn(port, draftId),
    );
    const staged = await stage(port, input, [
      cmd("AddDashboardItem", {
        dashboardId,
        item: { ...widget, x: 0, y: bottomOf(dashboard.items) },
      }),
    ]);
    const isNote = widget.type === "markdown";
    const added = isNote ? "a note" : `visualization ${widget.visualizationId}`;
    return proposal(
      staged,
      `Add ${added} to “${dashboard.name}” as widget ${widget.id}.`,
      {
        dashboardId,
        ...(isNote ? {} : { visualizationId: widget.visualizationId }),
        widgetId: widget.id,
      },
    );
  },
};

const proposeDashboard: SharedTool = {
  name: "propose_dashboard",
  title: "Propose dashboard",
  description:
    "Stage a new dashboard with its charts and notes as a draft for human review. Items fill a 12-column grid from left to right in the order given. Supply draftId when the charts are staged in that draft.",
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string", minLength: 1, maxLength: 120 },
      description: { type: "string", minLength: 1, maxLength: 1000 },
      items: {
        type: "array",
        maxItems: 30,
        items: {
          type: "object",
          properties: { ...WIDGET_CONTENT, ...WIDGET_SIZE },
          additionalProperties: false,
        },
      },
      ...DRAFT_PROPERTIES,
    },
    required: ["name", "items"],
    additionalProperties: false,
  },
  outputSchema: proposalOutput(
    {
      dashboardId: { type: "string" },
      widgetIds: { type: "array", items: { type: "string" } },
    },
    ["dashboardId", "widgetIds"],
  ),
  annotations: STAGES_DRAFT,
  async run(port, rawInput) {
    const input = inputRecord(rawInput);
    const name = stringValue(input, "name");
    const description = optionalString(input, "description", 1000);
    if (!Array.isArray(input.items) || input.items.length > 30)
      throw new Error("items must be an array of at most 30 items.");
    const chartIds = await chartIdsIn(port, optionalDraftId(input));
    const dashboardId = crypto.randomUUID() as UUID;
    let x = 0;
    let y = 0;
    let rowHeight = 0;
    const widgets = input.items.map((candidate) => {
      const widget = widgetContent(inputRecord(candidate), chartIds);
      if (x + widget.width > GRID_COLUMNS) {
        x = 0;
        y += rowHeight;
        rowHeight = 0;
      }
      const placed = { ...widget, x, y };
      x += widget.width;
      rowHeight = Math.max(rowHeight, widget.height);
      return placed;
    });
    const staged = await stage(port, input, [
      cmd("CreateDashboard", {
        id: dashboardId,
        name,
        ...(description === undefined ? {} : { description }),
      }),
      ...widgets.map((item) => cmd("AddDashboardItem", { dashboardId, item })),
    ]);
    return proposal(
      staged,
      `Create dashboard “${name}” with ${widgets.length} items.`,
      { dashboardId, widgetIds: widgets.map(({ id }) => id) },
    );
  },
};

export const PROPOSE_TOOLS: readonly SharedTool[] = [
  proposeInsight,
  proposeChart,
  addToDashboard,
  proposeDashboard,
];
