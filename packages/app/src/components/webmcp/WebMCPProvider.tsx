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
import { useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { useMemo, type ReactNode } from "react";
import { useWebMCPHighlightController } from "./highlight";
import { createWebMCPTools, defineWebMCPToolDependencies } from "./tools";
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
  const navigate = useNavigate();
  const client = useConvex();
  const router = useRouter();
  const highlight = useWebMCPHighlightController(document);
  const connectors = useConnectorCatalog().data;
  const dataSources = queryStatus(
    useArtifactList({ query: api.app.listDataSources, args: {} }),
  ).data;
  const dataTables = queryStatus(
    useArtifactList({ query: api.app.listDataTables, args: {} }),
  ).data;
  const insights = queryStatus(
    useArtifactList({ query: api.app.listInsights, args: {} }),
  ).data;
  const visualizations = queryStatus(
    useArtifactList({ query: api.app.listVisualizations, args: {} }),
  ).data;
  const dashboards = queryStatus(
    useArtifactList({ query: api.app.listDashboards, args: {} }),
  ).data;
  const drafts = queryStatus(
    useQuery({ query: api.app.listDrafts, args: {} }),
  ).data;
  const draftBatch = useMutation(api.app.draftBatch);
  const requestColumnReview = useMutation(api.columnReviews.request);

  const tools = useMemo(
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
              drafts,
              route,
            }),
          },
          mutations: {
            requestColumnReview,
            stageDraft: async (commands: readonly Command[], draftId, intent) =>
              draftBatch({
                commands: [...commands],
                agent: BROWSER_AGENT,
                ...(draftId ? { draftId } : {}),
                ...(intent ? { intent } : {}),
              }),
          },
          ui: {
            navigateToDraft: async (draftId) => {
              const location = router.buildLocation({
                to: "/drafts/$draftId",
                params: { draftId },
              });
              await navigate({
                to: "/drafts/$draftId",
                params: { draftId },
              });
              return { route: location.pathname };
            },
            highlight: highlight.highlight,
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
      drafts,
      highlight,
      insights,
      navigate,
      requestColumnReview,
      route,
      router,
      visualizations,
    ],
  );
  useWebMCPTools(tools);

  return children;
}
