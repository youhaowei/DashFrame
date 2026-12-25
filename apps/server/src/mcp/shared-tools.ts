/**
 * Offers the shared agent tools over MCP. Names, schemas and behavior come from
 * `@dashframe/assistant/shared-tools`; this file only says how the host reads
 * the project and stages a draft.
 */
import { setTimeout as sleep } from "node:timers/promises";
import {
  SHARED_TOOLS,
  type ProjectLists,
  type RowPage,
  type SharedTool,
  type SharedToolPort,
} from "@dashframe/assistant/shared-tools";
import type { TSchema } from "@dashframe/assistant";
import type { ColumnReviewResult } from "@dashframe/convex-backend/column-reviews";
import { followPages } from "@dashframe/convex-backend/pages";
import type { ConnectorCatalogEntry } from "@dashframe/types";
import type { ApplicationOperations } from "../host/application";
import { HostBatchOutcomeUnknownError } from "../host/commands";
import type { McpRequestContext } from "./route";
import type { McpTool } from "./tools";

const LIST_OPERATIONS: Record<keyof ProjectLists, string> = {
  dataSources: "listDataSources",
  dataTables: "listDataTables",
  insights: "listInsights",
  visualizations: "listVisualizations",
  dashboards: "listDashboards",
};

export function createSharedMcpTools(options: {
  app: ApplicationOperations;
  context: McpRequestContext;
  /** The draft this call continues: the one named, or the session's own. */
  resolveDraft(named: string | undefined): Promise<string | undefined>;
  stageDraft: SharedToolPort["stageDraft"];
}): McpTool[] {
  const { app, context } = options;
  const principal = { principal: context.principal };
  const port: SharedToolPort = {
    appOrigin: context.appOrigin,
    listConnectors: async () =>
      (await app.execute(
        "getConnectorCatalog",
        {},
        principal,
      )) as ConnectorCatalogEntry[],
    list: <K extends keyof ProjectLists>(kind: K, draftId?: string) =>
      followPages<ProjectLists[K]>(
        async (paginationOpts) =>
          (await app.execute(
            LIST_OPERATIONS[kind],
            { paginationOpts },
            { ...principal, ...(draftId === undefined ? {} : { draftId }) },
          )) as never,
      ),
    queryRows: async (dataFrameId, page) =>
      (await app.execute(
        "queryDataFrame",
        { dataFrameId, ...page, audience: "agent" },
        principal,
      )) as RowPage,
    requestColumnReview: async (request) =>
      (await app.execute(
        "requestColumnReview",
        request,
        principal,
      )) as ColumnReviewResult,
    stageDraft: options.stageDraft,
  };

  return SHARED_TOOLS.map((tool) => ({
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: tool.inputSchema as unknown as TSchema,
    outputSchema: tool.outputSchema as unknown as TSchema,
    annotations: {
      readOnlyHint: tool.annotations.readOnlyHint,
      destructiveHint: false,
      idempotentHint:
        tool.annotations.idempotentHint ?? tool.annotations.readOnlyHint,
      openWorldHint: false,
    },
    async execute(args) {
      const result = await tool.run(port, await withDraft(tool, args));
      return {
        content: [{ type: "text", text: resultText(result) }],
        structuredContent: result,
      };
    },
  }));

  async function withDraft(tool: SharedTool, args: unknown): Promise<unknown> {
    const properties = tool.inputSchema.properties as Record<string, unknown>;
    if (!("draftId" in properties) || typeof args !== "object" || !args)
      return args;
    const named = (args as { draftId?: unknown }).draftId;
    if (named !== undefined && typeof named !== "string") return args;
    const draftId = await options.resolveDraft(named);
    return draftId === undefined ? args : { ...args, draftId };
  }
}

/** Clients that read only text get the same answer as structured clients. */
function resultText(result: Record<string, unknown>): string {
  return JSON.stringify(result);
}

const CONFIRM_AFTER_MS = [250, 1000, 3000];

/**
 * Asks again while the host cannot tell whether a batch was saved. `save` must
 * send the same operation id each time, so the batch is saved at most once.
 */
export async function confirmed<T>(save: () => Promise<T>): Promise<T> {
  for (const delay of CONFIRM_AFTER_MS) {
    try {
      return await save();
    } catch (error) {
      if (!(error instanceof HostBatchOutcomeUnknownError)) throw error;
    }
    await sleep(delay);
  }
  return save();
}

/**
 * An unconfirmed batch of generated ids cannot be retried by calling the tool
 * again, which would generate new ones, so the agent has to look first.
 */
export function unconfirmedProposal(error: unknown): unknown {
  return error instanceof HostBatchOutcomeUnknownError
    ? new Error(
        "DashFrame could not confirm whether this proposal was saved. It may " +
          "still arrive, so proposing it again can leave a duplicate. Check " +
          "list_drafts and read_draft first.",
        { cause: error },
      )
    : error;
}
