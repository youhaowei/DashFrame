import {
  useWebMCPPageStore,
  type WebMCPDashboardPageState,
} from "@/lib/stores/webmcp-page-store";
import type {
  Dashboard,
  DashboardControl,
  DataTable,
  Insight,
  InsightFilter,
  Visualization,
} from "@dashframe/types";
import type { HighlightKind } from "./highlight";
import type { WebMCPToolDefinition } from "./webmcp";

/**
 * The tools that only make sense inside an open page: what the person is
 * looking at, pointing at it, moving the view, and following up on a draft
 * they sent back. Tools that read or propose project data are shared with MCP
 * and the CLI instead.
 */

export interface PageDraft {
  draftId: string;
  title: string | null;
  commandCount: number;
  openFeedbackCount: number;
}

export interface PageData {
  /** Undefined while the list loads. */
  dataTables?: readonly DataTable[];
  insights?: readonly Insight[];
  visualizations?: readonly Visualization[];
  dashboards?: readonly Dashboard[];
  drafts?: readonly PageDraft[];
  route: string;
}

export interface DraftDetail {
  draftId: string;
  intent: string | null;
  logSignature: string;
  steps: { summary: string }[];
  feedback: {
    feedbackId: string;
    message: string;
    reply: string | null;
  }[];
}

export type PageTarget =
  | { kind: "draft"; draftId: string }
  | { kind: "dashboard"; dashboardId: string; chartId?: string }
  | { kind: "table"; dataSourceId: string; tableId: string };

export interface PageToolDependencies {
  getData(): PageData;
  readDraft(draftId: string): Promise<DraftDetail>;
  amendDraft(revision: {
    draftId: string;
    expectedLogSignature: string;
    removals: number[];
    replies: { feedbackId: string; reply: string }[];
    intent?: string;
  }): Promise<{ commandCount: number; logSignature: string }>;
  ui: {
    open(target: PageTarget): Promise<{ route: string }>;
    /** Why the page must stay as it is right now, or null. */
    busy(): string | null;
    highlight(kind: HighlightKind, id: string): number;
    visibleWidgetIds(): ReadonlySet<string>;
    /** Tell the person the controls moved, and let them put it back. */
    announceControls(dashboardName: string, undo: () => void): void;
  };
}

type ControlValue = InsightFilter["value"];

const EMPTY_SCHEMA = {
  type: "object",
  properties: {},
  additionalProperties: false,
} as const;
const READS = { readOnlyHint: true, untrustedContentHint: true } as const;
const ACTS = { readOnlyHint: false, untrustedContentHint: true } as const;
/** Enough to find the draft in question without listing a long backlog. */
const LISTED_DRAFTS = 10;

function record(value: unknown, label = "Tool input"): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${label} must be an object.`);
  return value as Record<string, unknown>;
}

function text(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  if (typeof value !== "string" || !value.trim())
    throw new Error(`${key} must be a non-empty string.`);
  return value;
}

function list(input: Record<string, unknown>, key: string): unknown[] {
  const value = input[key] ?? [];
  if (!Array.isArray(value)) throw new Error(`${key} must be an array.`);
  return value;
}

function loaded<T>(
  value: readonly T[] | undefined,
  label: string,
): readonly T[] {
  if (!value) throw new Error(`${label} are still loading. Try again shortly.`);
  return value;
}

function draftSummary({
  draftId,
  title,
  commandCount,
  openFeedbackCount,
}: PageDraft) {
  return { id: draftId, title, stepCount: commandCount, openFeedbackCount };
}

function describeInsight(data: PageData) {
  const open = useWebMCPPageStore.getState().insight;
  if (!open) return null;
  const insight = loaded(data.insights, "Insights").find(
    ({ id }) => id === open.insightId,
  );
  if (!insight) return null;
  const view = open.activeView ?? { kind: "table" as const };
  const chart =
    view.kind === "visualization"
      ? data.visualizations?.find(({ id }) => id === view.visualizationId)
      : undefined;
  return {
    id: insight.id,
    name: insight.name,
    source: insight.source,
    selectedFieldIds: insight.selectedFields,
    metrics: insight.metrics ?? [],
    filters: insight.filters ?? [],
    sorts: insight.sorts ?? [],
    activeView: view,
    ...(chart
      ? {
          chart: {
            id: chart.id,
            name: chart.name,
            chartType: chart.visualizationType,
            encoding: chart.encoding,
          },
        }
      : {}),
    unsaved: {
      filters: open.pendingFilters ?? [],
      sorts: open.pendingSorts ?? [],
    },
  };
}

function describeDashboard(
  data: PageData,
  visibleIds: ReadonlySet<string>,
  dashboardId: string | undefined,
) {
  if (!dashboardId) return null;
  const dashboard = loaded(data.dashboards, "Dashboards").find(
    ({ id }) => id === dashboardId,
  );
  if (!dashboard) return null;
  const charts = new Map(data.visualizations?.map((item) => [item.id, item]));
  const live = useWebMCPPageStore.getState().dashboard;
  return {
    id: dashboard.id,
    name: dashboard.name,
    itemCount: dashboard.items.length,
    items: dashboard.items.map((item) => {
      const chart = item.visualizationId
        ? charts.get(item.visualizationId)
        : undefined;
      return {
        id: item.id,
        type: item.type,
        /** Whether any part of it is inside the window now. */
        visible: visibleIds.has(item.id),
        ...(item.visualizationId
          ? { visualizationId: item.visualizationId }
          : {}),
        ...(chart
          ? {
              name: chart.name,
              insightId: chart.insightId,
              chartType: chart.visualizationType,
            }
          : {}),
        ...(item.type === "markdown" ? { note: item.content ?? "" } : {}),
      };
    }),
    savedControls: dashboard.controls ?? [],
    unsavedControlValues:
      live?.dashboardId === dashboard.id ? live.transientControlValues : {},
  };
}

function describeTable(data: PageData) {
  const open = useWebMCPPageStore.getState().table;
  if (!open) return null;
  const table = loaded(data.dataTables, "Data tables").find(
    ({ id }) => id === open.tableId,
  );
  if (!table) return null;
  const column = table.fields.find(({ id }) => id === open.selectedFieldId);
  return {
    id: table.id,
    name: table.name,
    dataSourceId: table.dataSourceId,
    selectedColumn: column
      ? {
          id: column.id,
          name: column.name,
          type: column.type,
          sensitivity: column.sensitivity ?? "unclassified",
        }
      : null,
  };
}

function describePage(data: PageData, visibleIds: ReadonlySet<string>) {
  const [, section, id] = data.route.split("/");
  const openDraftId = section === "drafts" ? id : undefined;
  const drafts = data.drafts ?? [];
  const openDraft = openDraftId
    ? loaded(data.drafts, "Drafts").find((d) => d.draftId === openDraftId)
    : undefined;
  return {
    route: data.route,
    openInsight: describeInsight(data),
    openDashboard: describeDashboard(
      data,
      visibleIds,
      section === "dashboards" ? id : undefined,
    ),
    openTable: describeTable(data),
    openDraft: openDraft ? draftSummary(openDraft) : null,
    draftsWaiting: {
      count: drafts.length,
      drafts: drafts.slice(0, LISTED_DRAFTS).map(draftSummary),
    },
  };
}

function resolveTarget(
  data: PageData,
  input: Record<string, unknown>,
): PageTarget {
  const id = text(input, "id");
  if (input.kind === "table") {
    const table = loaded(data.dataTables, "Data tables").find(
      (candidate) => candidate.id === id,
    );
    if (!table) throw new Error("Data table not found.");
    return { kind: "table", dataSourceId: table.dataSourceId, tableId: id };
  }
  const dashboards = loaded(data.dashboards, "Dashboards");
  if (input.kind === "dashboard") {
    if (!dashboards.some((candidate) => candidate.id === id))
      throw new Error("Dashboard not found.");
    return { kind: "dashboard", dashboardId: id };
  }
  if (input.kind !== "chart")
    throw new Error("kind must be dashboard, chart, or table.");
  // A chart opens as a tab of a dashboard that holds it: the one on screen
  // when it does, so the person keeps their place.
  const holders = dashboards.filter(({ items }) =>
    items.some((item) => item.visualizationId === id),
  );
  const openId = data.route.match(/^\/dashboards\/([^/]+)/)?.[1];
  const holder = holders.find((item) => item.id === openId) ?? holders[0];
  if (!holder) throw new Error("No dashboard shows this chart.");
  return { kind: "dashboard", dashboardId: holder.id, chartId: id };
}

function controlValue(
  value: unknown,
  type: WebMCPDashboardPageState["controlTypes"][string] | undefined,
  label: string,
): ControlValue {
  // The control bar's own "Include all".
  if (value === null) return "";
  const expected = type === "number" || type === "boolean" ? type : "string";
  if (
    typeof value !== expected ||
    (expected === "number" && !Number.isFinite(value))
  )
    throw new Error(`“${label}” takes a ${expected}, or null to include all.`);
  return value as ControlValue;
}

function restoreControls(
  current: ReadonlyMap<string, ControlValue>,
  before: ReadonlyMap<string, ControlValue>,
  changedIds: readonly string[],
): Map<string, ControlValue> {
  const next = new Map(current);
  for (const id of changedIds) {
    if (before.has(id)) next.set(id, before.get(id));
    else next.delete(id);
  }
  return next;
}

function setControls(
  dependencies: PageToolDependencies,
  input: Record<string, unknown>,
) {
  const dashboardId = text(input, "dashboardId");
  const live = useWebMCPPageStore.getState().dashboard;
  if (live?.dashboardId !== dashboardId)
    throw new Error(
      "This dashboard is not open. Open it first, so the person sees the change.",
    );
  const dashboard = loaded(
    dependencies.getData().dashboards,
    "Dashboards",
  ).find(({ id }) => id === dashboardId);
  const controls = new Map<string, DashboardControl>(
    dashboard?.controls?.map((control) => [control.id, control]),
  );
  const changes = list(input, "values").map((candidate) => {
    const change = record(candidate, "Each value");
    const control = controls.get(text(change, "controlId"));
    if (!control) throw new Error("This dashboard has no such control.");
    return {
      id: control.id as string,
      // Absent goes back to the saved default.
      reset: change.value === undefined,
      value:
        change.value === undefined
          ? undefined
          : controlValue(
              change.value,
              live.controlTypes[control.id],
              control.label ?? control.field,
            ),
    };
  });
  if (!changes.length)
    throw new Error("values must name at least one control.");
  const before = new Map(Object.entries(live.transientControlValues));
  const apply = (current: ReadonlyMap<string, ControlValue>) => {
    const next = new Map(current);
    for (const { id, reset, value } of changes) {
      if (reset) next.delete(id);
      else next.set(id, value);
    }
    return next;
  };
  live.setTransientControlValues(apply);
  // The page publishes its values only after it renders; a second call may
  // come sooner, and must build on this one.
  const next = apply(before);
  useWebMCPPageStore.getState().setDashboard({
    ...live,
    transientControlValues: Object.fromEntries(next),
  });
  const ids = changes.map(({ id }) => id);
  dependencies.ui.announceControls(dashboard?.name ?? "Dashboard", () =>
    live.setTransientControlValues((current) =>
      restoreControls(current, before, ids),
    ),
  );
  return {
    dashboardId,
    unsavedControlValues: Object.fromEntries(next),
    summary:
      "The person sees the new values now. Nothing was saved, and they can undo it.",
  };
}

async function reviseDraft(
  dependencies: PageToolDependencies,
  input: Record<string, unknown>,
) {
  const draftId = text(input, "draftId");
  const removals = list(input, "removeSteps");
  if (removals.some((step) => !Number.isInteger(step)))
    throw new Error("removeSteps must be an array of step numbers.");
  const replies = list(input, "replies").map((candidate) => {
    const reply = record(candidate, "Each reply");
    return {
      feedbackId: text(reply, "feedbackId"),
      reply: text(reply, "reply"),
    };
  });
  const intent = input.intent === undefined ? undefined : text(input, "intent");
  if (!removals.length && !replies.length && intent === undefined)
    throw new Error("Give removeSteps, replies, or intent.");
  const result = await dependencies.amendDraft({
    draftId,
    expectedLogSignature: text(input, "logSignature"),
    removals: removals as number[],
    replies,
    ...(intent === undefined ? {} : { intent }),
  });
  return {
    draftId,
    stepCount: result.commandCount,
    logSignature: result.logSignature,
    summary:
      "The draft is updated and still waits for the person to review it.",
  };
}

export function createPageTools(
  dependencies: PageToolDependencies,
): WebMCPToolDefinition[] {
  const { ui } = dependencies;
  const open = async (target: PageTarget) => {
    const reason = ui.busy();
    if (reason) throw new Error(reason);
    return ui.open(target);
  };
  return [
    {
      name: "whats_on_screen",
      title: "What's on screen",
      description:
        "Read what the person is looking at: the open dashboard, chart, Insight, table, or draft, which dashboard items are visible in the window, the selected column, and live unsaved filters, sorts, and controls. Also lists drafts waiting for their review. Call this first when the person says “this” or “here”. It gives definitions, not data; read values with query_data.",
      inputSchema: EMPTY_SCHEMA,
      annotations: READS,
      execute: async () =>
        describePage(dependencies.getData(), ui.visibleWidgetIds()),
    },
    {
      name: "open_item",
      title: "Open item",
      description:
        "Open a dashboard, a chart on a dashboard, or a table in the person's window. This moves what they are looking at, so do it when they ask to see something or agree to it. Use show_draft for drafts.",
      inputSchema: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["dashboard", "chart", "table"] },
          id: {
            type: "string",
            description: "Dashboard, visualization, or data table id.",
          },
        },
        required: ["kind", "id"],
        additionalProperties: false,
      },
      annotations: ACTS,
      execute: async (raw) => {
        const { route } = await open(
          resolveTarget(dependencies.getData(), record(raw)),
        );
        return { route, summary: "The person is looking at it now." };
      },
    },
    {
      name: "set_dashboard_controls",
      title: "Set dashboard controls",
      description:
        "Turn the controls of the dashboard the person has open, as they could themselves, to show them a slice of the data. Only their current view changes; nothing is saved, and they get an Undo. Control ids and current values are in whats_on_screen.",
      inputSchema: {
        type: "object",
        properties: {
          dashboardId: { type: "string" },
          values: {
            type: "array",
            minItems: 1,
            items: {
              type: "object",
              properties: {
                controlId: { type: "string" },
                value: {
                  type: ["string", "number", "boolean", "null"],
                  description:
                    "null includes all values. Leave it out to return to the saved default. Dates are YYYY-MM-DD.",
                },
              },
              required: ["controlId"],
              additionalProperties: false,
            },
          },
        },
        required: ["dashboardId", "values"],
        additionalProperties: false,
      },
      annotations: ACTS,
      execute: async (raw) => setControls(dependencies, record(raw)),
    },
    {
      name: "read_draft",
      title: "Read draft",
      description:
        "Read one draft: its intent, its numbered steps, and what the person wrote when they sent it back. A comment whose reply is null still waits for you.",
      inputSchema: {
        type: "object",
        properties: { draftId: { type: "string" } },
        required: ["draftId"],
        additionalProperties: false,
      },
      annotations: READS,
      execute: async (raw) => {
        const draft = await dependencies.readDraft(
          text(record(raw), "draftId"),
        );
        return {
          draftId: draft.draftId,
          intent: draft.intent,
          logSignature: draft.logSignature,
          steps: draft.steps.map(({ summary }, step) => ({ step, summary })),
          feedback: draft.feedback,
        };
      },
    },
    {
      name: "revise_draft",
      title: "Revise draft",
      description:
        "Fix a draft the person sent back, without opening a new one: remove steps, restate the intent, and answer their comments. To replace a step, first add the new version with a propose tool and this draftId, then read the draft again and remove the old step here. Never publishes; the person reviews the draft again.",
      inputSchema: {
        type: "object",
        properties: {
          draftId: { type: "string" },
          logSignature: {
            type: "string",
            description:
              "From read_draft. If the draft changed since, read it again.",
          },
          removeSteps: {
            type: "array",
            items: { type: "integer", minimum: 0 },
          },
          intent: { type: "string", minLength: 1, maxLength: 300 },
          replies: {
            type: "array",
            items: {
              type: "object",
              properties: {
                feedbackId: { type: "string" },
                reply: {
                  type: "string",
                  minLength: 1,
                  maxLength: 2000,
                  description:
                    "What you changed because of this comment, or why you did not.",
                },
              },
              required: ["feedbackId", "reply"],
              additionalProperties: false,
            },
          },
        },
        required: ["draftId", "logSignature"],
        additionalProperties: false,
      },
      annotations: ACTS,
      execute: async (raw) => reviseDraft(dependencies, record(raw)),
    },
    {
      name: "show_draft",
      title: "Show draft",
      description:
        "Open a draft's review screen in the person's window so they can inspect its changes. Only they can publish it.",
      inputSchema: {
        type: "object",
        properties: { draftId: { type: "string" } },
        required: ["draftId"],
        additionalProperties: false,
      },
      annotations: ACTS,
      execute: async (raw) => {
        const draftId = text(record(raw), "draftId");
        const drafts = loaded(dependencies.getData().drafts, "Drafts");
        if (!drafts.some((draft) => draft.draftId === draftId))
          throw new Error(
            "Draft not found. It may have been published or discarded.",
          );
        const { route } = await open({ kind: "draft", draftId });
        return { draftId, route, summary: "Draft review is now open." };
      },
    },
    {
      name: "highlight_widget",
      title: "Highlight widget",
      description:
        "Temporarily highlight a dashboard item or the open Insight while explaining it. Scrolls it into view.",
      inputSchema: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["widget", "insight"] },
          id: { type: "string" },
        },
        required: ["kind", "id"],
        additionalProperties: false,
      },
      annotations: ACTS,
      execute: async (raw) => {
        const input = record(raw);
        if (input.kind !== "widget" && input.kind !== "insight")
          throw new Error("kind must be widget or insight.");
        const id = text(input, "id");
        const durationMs = ui.highlight(input.kind, id);
        return {
          kind: input.kind,
          id,
          durationMs,
          summary: "The item is highlighted on screen.",
        };
      },
    },
  ];
}
