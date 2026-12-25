import { useConnectorCatalog } from "@/data/connector-catalog";
import { queryStatus } from "@/data/query-status";
import { useArtifactList, listAllArtifacts } from "@/data/artifact-lists";
import { api } from "@dashframe/convex-backend/api";
import type { ProjectLists } from "@dashframe/assistant/shared-tools";
import type { Command } from "@dashframe/types";
import {
  useConvex,
  useMutation,
  useQuery_experimental as useQuery,
  type ConvexReactClient,
} from "convex/react";
import { useRouterState } from "@tanstack/react-router";
import { useMemo, type ReactNode } from "react";
import { createPageTools } from "./page-tools";
import { createWebMCPTools, defineWebMCPToolDependencies } from "./tools";
import { useWebMCPPageActions } from "./use-page-actions";
import { useWebMCPTools } from "./webmcp";

type DraftLists = {
  [K in keyof ProjectLists]: () => Promise<readonly ProjectLists[K][]>;
};

/** The project's lists as one draft would leave them. */
function draftLists(client: ConvexReactClient, draftId: string): DraftLists {
  const args = { draftId };
  return {
    dataSources: () => listAllArtifacts(client, api.app.listDataSources, args),
    dataTables: () => listAllArtifacts(client, api.app.listDataTables, args),
    insights: () => listAllArtifacts(client, api.app.listInsights, args),
    visualizations: () =>
      listAllArtifacts(client, api.app.listVisualizations, args),
    dashboards: () => listAllArtifacts(client, api.app.listDashboards, args),
  };
}
/** WebMCP does not say which agent calls it, so its drafts name the route. */
const BROWSER_AGENT = "Browser agent";

/**
 * Shared web/Electron capability provider. Browsers without WebMCP, including
 * the Electron renderer, take the feature-detected no-op path in the hook.
 */
export function WebMCPProvider({ children }: { children: ReactNode }) {
  const route = useRouterState({ select: (state) => state.location.pathname });
  const client = useConvex();
  const pageActions = useWebMCPPageActions();
  const connectors = useConnectorCatalog().data;
  const dataSourcesList = queryStatus(
    useArtifactList({ query: api.app.listDataSources, args: {} }),
  );
  const dataSources = dataSourcesList.data;
  const dataTablesList = queryStatus(
    useArtifactList({ query: api.app.listDataTables, args: {} }),
  );
  const dataTables = dataTablesList.data;
  const insightsList = queryStatus(
    useArtifactList({ query: api.app.listInsights, args: {} }),
  );
  const insights = insightsList.data;
  const visualizationsList = queryStatus(
    useArtifactList({ query: api.app.listVisualizations, args: {} }),
  );
  const visualizations = visualizationsList.data;
  const dashboardsList = queryStatus(
    useArtifactList({ query: api.app.listDashboards, args: {} }),
  );
  const dashboards = dashboardsList.data;
  const draftsList = queryStatus(
    useQuery({ query: api.app.listDrafts, args: {} }),
  );
  const drafts = draftsList.data;
  const draftBatch = useMutation(api.app.draftBatch);
  const amendDraft = useMutation(api.app.amendDraft);
  const requestColumnReview = useMutation(api.columnReviews.request);

  const projectTools = useMemo(
    () =>
      createWebMCPTools(
        defineWebMCPToolDependencies({
          read: {
            getDraftList: (kind, draftId) =>
              draftLists(client, draftId)[kind](),
            getData: () => ({
              connectors,
              dataSources,
              dataTables,
              insights,
              visualizations,
              dashboards,
            }),
          },
          mutations: {
            requestColumnReview,
            stageDraft: async (
              commands: readonly Command[],
              draftId,
              intent,
            ) => {
              const staged = await draftBatch({
                commands: [...commands],
                agent: BROWSER_AGENT,
                ...(draftId ? { draftId } : {}),
                ...(intent ? { intent } : {}),
              });
              pageActions.announceDraft(staged.draftId);
              return staged;
            },
          },
        }),
      ),
    [
      client,
      connectors,
      dashboards,
      dataSources,
      dataTables,
      draftBatch,
      insights,
      pageActions,
      requestColumnReview,
      visualizations,
    ],
  );
  const pageTools = useMemo(
    () =>
      createPageTools({
        getData: () => ({
          dataTables,
          insights,
          visualizations,
          dashboards,
          drafts,
          route,
        }),
        readDraft: (draftId) => client.query(api.app.getDraft, { draftId }),
        // Unlike the reviewer's `reviseDraft`, this reaches only the caller's
        // own drafts and never publishes.
        amendDraft: (revision) =>
          amendDraft({ ...revision, replacements: [], commands: [] }),
        ui: pageActions,
      }),
    [
      amendDraft,
      client,
      dashboards,
      dataTables,
      drafts,
      insights,
      pageActions,
      route,
      visualizations,
    ],
  );
  const tools = useMemo(
    () => [...projectTools, ...pageTools],
    [projectTools, pageTools],
  );
  // A list that failed to load is settled too: its tools say so when called.
  const ready = [
    dataSourcesList,
    dataTablesList,
    insightsList,
    visualizationsList,
    dashboardsList,
    draftsList,
  ].every((list) => !list.isLoading);
  useWebMCPTools(tools, ready);

  return children;
}
