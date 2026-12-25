import { expect, expectTypeOf, it, vi } from "vite-plus/test";
import type { HostOperationName } from "../host-contract";
import type { HostContext } from "./context";
import { hostOperations } from "./registry";

const id = "00000000-0000-4000-8000-000000000001";
const cases = {
  commitBatch: { input: { commands: [] } },
  draftBatch: {
    input: { commands: [] },
    openToService:
      "Services may propose commands through principal-owned drafts.",
  },
  getOrCreateDataSource: { input: { id, type: "csv", name: "Source" } },
  ingestLocalDataFrame: { input: { dataTableId: id, arrow: new Uint8Array() } },
  queryDataFrame: {
    input: { dataFrameId: id },
    openToService:
      "API clients may read bounded pages of project-owned frames.",
  },
  measureFrameDensity: {
    input: {
      dataFrameId: id,
      visualizationType: "barY",
      x: { column: "x" },
      y: { column: "y" },
    },
    openToService: "Agents may count the marks a drafted chart would draw.",
  },
  requestColumnReview: {
    input: { tableId: id, fieldIds: [id], reason: "Totals by region" },
    openToService: "Agents may ask a person to classify columns.",
  },
  profileDataFrame: { input: { dataFrameId: id } },
  countTableColumns: {
    input: { dataTableId: id },
    openToService:
      "Agents may read empty and distinct counts of cleared columns.",
  },
  removeDataFrameEntry: { input: { id } },
  clearTableCachedData: { input: { tableId: id, expectedDataFrameId: id } },
  clearAllData: { input: {} },
  fetchData: {
    input: { insight: { baseTableId: id, selectedFields: [], metrics: [] } },
    openToService:
      "API clients may materialize unsaved previews from persisted sources.",
  },
  refreshDataTable: {
    input: { tableId: id },
    openToService:
      "API clients may refresh a persisted source without retaining a preview.",
  },
  runInsight: {
    input: { insightId: id },
    openToService: "API clients may execute saved Insight definitions.",
  },
  getConnectorCatalog: {
    input: {},
    openToService: "Connector descriptors are public catalog metadata.",
  },
  prepareRemoteDataTable: { input: { id } },
  listNotionDatabases: {
    input: { dataSourceId: id },
    openToService:
      "API clients may discover databases through host-owned connector credentials.",
  },
  listPostgresTables: {
    input: { dataSourceId: id },
    openToService:
      "API clients may discover tables through host-owned connector credentials.",
  },
  listBigQueryTables: {
    input: { dataSourceId: id },
    openToService:
      "API clients may discover tables through host-owned connector credentials.",
  },
  listRestTables: {
    input: { dataSourceId: id },
    openToService:
      "API clients may discover tables of a saved source; the address stays host-checked.",
  },
  listGa4Properties: {
    input: { dataSourceId: id },
    openToService:
      "API clients may discover properties through host-owned connector credentials.",
  },
  getAccessCapabilities: {
    input: {},
    openToService:
      "Services may discover that they cannot manage access credentials.",
  },
  getAccessConnectionInfo: { input: {} },
  listAccessCredentials: { input: {} },
  issueAccessCredential: { input: { name: "Bot" } },
  revokeAccessCredential: { input: { id } },
  listAgentGrants: { input: {} },
  revokeAgentGrant: { input: { id } },
  startConnectorSetup: {
    input: { connectorId: "notion", requestedName: "Source" },
  },
  getConnectorSetupSession: { input: { sessionId: id } },
  cancelConnectorSetup: { input: { sessionId: id } },
} satisfies Record<
  keyof typeof hostOperations,
  { input: unknown; openToService?: string }
>;

it("classifies the entire host registry and keeps the HTTP name union in sync", () => {
  expect(Object.keys(cases).sort()).toEqual(Object.keys(hostOperations).sort());
  expectTypeOf<HostOperationName>().toEqualTypeOf<
    keyof typeof hostOperations
  >();
});

it.each(Object.entries(hostOperations))(
  "%s enforces its service principal boundary before accessing host capabilities",
  async (name, operation) => {
    const touched = vi.fn(() => {
      throw new Error("metadata touched");
    });
    // No capability can read, write, or start a real resource in this fixture.
    const unavailable = new Proxy({}, { get: touched });
    const ctx: HostContext = {
      principal: { kind: "service", credentialId: "bot" },
      metadata: unavailable as HostContext["metadata"],
      getServerEndpoint: touched,
      cleanupResources: touched,
      accessCredentials: unavailable as HostContext["accessCredentials"],
      vault: unavailable as HostContext["vault"],
      googleOAuth: unavailable as HostContext["googleOAuth"],
      application: unavailable as HostContext["application"],
      dataFrameStorage: unavailable as HostContext["dataFrameStorage"],
      dataPlaneRuntime: unavailable as HostContext["dataPlaneRuntime"],
    };
    const entry = cases[name as keyof typeof cases];
    // Validation is a separate boundary: malformed fixtures must not look like permission evidence.
    expect(operation.schema.safeParse(entry.input).success).toBe(true);
    const result = Promise.resolve().then(() =>
      operation.execute(ctx, entry.input),
    );
    if ("openToService" in entry) {
      const message = await result.then(
        () => "",
        (error: unknown) =>
          error instanceof Error ? error.message : String(error),
      );
      expect(message).not.toContain("FORBIDDEN");
      // "Not FORBIDDEN" alone is vacuous for a handler that throws elsewhere:
      // prove the service call either completed or reached a host capability.
      // (fetchData/runInsight return safe failure DTOs, so the capability
      // touch is the only evidence they got past the guard.)
      expect(message === "" || touched.mock.calls.length > 0).toBe(true);
    } else {
      await expect(result).rejects.toThrow("FORBIDDEN");
      expect(touched).not.toHaveBeenCalled();
    }
  },
);
