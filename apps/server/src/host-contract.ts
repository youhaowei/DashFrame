import type { hostOperations } from "./host/registry";

/** HTTP operations whose execution requires the native DashFrame host. */
export type HostOperationName =
  | "commitBatch"
  | "draftBatch"
  | "ingestLocalDataFrame"
  | "queryDataFrame"
  | "measureFrameDensity"
  | "requestColumnReview"
  | "profileDataFrame"
  | "countTableColumns"
  | "removeDataFrameEntry"
  | "clearTableCachedData"
  | "clearAllData"
  | "getOrCreateDataSource"
  | "fetchData"
  | "refreshDataTable"
  | "runInsight"
  | "getConnectorCatalog"
  | "prepareRemoteDataTable"
  | "listNotionDatabases"
  | "listPostgresTables"
  | "listBigQueryTables"
  | "listRestTables"
  | "listGa4Properties"
  | "getConnectorSetupSession"
  | "startConnectorSetup"
  | "cancelConnectorSetup"
  | "getAccessConnectionInfo"
  | "getAccessCapabilities"
  | "listAccessCredentials"
  | "issueAccessCredential"
  | "revokeAccessCredential"
  | "listAgentGrants"
  | "revokeAgentGrant";

type Handler<K extends HostOperationName> = (typeof hostOperations)[K]["run"];
export type HostOperationArgs<K extends HostOperationName> = Parameters<
  Handler<K>
>[1];
export type HostOperationResult<K extends HostOperationName> = Awaited<
  ReturnType<Handler<K>>
>;
