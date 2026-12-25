import { queryDataFrame } from "@/lib/data-access/data-frames";
import {
  SHARED_TOOLS,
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

export interface WebMCPToolData {
  connectors?: readonly ConnectorCatalogEntry[];
  dataSources?: readonly DataSource[];
  dataTables?: readonly DataTable[];
  insights?: readonly Insight[];
  visualizations?: readonly Visualization[];
  dashboards?: readonly Dashboard[];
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
    appUrl: (route) => window.location.origin + route,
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

export function createWebMCPTools(
  dependencies: WebMCPToolDependencies,
): WebMCPToolDefinition[] {
  const mutationNames = Object.keys(dependencies.mutations).sort().join();
  if (mutationNames !== "requestColumnReview,stageDraft")
    throw new Error(
      "WebMCP tools may only stage drafts and ask for column reviews.",
    );
  const port = pagePort(dependencies);
  return SHARED_TOOLS.map(({ run, ...tool }) => ({
    ...tool,
    execute: (input) => run(port, input),
  }));
}
