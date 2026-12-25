/**
 * Tools whose results a chat client can show as an MCP App: a chart, and a
 * draft waiting for a person. Both only read. The view acts through the same
 * tools and credential as the agent, so the server can't tell a person's click
 * from the agent's call; that is why publishing is a link into DashFrame and
 * never a button here.
 */
import { Type, validateToolArgs, type TSchema } from "@dashframe/assistant";
import type {
  Insight,
  PreviewDiff,
  PreviewDirectNode,
  Visualization,
} from "@dashframe/types";
import { isPrincipal } from "@wystack/identity";
import type { ApplicationOperations } from "../host/application";

import { createAssistantReadHost } from "../assistant-read-host";
import { CHART_APP_URI, DRAFT_APP_URI } from "./chart-app";
import {
  loadChart,
  readChart,
  unavailable,
  type ChartScope,
  type ChartSide,
} from "./chart-data";
import type { McpRequestContext } from "./route";
import type { McpTool } from "./tools";

const CLOSED = { additionalProperties: false } as const;
/** Each chart is up to two queries, and the host runs few at a time. */
const MAX_DRAFT_CHARTS = 4;
/** Later charts say they were not loaded rather than hold back the answer. */
const DRAFT_BUDGET_MS = 25_000;

interface DraftListing {
  draftId: string;
  title: string | null;
}

interface DraftDetail {
  feedback: { message: string; reply: string | null }[];
}

interface NoteChange {
  dashboard: string;
  before?: string;
  after?: string;
}

interface ChartChange {
  name: string;
  change: "create" | "update" | "delete";
  before?: ChartSide;
  after?: ChartSide;
}

function checkedArgs(schema: TSchema, args: unknown): Record<string, unknown> {
  const checked = validateToolArgs(schema, args);
  if (!checked.ok) throw new Error(checked.error.message);
  return checked.value as Record<string, unknown>;
}

function viewMeta(uri: string, invoking: string, invoked: string) {
  return {
    ui: { resourceUri: uri, visibility: ["model", "app"] },
    "openai/outputTemplate": uri,
    "openai/widgetAccessible": true,
    "openai/toolInvocation/invoking": invoking,
    "openai/toolInvocation/invoked": invoked,
  };
}

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/** `{ status: "ready", ... }` or `{ status: "unavailable", message }`. */
const chartSideProperties = {
  status: Type.Union([Type.Literal("ready"), Type.Literal("unavailable")]),
  message: Type.Optional(Type.String()),
  withheld: Type.Optional(Type.String()),
  chart: Type.Optional(Type.Any()),
  dataFrameId: Type.Optional(Type.String()),
  rows: Type.Optional(Type.Array(Type.Record(Type.String(), Type.Any()))),
  totalCount: Type.Optional(Type.Integer({ minimum: 0 })),
};
const chartSideSchema = Type.Object(chartSideProperties, CLOSED);

function describeSide(side: ChartSide): string {
  if (side.status === "unavailable")
    return `not shown: ${side.withheld ?? side.message}`;
  const { chart, totalCount, rows } = side;
  const more =
    totalCount > rows.length
      ? `, the first ${rows.length} of them in the structured result`
      : "";
  const [measure, base] =
    chart.type === "barX" ? [chart.x, chart.y] : [chart.y, chart.x];
  return `${chart.type}, ${measure.label} by ${base.label}, ${totalCount} rows${more}`;
}

async function openDraft(
  app: ApplicationOperations,
  context: McpRequestContext,
  draftId: string,
): Promise<DraftListing | undefined> {
  const drafts = (await app.execute(
    "listDrafts",
    {},
    { principal: context.principal },
  )) as DraftListing[];
  return drafts.find((draft) => draft.draftId === draftId);
}

function isDeleted(node: PreviewDirectNode): boolean {
  return node.proposedDefinition.deleted === true;
}

/** What a chart draws from, without the names and dates that change nothing. */
function drawing(chart: Visualization, insight: Insight | null): string {
  const { source, selectedFields, metrics, filters, sorts, joins, reporting } =
    insight ?? ({} as Partial<Insight>);
  return JSON.stringify([
    chart.visualizationType,
    chart.encoding,
    [source, selectedFields, metrics, filters, sorts, joins, reporting],
  ]);
}

const SOURCE_CHANGES = unavailable(
  "This draft also changes the data behind this chart, so the new version can't be shown until you publish.",
);

/**
 * Whether the draft also changes what an insight reads. Results come from the
 * published sources, so the insight's new result can't be shown before then.
 */
async function draftChangesSource(
  app: ApplicationOperations,
  scope: ChartScope,
  insight: Insight,
  diff: PreviewDiff,
): Promise<boolean> {
  const changed = new Set<string>(
    diff.directNodes
      .filter(
        ({ kind, change, proposedDefinition }) =>
          (kind === "dataTable" || kind === "insight") &&
          change !== "noop" &&
          Object.keys(proposedDefinition).some((key) => key !== "name"),
      )
      .map(({ nodeId }) => nodeId),
  );
  const seen = new Set<string>();
  let current: Insight | null = insight;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    const { sourceId, sourceType }: Insight["source"] = current.source;
    if (
      changed.has(sourceId) ||
      (current.joins ?? []).some((join) => changed.has(join.rightTableId))
    )
      return true;
    if (sourceType !== "insight") return false;
    current = (await app.execute(
      "getInsight",
      { id: sourceId },
      scope,
    )) as Insight | null;
  }
  return false;
}

function notesById(items: unknown): Map<string, string> {
  if (!Array.isArray(items)) return new Map();
  return new Map(
    (items as { id: string; type?: string; content?: string }[])
      .filter((item) => item?.type === "markdown")
      .map((item) => [item.id, item.content ?? ""]),
  );
}

/** The notes whose text a dashboard change adds, edits or removes, whole. */
function noteChanges(node: PreviewDirectNode): NoteChange[] {
  if (node.kind !== "dashboard") return [];
  const proposed =
    node.proposedDefinition.items ?? node.proposedDefinition.layout;
  // An update carries only what it changes; without tiles, no note moved.
  if (!Array.isArray(proposed)) return [];
  const before = notesById(node.before?.items ?? node.before?.layout);
  const after = notesById(proposed);
  return [...new Set([...after.keys(), ...before.keys()])]
    .filter((id) => before.get(id) !== after.get(id))
    .map((id) => ({
      dashboard: node.name,
      ...(before.has(id) ? { before: before.get(id) } : {}),
      ...(after.has(id) ? { after: after.get(id) } : {}),
    }));
}

/** Charts the draft edits, then those that redraw because their insight did. */
function changedCharts(diff: PreviewDiff) {
  const charts = new Map<
    string,
    { id: string; name: string; change: ChartChange["change"] }
  >();
  for (const node of diff.directNodes) {
    if (node.kind !== "visualization" || node.change === "noop") continue;
    charts.set(node.nodeId, {
      id: node.nodeId,
      name: node.name,
      change: isDeleted(node) ? "delete" : node.change,
    });
  }
  for (const node of diff.affectedDownstream)
    if (node.kind === "visualization" && !charts.has(node.nodeId))
      charts.set(node.nodeId, {
        id: node.nodeId,
        name: node.name,
        change: "update",
      });
  return [...charts.values()];
}

export function createViewTools(
  app: ApplicationOperations,
  context: McpRequestContext,
  readFrame: McpTool["execute"],
): McpTool[] {
  const pageUrl = (route: string) =>
    context.appOrigin && context.appOrigin + route;
  const load = (
    scope: ChartScope,
    found: NonNullable<Awaited<ReturnType<typeof readChart>>>,
  ) => loadChart(app, readFrame, scope, found);

  /** The chart as the draft in `scope` has it. */
  async function loadDrafted(
    scope: ChartScope,
    found: Parameters<typeof load>[1],
  ): Promise<ChartSide> {
    const { diff } = (await app.execute(
      "draftPublishReview",
      { draftId: scope.draftId },
      { principal: scope.principal },
    )) as { diff: PreviewDiff };
    return found.insight &&
      (await draftChangesSource(app, scope, found.insight, diff))
      ? SOURCE_CHANGES
      : load(scope, found);
  }

  const chartInput = Type.Object(
    {
      visualizationId: Type.String({ format: "uuid" }),
      draftId: Type.Optional(
        Type.String({
          format: "uuid",
          description:
            "Show the chart as this draft has it. Omit for the published chart.",
        }),
      ),
    },
    CLOSED,
  );
  const chartTool: McpTool = {
    name: "show_chart",
    title: "Show a DashFrame chart",
    description:
      "Show the person one DashFrame chart in the conversation, drawn as " +
      "DashFrame draws it, with its values on hover. Use it when a chart " +
      "answers their question; use show_draft for changes they should review. " +
      "Clients without MCP Apps get the chart's rows as structured data.",
    inputSchema: chartInput,
    outputSchema: Type.Object(
      {
        ...chartSideProperties,
        name: Type.String(),
        visualizationId: Type.String(),
        draftId: Type.Optional(Type.String()),
        url: Type.Optional(Type.String()),
      },
      CLOSED,
    ),
    annotations: READ_ONLY,
    _meta: viewMeta(CHART_APP_URI, "Drawing the chart…", "Chart ready"),
    async execute(args) {
      const { visualizationId, draftId } = checkedArgs(chartInput, args) as {
        visualizationId: string;
        draftId?: string;
      };
      if (draftId && !(await openDraft(app, context, draftId)))
        throw new Error("Draft unavailable");
      const scope: ChartScope = {
        principal: context.principal,
        ...(draftId ? { draftId } : {}),
      };
      const found = await readChart(app, scope, visualizationId);
      if (!found)
        throw new Error(
          "No chart has this id. If it is still in a draft, pass its draftId.",
        );
      const side = await (draftId
        ? loadDrafted(scope, found)
        : load(scope, found));
      const url = draftId
        ? pageUrl(`/drafts/${draftId}`)
        : await dashboardUrl(visualizationId);
      return {
        content: [
          { type: "text", text: `${found.chart.name}: ${describeSide(side)}` },
        ],
        structuredContent: {
          ...side,
          name: found.chart.name,
          visualizationId,
          ...(draftId ? { draftId } : {}),
          ...(url ? { url } : {}),
        },
      };
    },
  };

  /** A chart has no page of its own; it is read on a dashboard that shows it. */
  async function dashboardUrl(chartId: string): Promise<string | undefined> {
    if (!context.appOrigin) return undefined;
    if (!isPrincipal(context.principal)) return undefined;
    const reader = createAssistantReadHost({
      app: app.forPrincipal(context.principal),
    });
    const dashboards = await reader.listDashboards();
    const home = dashboards.find(({ items }) =>
      items?.some(({ visualizationId }) => visualizationId === chartId),
    );
    return home && pageUrl(`/dashboards/${home.id}`);
  }

  async function chartChange(
    draftId: string,
    diff: PreviewDiff,
    { id, name, change }: ReturnType<typeof changedCharts>[number],
    signal: AbortSignal,
  ): Promise<ChartChange> {
    const saved: ChartScope = { principal: context.principal, signal };
    const drafted: ChartScope = { ...saved, draftId };
    const before = change === "create" ? null : await readChart(app, saved, id);
    const after =
      change === "delete" ? null : await readChart(app, drafted, id);
    const sourceChanges =
      !!after?.insight &&
      (await draftChangesSource(app, drafted, after.insight, diff));
    const redraws =
      !before ||
      !after ||
      sourceChanges ||
      drawing(before.chart, before.insight) !==
        drawing(after.chart, after.insight);
    return {
      name,
      change,
      ...(before && redraws ? { before: await load(saved, before) } : {}),
      ...(after
        ? {
            after: sourceChanges ? SOURCE_CHANGES : await load(drafted, after),
          }
        : {}),
    };
  }

  async function chartChanges(
    draftId: string,
    diff: PreviewDiff,
    charts: ReturnType<typeof changedCharts>,
  ): Promise<ChartChange[]> {
    const signal = AbortSignal.timeout(DRAFT_BUDGET_MS);
    const expired = new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => reject(new Error("timeout")), {
        once: true,
      });
    });
    // Rejects unheard when every chart loads in time.
    expired.catch(() => {});
    const changes: ChartChange[] = [];
    for (const chart of charts) {
      const loaded = signal.aborted
        ? undefined
        : await Promise.race([
            chartChange(draftId, diff, chart, signal),
            expired,
          ]).catch(() => undefined);
      changes.push(
        loaded ?? {
          name: chart.name,
          change: chart.change,
          [chart.change === "delete" ? "before" : "after"]: unavailable(
            "This chart couldn't be loaded here. See it in DashFrame.",
          ),
        },
      );
    }
    return changes;
  }

  const draftInput = Type.Object(
    { draftId: Type.String({ format: "uuid" }) },
    CLOSED,
  );
  const draftTool: McpTool = {
    name: "show_draft",
    title: "Show a DashFrame draft",
    description:
      "Show the person what one of your drafts changes, with charts before " +
      "and after, so they can judge it in the conversation. Call it once the " +
      "draft is ready for them. It publishes nothing: only the person can, in " +
      "DashFrame. A comment they write in the view arrives as their next " +
      "message; fix the same draft, then show it again.",
    inputSchema: draftInput,
    outputSchema: Type.Object(
      {
        status: Type.Union([Type.Literal("open"), Type.Literal("closed")]),
        draftId: Type.String(),
        message: Type.Optional(Type.String()),
        title: Type.Optional(Type.String()),
        blocked: Type.Optional(Type.String()),
        charts: Type.Optional(
          Type.Array(
            Type.Object(
              {
                name: Type.String(),
                change: Type.Union([
                  Type.Literal("create"),
                  Type.Literal("update"),
                  Type.Literal("delete"),
                ]),
                before: Type.Optional(chartSideSchema),
                after: Type.Optional(chartSideSchema),
              },
              CLOSED,
            ),
          ),
        ),
        moreCharts: Type.Optional(Type.Integer({ minimum: 0 })),
        notes: Type.Optional(
          Type.Array(
            Type.Object(
              {
                dashboard: Type.String(),
                before: Type.Optional(Type.String()),
                after: Type.Optional(Type.String()),
              },
              CLOSED,
            ),
          ),
        ),
        changes: Type.Optional(
          Type.Array(
            Type.Object(
              {
                kind: Type.String(),
                name: Type.String(),
                steps: Type.Array(Type.String()),
              },
              CLOSED,
            ),
          ),
        ),
        openFeedback: Type.Optional(Type.Array(Type.String())),
        url: Type.Optional(Type.String()),
      },
      CLOSED,
    ),
    annotations: READ_ONLY,
    _meta: viewMeta(DRAFT_APP_URI, "Preparing the draft…", "Draft ready"),
    async execute(args) {
      const { draftId } = checkedArgs(draftInput, args) as { draftId: string };
      const listed = await openDraft(app, context, draftId);
      if (!listed) {
        const message =
          "This draft is no longer open. It was published or discarded.";
        return {
          content: [{ type: "text", text: message }],
          structuredContent: { status: "closed", draftId, message },
        };
      }
      const scope = { principal: context.principal };
      const [review, detail] = (await Promise.all([
        app.execute("draftPublishReview", { draftId }, scope),
        app.execute("getDraft", { draftId }, scope),
      ])) as [{ diff: PreviewDiff; publishBlocked: boolean }, DraftDetail];
      const { diff } = review;
      const affected = changedCharts(diff);
      const charts = await chartChanges(
        draftId,
        diff,
        affected.slice(0, MAX_DRAFT_CHARTS),
      );
      const title = listed.title ?? "Empty draft";
      const url = pageUrl(`/drafts/${draftId}`);
      const notes = diff.directNodes.flatMap(noteChanges);
      const changes = diff.directNodes
        .filter(
          ({ kind, change }) => kind !== "visualization" && change !== "noop",
        )
        .map(({ kind, name, intent }) => ({
          kind,
          name,
          steps: intent.map(({ summary }) => summary),
        }));
      let blocked: string | undefined;
      if (diff.error)
        blocked = `This draft can't be published yet. Step ${diff.error.commandIndex + 1} fails: ${diff.error.message}`;
      else if (review.publishBlocked)
        blocked =
          "This draft can't be published yet. Open it in DashFrame to see what is missing.";
      const where = url ? ` at ${url}` : "";
      return {
        content: [
          {
            type: "text",
            text: [
              `Draft ${draftId}: ${title}. Not published; only the person can publish it, in DashFrame${where}.`,
              ...(blocked ? [blocked] : []),
              ...charts.flatMap(({ name, change, before, after }) => [
                `${name} (${change})`,
                ...(before ? [`  before: ${describeSide(before)}`] : []),
                ...(after ? [`  after: ${describeSide(after)}`] : []),
              ]),
              ...changes.map(
                ({ kind, name, steps }) =>
                  `${kind} ${name}: ${steps.join("; ")}`,
              ),
            ].join("\n"),
          },
        ],
        structuredContent: {
          status: "open",
          draftId,
          title,
          ...(blocked ? { blocked } : {}),
          charts,
          moreCharts: affected.length - charts.length,
          notes,
          changes,
          openFeedback: detail.feedback
            .filter(({ reply }) => reply === null)
            .map(({ message }) => message),
          ...(url ? { url } : {}),
        },
      };
    },
  };

  return [chartTool, draftTool];
}
