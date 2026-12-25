import { internal } from "@dashframe/convex-backend/api";
import type { LocalConvex } from "@dashframe/convex-local";
import type { FunctionArgs } from "convex/server";
import type { Field } from "@dashframe/types";
import {
  ImportPublicationRejectedError,
  collectPages,
  importPublicationRejection,
  untilComplete,
  type HostMetadata,
  type LocalRecoveryMetadata,
} from "./metadata";

/** Translate host domain operations to private, generated Convex functions. */
export function createHostMetadata(
  client: LocalConvex["internalClient"],
  workspaceId: string,
): HostMetadata & LocalRecoveryMetadata {
  return {
    prepareHostBatch: (input) =>
      client.mutation(
        internal.host.prepareHostBatch,
        wire({ workspaceId, ...input }) as FunctionArgs<
          typeof internal.host.prepareHostBatch
        >,
      ),
    executeHostBatch: (input) =>
      client.mutation(
        internal.host.executeHostBatchChecked,
        wire({ workspaceId, ...input }) as FunctionArgs<
          typeof internal.host.executeHostBatchChecked
        >,
      ),
    getHostBatch: (input) =>
      client.query(
        internal.host.getHostBatch,
        wire({ workspaceId, ...input }) as FunctionArgs<
          typeof internal.host.getHostBatch
        >,
      ),
    settleHostBatch: (input) =>
      client.mutation(
        internal.host.settleHostBatch,
        wire({ workspaceId, ...input }) as FunctionArgs<
          typeof internal.host.settleHostBatch
        >,
      ),
    listPendingHostBatches: (input) =>
      client.query(
        internal.host.listPendingHostBatches,
        wire({ workspaceId, ...input }) as FunctionArgs<
          typeof internal.host.listPendingHostBatches
        >,
      ),
    listCleanup: (input) =>
      client.query(
        internal.host.listCleanup,
        wire({ workspaceId, ...input }) as FunctionArgs<
          typeof internal.host.listCleanup
        >,
      ),
    claimCleanup: (input) =>
      client.mutation(
        internal.host.claimCleanup,
        wire({ workspaceId, ...input }) as FunctionArgs<
          typeof internal.host.claimCleanup
        >,
      ),
    ackCleanup: (input) =>
      client.mutation(
        internal.host.ackCleanup,
        wire({ workspaceId, ...input }) as FunctionArgs<
          typeof internal.host.ackCleanup
        >,
      ),
    expireServerSessionFrames: (input) =>
      client.mutation(internal.host.expireServerSessionFrames, {
        workspaceId,
        ...input,
      }),

    beginLocalImport: (input) =>
      client.mutation(internal.host.beginLocalImport, {
        workspaceId,
        ...input,
      }),
    getLocalImport: (input) =>
      client.query(internal.host.getLocalImport, { workspaceId, ...input }),
    cancelLocalImport: (input) =>
      client.mutation(internal.host.cancelLocalImport, {
        workspaceId,
        ...input,
      }),
    getOperation: (operationId) =>
      client.query(internal.host.getOperation, { workspaceId, operationId }),
    connectorSetup: {
      get: (id) =>
        client.query(internal.connectorSetup.get, { workspaceId, id }),
      findByNonce: (stateNonceHash) =>
        client.query(internal.connectorSetup.findByNonce, {
          workspaceId,
          stateNonceHash,
        }),
      insert: async (row) => {
        await client.mutation(internal.connectorSetup.insert, {
          workspaceId,
          row,
        });
      },
      compareAndSwap: (id, expected, patch) =>
        client.mutation(internal.connectorSetup.compareAndSwap, {
          workspaceId,
          id,
          expected,
          patch,
        }),
      list: (cursor) =>
        client.query(internal.connectorSetup.list, {
          workspaceId,
          paginationOpts: { cursor, numItems: 100 },
        }),
      delete: (id, updatedBefore) =>
        client.mutation(internal.connectorSetup.remove, {
          workspaceId,
          id,
          updatedBefore,
        }),
      getDataSourceKind: async (id) =>
        (await client.query(internal.host.getDataSource, { workspaceId, id }))
          ?.kind ?? null,
    },
    getDataSource: (id) =>
      client.query(internal.host.getDataSource, { workspaceId, id }),
    getDataTable: (id) =>
      client.query(internal.host.getDataTable, { workspaceId, id }),
    requestColumnReview: (input) =>
      client.mutation(internal.host.requestColumnReview, {
        workspaceId,
        ...input,
      }),
    getDataFrame: (id) =>
      client.query(internal.host.getDataFrame, { workspaceId, id }),
    getInsight: (id, principal) =>
      client.query(internal.host.getInsight, { workspaceId, id, principal }),
    listDataTableResources: (dataSourceId, cursor) =>
      client.query(internal.host.listDataTableResources, {
        workspaceId,
        dataSourceId,
        paginationOpts: { cursor, numItems: 500 },
      }),
    listDataFramesByInsight: (insightId) =>
      collectPages((cursor) =>
        client.query(internal.host.listDataFramesByInsight, {
          workspaceId,
          insightId,
          paginationOpts: { cursor, numItems: 500 },
        }),
      ),
    listDataFrames: () =>
      collectPages((cursor) =>
        client.query(internal.host.listDataFrames, {
          workspaceId,
          paginationOpts: { cursor, numItems: 500 },
        }),
      ),
    removeDataFrame: async (id) => {
      await client.mutation(internal.host.removeDataFrame, { workspaceId, id });
    },
    clearTableCachedData: (input) =>
      client.mutation(internal.host.clearTableCachedData, {
        workspaceId,
        ...input,
      }),
    clearAllData: () =>
      untilComplete(() =>
        client.mutation(internal.host.clearAllData, { workspaceId }),
      ),
    commitImportedFrame: async (input) => {
      try {
        await client.mutation(
          internal.host.commitImportedFrame,
          wire({ workspaceId, ...input }) as FunctionArgs<
            typeof internal.host.commitImportedFrame
          >,
        );
      } catch (error) {
        const rejection = importPublicationRejection(error);
        if (rejection)
          throw new ImportPublicationRejectedError(rejection, { cause: error });
        throw error;
      }
    },
    publishMaterialization: async (value) => {
      await client.mutation(
        internal.host.publishMaterialization,
        wire({ workspaceId, value }) as FunctionArgs<
          typeof internal.host.publishMaterialization
        >,
      );
    },
    revokeCredential: async (credentialId) => {
      await client.mutation(internal.host.revokeCredential, {
        workspaceId,
        credentialId,
      });
    },
    replaceDataSourceConfig: async (input) => {
      await client.mutation(
        internal.host.replaceDataSourceConfig,
        wire({ workspaceId, ...input }) as FunctionArgs<
          typeof internal.host.replaceDataSourceConfig
        >,
      );
    },
    prepareRemoteDataTable: async (input) =>
      (await client.mutation(
        internal.host.prepareRemoteDataTable,
        wire({ workspaceId, ...input }) as FunctionArgs<
          typeof internal.host.prepareRemoteDataTable
        >,
      )) as unknown as Field[],
    commitBatch: (principal, commands) =>
      client.mutation(
        internal.host.commitBatch,
        wire({ workspaceId, principal, commands }) as FunctionArgs<
          typeof internal.host.commitBatch
        >,
      ),
    draftBatch: (principal, commands, draftId) =>
      client.mutation(
        internal.host.draftBatch,
        wire({ workspaceId, principal, commands, draftId }) as FunctionArgs<
          typeof internal.host.draftBatch
        >,
      ),
  };
}

/** Drop optional JS undefined fields at the JSON transport boundary. */
function wire(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}
