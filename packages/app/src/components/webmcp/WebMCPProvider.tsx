import { useConnectorCatalog } from "@/data/connector-catalog";
import { queryStatus } from "@/data/query-status";
import { useArtifactList, listAllArtifacts } from "@/data/artifact-lists";
import { api } from "@dashframe/convex-backend/api";
import type { Command } from "@dashframe/types";
import {
  useConvex,
  useMutation,
  useQuery_experimental as useQuery,
} from "convex/react";
import { useRouterState } from "@tanstack/react-router";
import { useMemo, type ReactNode } from "react";
import { createPageTools } from "./page-tools";
import { createWebMCPTools, defineWebMCPToolDependencies } from "./tools";
import { useWebMCPPageActions } from "./use-page-actions";
import { useWebMCPTools } from "./webmcp";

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

  const projectTools = useMemo(
    () =>
      createWebMCPTools(
        defineWebMCPToolDependencies({
          read: {
            getDraftData: async (draftId: string) => {
              const [insights, dataTables] = await Promise.all([
                listAllArtifacts(client, api.app.listInsights, { draftId }),
                listAllArtifacts(client, api.app.listDataTables, { draftId }),
              ]);
              return { insights, dataTables };
            },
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
            stageDraft: async (commands: readonly Command[], draftId) => {
              const staged = await draftBatch({
                commands: [...commands],
                ...(draftId ? { draftId } : {}),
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
