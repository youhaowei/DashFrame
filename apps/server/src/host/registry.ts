import { z } from "zod";
import { COMMAND_PATHS } from "@dashframe/types";
import type { HostContext } from "./context";
import { requireUser } from "./context";
import { executeHostCommandBatch } from "./commands";
import * as access from "./access-credentials";
import * as connectors from "./connectors";
import * as setup from "./connector-setup";
import { getConnectorCatalog } from "./connector-catalog";
import { frameDensitySchema, measureFrameDensity } from "./chart-density";
import { audienceSchema, isAgentRead, runForAgent } from "./agent-access";
import { requestColumnReview } from "./column-review";
import { countTableColumns, profileDataFrame } from "./column-profile";
import { queryDataFrame } from "./data-frame-query";
import { ingestLocalDataFrame } from "./local-ingest";
import {
  removeDataFrameEntry,
  clearAllData,
  clearTableCachedData,
} from "./frame-cleanup";
import {
  createDataFetchFunctions,
  type HeldColumns,
  insightPresentationSchema,
} from "./data-fetch";
import { createProductionFetchExecutor } from "./data-fetch/production";

const empty = z.object({}).strict();
const id = z.object({ id: z.string().uuid() }).strict();
const sourceId = z.object({ dataSourceId: z.string().uuid() }).strict();
const fetchOperations = createDataFetchFunctions(
  createProductionFetchExecutor(),
);
function operation<Input, Result>(
  schema: z.ZodType<Input>,
  run: (ctx: HostContext, input: Input) => Promise<Result>,
) {
  return {
    schema,
    run,
    execute: (ctx: HostContext, input: unknown) =>
      run(ctx, schema.parse(input)),
  };
}
const batch = z
  .object({
    operationId: z.string().uuid().optional(),
    commands: z
      .array(
        z.object({
          id: z.string().optional(),
          path: z.string(),
          args: z.unknown(),
        }),
      )
      .max(256),
  })
  .strict();

export const hostOperations = {
  commitBatch: operation(batch, async (ctx, input) => {
    requireUser(ctx);
    const result = await executeHostCommandBatch(ctx, input, "commit");
    if (!result || !("mode" in result) || result.mode !== "commit")
      throw new Error("Unexpected host commit result");
    return result;
  }),
  draftBatch: operation(
    batch.extend({
      draftId: z.string().uuid().optional(),
      agent: z.string().optional(),
      intent: z.string().optional(),
    }),
    async (ctx, input) => {
      // A key the owner named says who this is better than the client does.
      const agent = (await access.credentialName(ctx)) ?? input.agent;
      const result = await executeHostCommandBatch(
        ctx,
        { ...input, ...(agent ? { agent } : {}) },
        "draft",
      );
      if (!result || !("draftId" in result))
        throw new Error("Unexpected host draft result");
      return result;
    },
  ),
  getOrCreateDataSource: operation(
    z
      .object({ id: z.string().uuid(), type: z.string(), name: z.string() })
      .strict(),
    async (ctx, input) => {
      requireUser(ctx);
      const result = await ctx.metadata.commitBatch(ctx.principal, [
        { path: COMMAND_PATHS.GetOrCreateDataSource, args: input },
      ]);
      return result.results[0]?.value;
    },
  ),
  ingestLocalDataFrame: operation(
    z
      .object({
        dataTableId: z.string().uuid(),
        arrow: z.custom<Uint8Array>((value) => value instanceof Uint8Array),
        primaryKey: z.unknown().optional(),
        replacement: z.unknown().optional(),
        operationId: z.string().uuid().optional(),
      })
      .strict(),
    ingestLocalDataFrame,
  ),
  queryDataFrame: operation(
    z
      .object({
        dataFrameId: z.string().uuid(),
        offset: z.unknown().optional(),
        limit: z.unknown().optional(),
        sort: z.unknown().optional(),
        audience: audienceSchema,
      })
      .strict(),
    queryDataFrame,
  ),
  measureFrameDensity: operation(frameDensitySchema, measureFrameDensity),
  requestColumnReview: operation(
    z
      .object({
        tableId: z.string().uuid(),
        fieldIds: z.array(z.string().min(1)).min(1).max(100),
        reason: z.string().trim().min(1).max(300),
      })
      .strict(),
    requestColumnReview,
  ),
  profileDataFrame: operation(
    z.object({ dataFrameId: z.string().uuid() }).strict(),
    profileDataFrame,
  ),
  countTableColumns: operation(
    z.object({ dataTableId: z.string().uuid() }).strict(),
    countTableColumns,
  ),
  removeDataFrameEntry: operation(id, removeDataFrameEntry),
  clearTableCachedData: operation(
    z
      .object({
        tableId: z.string().uuid(),
        expectedDataFrameId: z.string().uuid(),
      })
      .strict(),
    clearTableCachedData,
  ),
  clearAllData: operation(empty, clearAllData),
  fetchData: operation(
    z
      .object({
        insight: z.unknown(),
        presentation: insightPresentationSchema.optional(),
        exclusive: z.literal(true).optional(),
        audience: audienceSchema,
      })
      .strict(),
    async (ctx, { audience, ...input }) => {
      const run = (omit?: HeldColumns) =>
        fetchOperations.fetchData(ctx, { ...input, omit });
      return isAgentRead(ctx, audience) ? runForAgent(ctx, run) : run();
    },
  ),
  refreshDataTable: operation(
    z.object({ tableId: z.string().uuid() }).strict(),
    fetchOperations.refreshDataTable,
  ),
  runInsight: operation(
    z
      .object({
        insightId: z.string().uuid(),
        runtime: z.unknown().optional(),
        presentation: insightPresentationSchema.optional(),
        sampleRows: z.number().int().min(1).max(500).optional(),
        audience: audienceSchema,
      })
      .strict(),
    async (ctx, { audience, ...input }) => {
      const run = (omit?: HeldColumns) =>
        fetchOperations.runInsight(ctx, { ...input, omit });
      return isAgentRead(ctx, audience) ? runForAgent(ctx, run) : run();
    },
  ),
  getConnectorCatalog: operation(empty, getConnectorCatalog),
  prepareRemoteDataTable: operation(id, connectors.prepareRemoteDataTable),
  listNotionDatabases: operation(sourceId, connectors.listNotionDatabases),
  listPostgresTables: operation(sourceId, connectors.listPostgresTables),
  listBigQueryTables: operation(sourceId, connectors.listBigQueryTables),
  listRestTables: operation(sourceId, connectors.listRestTables),
  listGa4Properties: operation(sourceId, connectors.listGa4Properties),
  getAccessCapabilities: operation(empty, access.getAccessCapabilities),
  getAccessConnectionInfo: operation(empty, access.getAccessConnectionInfo),
  listAccessCredentials: operation(empty, access.listAccessCredentials),
  issueAccessCredential: operation(
    z.object({ name: z.string() }).strict(),
    access.issueAccessCredential,
  ),
  revokeAccessCredential: operation(id, access.revokeAccessCredential),
  listAgentGrants: operation(empty, access.listAgentGrants),
  revokeAgentGrant: operation(id, access.revokeAgentGrant),
  startConnectorSetup: operation(
    z
      .object({
        connectorId: z.string(),
        requestedName: z.string(),
        reconnectDataSourceId: z.string().uuid().optional(),
      })
      .strict(),
    setup.startConnectorSetup,
  ),
  getConnectorSetupSession: operation(
    z
      .object({
        sessionId: z.string().uuid(),
        publicResume: z.boolean().optional(),
      })
      .strict(),
    setup.getConnectorSetupSession,
  ),
  cancelConnectorSetup: operation(
    z.object({ sessionId: z.string().uuid() }).strict(),
    setup.cancelConnectorSetup,
  ),
};

export function hostOperationByName(name: string) {
  return Object.hasOwn(hostOperations, name)
    ? hostOperations[name as keyof typeof hostOperations]
    : undefined;
}
