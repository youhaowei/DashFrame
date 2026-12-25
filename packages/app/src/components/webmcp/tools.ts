import { queryDataFrame } from "@/lib/data-access/data-frames";
import { useWebMCPPageStore } from "@/lib/stores/webmcp-page-store";
import {
  inputRecord,
  SHARED_TOOLS,
  stringValue,
  type ProjectLists,
  type SharedToolPort,
} from "@dashframe/assistant/shared-tools";
import type {
  Command,
  ConnectorCatalogEntry,
  Dashboard,
  DataSource,
  DataTable,
  Insight,
  Visualization,
} from "@dashframe/types";
import type { WebMCPToolDefinition } from "./webmcp";
import type { HighlightKind } from "./highlight";

const READ_ONLY_UNTRUSTED = {
  readOnlyHint: true,
  untrustedContentHint: true,
} as const;
const EMPTY_SCHEMA = {
  type: "object",
  properties: {},
  additionalProperties: false,
} as const;
export interface WebMCPToolData {
  connectors?: readonly ConnectorCatalogEntry[];
  dataSources?: readonly DataSource[];
  dataTables?: readonly DataTable[];
  insights?: readonly Insight[];
  visualizations?: readonly Visualization[];
  dashboards?: readonly Dashboard[];
  drafts?: readonly { draftId: string }[];
  route: string;
}

export interface WebMCPToolDependencies {
  read: {
    getData: () => WebMCPToolData;
    getDraftList: <K extends keyof ProjectLists>(
      kind: K,
      draftId: string,
    ) => Promise<readonly ProjectLists[K][]>;
  };
  mutations: {
    stageDraft: (
      commands: readonly Command[],
      draftId?: string,
      intent?: string,
    ) => Promise<{ draftId: string }>;
    requestColumnReview: SharedToolPort["requestColumnReview"];
  };
  ui: {
    navigateToDraft: (draftId: string) => Promise<{ route: string }>;
    highlight: (kind: HighlightKind, id: string) => number;
  };
}

/** Keeps the tool factory's reachable mutation surface explicit and auditable. */
export function defineWebMCPToolDependencies(
  dependencies: WebMCPToolDependencies,
): WebMCPToolDependencies {
  return dependencies;
}

function requireLoaded<T>(
  value: readonly T[] | undefined,
  label: string,
): readonly T[] {
  if (!value) throw new Error(`${label} are still loading. Try again shortly.`);
  return value;
}

const LIST_LABELS: Record<keyof ProjectLists, string> = {
  dataSources: "Data sources",
  dataTables: "Data tables",
  insights: "Insights",
  visualizations: "Visualizations",
  dashboards: "Dashboards",
};

/** Backs the shared tools with what this page has already loaded. */
function pagePort({ read, mutations }: WebMCPToolDependencies): SharedToolPort {
  return {
    appOrigin: window.location.origin,
    listConnectors: async () =>
      requireLoaded(read.getData().connectors, "Connectors"),
    list: async <K extends keyof ProjectLists>(kind: K, draftId?: string) =>
      draftId === undefined
        ? requireLoaded(
            read.getData()[kind] as readonly ProjectLists[K][] | undefined,
            LIST_LABELS[kind],
          )
        : read.getDraftList(kind, draftId),
    queryRows: queryDataFrame,
    requestColumnReview: mutations.requestColumnReview,
    stageDraft: ({ commands, draftId, intent }) =>
      mutations.stageDraft(commands, draftId, intent),
  };
}

function pageContext(data: WebMCPToolData) {
  const live = useWebMCPPageStore.getState();
  const dashboardMatch = data.route.match(/^\/dashboards\/([^/]+)/);
  // The insight open in a chart tab: its workbench reports itself here.
  const openInsight = live.insight;
  const insight = openInsight
    ? requireLoaded(data.insights, "Insights").find(
        (candidate) => candidate.id === openInsight.insightId,
      )
    : undefined;
  const dashboard = dashboardMatch
    ? requireLoaded(data.dashboards, "Dashboards").find(
        (candidate) => candidate.id === dashboardMatch[1],
      )
    : undefined;
  return {
    route: data.route,
    openInsight: insight
      ? {
          id: insight.id,
          name: insight.name,
          source: insight.source,
          selectedFieldIds: insight.selectedFields,
          filters: insight.filters ?? [],
          sorts: insight.sorts ?? [],
          activeView: openInsight?.activeView ?? { kind: "table" },
          unsaved: {
            filters: openInsight?.pendingFilters ?? [],
            sorts: openInsight?.pendingSorts ?? [],
          },
        }
      : null,
    openDashboard: dashboard
      ? {
          id: dashboard.id,
          name: dashboard.name,
          itemCount: dashboard.items.length,
          items: dashboard.items.map((item) => ({
            id: item.id,
            type: item.type,
            ...(item.visualizationId
              ? { visualizationId: item.visualizationId }
              : {}),
          })),
          savedControls: dashboard.controls ?? [],
          unsavedControlValues:
            live.dashboard?.dashboardId === dashboard.id
              ? live.dashboard.transientControlValues
              : {},
        }
      : null,
  };
}

export function createWebMCPTools(
  dependencies: WebMCPToolDependencies,
): WebMCPToolDefinition[] {
  const mutationNames = Object.keys(dependencies.mutations).sort().join();
  if (mutationNames !== "requestColumnReview,stageDraft")
    throw new Error(
      "WebMCP tools may only stage drafts and ask for column reviews.",
    );
  const port = pagePort(dependencies);
  return [
    ...SHARED_TOOLS.map(
      ({ name, title, description, inputSchema, annotations, run }) => ({
        name,
        title,
        description,
        inputSchema,
        annotations,
        execute: (input: unknown) => run(port, input),
      }),
    ),
    {
      name: "whats_on_screen",
      title: "What's on screen",
      description:
        "Read the current route, open Insight or dashboard, and live unsaved filters, sorts, controls, and view selection.",
      inputSchema: EMPTY_SCHEMA,
      annotations: READ_ONLY_UNTRUSTED,
      execute: async () => pageContext(dependencies.read.getData()),
    },
    {
      name: "show_draft",
      title: "Show draft",
      description:
        "Navigate DashFrame to a draft's review screen so the human can inspect its preview diff. Does not publish it.",
      inputSchema: {
        type: "object",
        properties: { draftId: { type: "string" } },
        required: ["draftId"],
        additionalProperties: false,
      },
      execute: async (rawInput) => {
        const draftId = stringValue(inputRecord(rawInput), "draftId");
        const drafts = requireLoaded(
          dependencies.read.getData().drafts,
          "Drafts",
        );
        if (!drafts.some((draft) => draft.draftId === draftId))
          throw new Error(
            "Draft not found. It may have been published or discarded.",
          );
        const { route } = await dependencies.ui.navigateToDraft(draftId);
        return {
          draftId,
          route,
          summary: "Draft review is now open.",
        };
      },
    },
    {
      name: "highlight_widget",
      title: "Highlight widget",
      description:
        "Temporarily highlight a visible dashboard widget or the open Insight while explaining it.",
      inputSchema: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["widget", "insight"] },
          id: { type: "string" },
        },
        required: ["kind", "id"],
        additionalProperties: false,
      },
      execute: async (rawInput) => {
        const input = inputRecord(rawInput);
        if (input.kind !== "widget" && input.kind !== "insight")
          throw new Error("kind must be widget or insight.");
        const id = stringValue(input, "id");
        const durationMs = dependencies.ui.highlight(input.kind, id);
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
