/// <reference types="vite/client" />
/**
 * MCP protocol round trips through the real SDK and Hono route, backed by native
 * Convex transactions. The test-only metadata gateway is not the host HTTP API;
 * app.test.ts covers host startup, credential issuance, CORS, and authentication.
 */
import { ApiAccessCredentials, CREDENTIAL_CLASS } from "@dashframe/server-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  InMemoryMappingStore,
  SecretRegistry,
  SecretVault,
  TestBackend,
} from "@wystack/secret-vault";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { Hono } from "hono";
import { convexTest } from "convex-test";
import { makeFunctionReference } from "convex/server";
import { ConvexError, type Value } from "convex/values";
import { isPrincipal, type Principal } from "@wystack/identity";
import schema from "@dashframe/convex-backend/schema";
import { api } from "@dashframe/convex-backend/api";
import { fieldIdToColumnAlias } from "@dashframe/engine";
import { cmd, type Field } from "@dashframe/types";
import type { ApplicationOperations } from "../host/application";
import type { HostContext } from "../host/context";
import { createDataFetchFunctions } from "../host/data-fetch";
import { productionMaterializerDependencies } from "../host/data-fetch/production";
import { CHART_APP_URI, DRAFT_APP_URI } from "./chart-app";
import { REPORT_APP_URI } from "./report-app";
import { createMcpRoute, type McpMode } from "./route";
import { createMcpTools } from "./tools";
import { VIEW_MIME_TYPE } from "./view-shell";

const USER_TOKEN = "mcp-test-user-token";
const modules = import.meta.glob(
  "../../../../packages/convex-backend/convex/**/*.ts",
);
const makeNative = () => convexTest(schema, modules);
const userPrincipal: Principal = { kind: "user", userId: "local-user" };

function bearer(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}

function writeDashboard(client: Client, name: string) {
  return client.callTool({
    name: "draft_batch",
    arguments: {
      commands: [
        {
          type: "CreateDashboard",
          args: { id: crypto.randomUUID(), name },
        },
      ],
    },
  });
}

/** The vault is shared by the access-credential store and server fixture. */
function makeVault(rootDir: string): {
  vault: SecretVault;
  accessCredentials: ApiAccessCredentials;
} {
  const registry = new SecretRegistry();
  registry.register("test", new TestBackend(), { fallback: true });
  registry.setClassDefault(CREDENTIAL_CLASS.ServeToken, "test");
  const vault = new SecretVault(registry, new InMemoryMappingStore());
  return { vault, accessCredentials: new ApiAccessCredentials(vault, rootDir) };
}

/** Text of a tool result, joined across content blocks. */
function resultText(result: unknown): string {
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) =>
      typeof (block as { text?: unknown }).text === "string"
        ? (block as { text: string }).text
        : "",
    )
    .join("\n");
}

/**
 * A rejected tool call comes back as an isError result the agent can read, not
 * as a thrown JSON-RPC error, so this asserts on the result rather than a
 * rejection.
 */
async function expectToolError(
  client: Client,
  name: string,
  args: Record<string, unknown>,
  message: RegExp,
): Promise<void> {
  const result = await client.callTool({ name, arguments: args });
  expect(result.isError).toBe(true);
  expect(resultText(result)).toMatch(message);
}

describe("MCP route", () => {
  let root = "";
  let native: ReturnType<typeof makeNative>;
  let server: { url: string; fetch: (request: Request) => Promise<Response> };
  let serviceToken: string;
  let accessCredentials: ApiAccessCredentials;

  const fetch = (input: string | URL, init?: RequestInit) =>
    server.fetch(new Request(input, init));

  function application(
    bound?: Principal,
    dataHandler?: (name: string, input: unknown) => Promise<unknown>,
  ): ApplicationOperations {
    return {
      forPrincipal: (principal) => application(principal, dataHandler),
      async execute(name, input, context) {
        const principal = bound ?? context?.principal;
        if (!isPrincipal(principal)) throw new Error("Unauthorized");
        const client = native.withIdentity({
          subject:
            principal.kind === "user"
              ? principal.userId
              : principal.credentialId,
          issuer: "https://mcp.test",
          workspaceId: "mcp-workspace",
          principalKind: principal.kind,
          ...(principal.kind === "user"
            ? { userId: principal.userId }
            : { credentialId: principal.credentialId }),
        });
        if (["fetchData", "runInsight", "queryDataFrame"].includes(name)) {
          if (dataHandler) return dataHandler(name, input);
          // Host data-plane failure DTO: exercise the MCP privacy projection,
          // without inventing a DuckDB or provider fixture in a protocol suite.
          return name === "queryDataFrame"
            ? {
                status: "failed",
                code: "FRAME_NOT_FOUND",
                message: "The requested DataFrame is unavailable.",
              }
            : {
                status: "failed",
                code: "FRAME_UNAVAILABLE",
                message: "The requested DataFrame is unavailable.",
                diagnosticId: "private-id",
                sourceGenerations: ["private-generation"],
              };
        }
        const args = {
          ...(input as Record<string, Value>),
          ...(context?.draftId ? { draftId: context.draftId } : {}),
        };
        // Native metadata fixture: the durable operation ID belongs to the
        // host journal, exercised through the real dispatcher in retry.test.ts.
        delete (args as Record<string, Value>).operationId;
        const mutations = [
          "draftBatch",
          "amendDraft",
          "sendDraftBack",
          "discardDraft",
          "commitBatch",
          "reviseDraft",
          "publishDraft",
        ];
        const result = mutations.includes(name)
          ? client.mutation(
              makeFunctionReference<"mutation", Record<string, Value>, unknown>(
                `app:${name}`,
              ),
              args,
            )
          : client.query(
              makeFunctionReference<"query", Record<string, Value>, unknown>(
                `app:${name}`,
              ),
              args,
            );
        // These two reach Convex over plain HTTP, which keeps a refusal's text
        // in `data` only; draft_batch goes through the host journal instead.
        return result.catch((error: unknown) => {
          if (
            error instanceof ConvexError &&
            ["amendDraft", "getDraft"].includes(name)
          )
            error.message = "[Request ID: test] Server Error";
          throw error;
        });
      },
    };
  }

  async function start(
    mode: McpMode,
    sessionOptions: {
      mcpMaxStatefulSessions?: number;
      mcpStatefulSessionTtlMs?: number;
      mcpSessionNow?: () => number;
      dataHandler?: (name: string, input: unknown) => Promise<unknown>;
    } = {},
  ): Promise<void> {
    if (root !== "") rmSync(root, { recursive: true, force: true });
    root = mkdtempSync(join(tmpdir(), "dashframe-mcp-"));
    native = makeNative();
    accessCredentials = makeVault(join(root, "credentials")).accessCredentials;
    serviceToken = (await accessCredentials.issue("MCP integration test"))
      .token;
    const resolveContext = async (request: Request) => {
      const token = request.headers
        .get("Authorization")
        ?.replace(/^Bearer /, "");
      if (token === USER_TOKEN) return { principal: userPrincipal };
      const credentialId = token
        ? await accessCredentials.authenticate(token)
        : null;
      if (!credentialId) throw new Error("Unauthorized");
      return { principal: { kind: "service" as const, credentialId } };
    };
    const app = application(undefined, sessionOptions.dataHandler);
    const http = new Hono();
    http.all(
      "/mcp",
      createMcpRoute({
        app,
        mode,
        resolveContext,
        maxStatefulSessions: sessionOptions.mcpMaxStatefulSessions,
        statefulSessionTtlMs: sessionOptions.mcpStatefulSessionTtlMs,
        now: sessionOptions.mcpSessionNow,
      }),
    );
    // Only native operations are exposed here to arrange/inspect state. This
    // gateway intentionally makes no claim about production host URL wiring.
    http.all("/test/native/:operation", async (c) => {
      const context = await resolveContext(c.req.raw);
      const input: unknown =
        c.req.method === "GET"
          ? JSON.parse(c.req.query("args") ?? "{}")
          : await c.req.json();
      try {
        return c.json({
          data: await app.execute(c.req.param("operation"), input, context),
        });
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Operation failed";
        return c.json(
          { error: message },
          /permission|forbidden/i.test(message) ? 403 : 400,
        );
      }
    });
    server = {
      url: "http://mcp.test",
      fetch: async (request) => http.fetch(request),
    };
  }

  beforeEach(async () => {
    await start("stateless");
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    root = "";
  });

  async function connect(token = serviceToken): Promise<{
    client: Client;
    transport: StreamableHTTPClientTransport;
  }> {
    const client = new Client({ name: "dashframe-mcp-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(
      new URL(`${server!.url}/mcp`),
      {
        requestInit: { headers: bearer(token) },
        fetch: async (input, init) => server.fetch(new Request(input, init)),
      },
    );
    try {
      await client.connect(transport);
    } catch (error) {
      await transport.close().catch(() => undefined);
      throw error;
    }
    return { client, transport };
  }

  it("validates and reads one snapshotted stateful draft handle", async () => {
    const originalDraftId = crypto.randomUUID();
    const replacementDraftId = crypto.randomUUID();
    const requestContext = {
      principal: { kind: "service" as const, credentialId: "test" },
      draftId: originalDraftId,
    };
    let checks = 0;
    const readDraftIds: unknown[] = [];
    const fakeApp: ApplicationOperations = {
      forPrincipal() {
        return this;
      },
      async execute(path, _args, context) {
        if (path === "listDrafts")
          return [
            { draftId: checks++ === 0 ? originalDraftId : replacementDraftId },
          ];
        readDraftIds.push(context?.draftId);
        requestContext.draftId = replacementDraftId;
        return { page: [], isDone: true, continueCursor: "" };
      },
    };
    const tool = createMcpTools(fakeApp, requestContext, "stateful").find(
      (candidate) => candidate.name === "find_nodes",
    );
    await expect(tool!.execute({})).rejects.toThrow(/^draft unavailable: /i);
    expect(readDraftIds.length).toBeGreaterThan(0);
    expect(new Set(readDraftIds)).toEqual(new Set([originalDraftId]));
    expect(checks).toBe(2);
  });

  it("keeps the session's draft when checking it fails", async () => {
    const draftId = crypto.randomUUID();
    const context = {
      principal: { kind: "service" as const, credentialId: "test" },
      draftId,
    };
    const app: ApplicationOperations = {
      forPrincipal() {
        return this;
      },
      async execute() {
        throw new Error("Backend unreachable");
      },
    };
    const propose = createMcpTools(app, context, "stateful").find(
      ({ name }) => name === "propose_dashboard",
    );
    await expect(
      propose!.execute({ name: "Sales", items: [{ note: "Revenue" }] }),
    ).rejects.toThrow("Backend unreachable");
    expect(context.draftId).toBe(draftId);
  });

  it("renders only a bounded, authorized frame preview without leaking frame internals", async () => {
    const dataFrameId = crypto.randomUUID();
    const dateFieldId = crypto.randomUUID();
    const usersFieldId = crypto.randomUUID();
    const extraFields = Array.from({ length: 99 }, (_, index) => ({
      id: crypto.randomUUID(),
      name: `extra_${index}`,
      type: "string",
    }));
    const providerId = crypto.randomUUID();
    const fakeProjectPath = `/private/project/${crypto.randomUUID()}.arrow`;
    const queryCalls: unknown[] = [];
    const fakeApp: ApplicationOperations = {
      forPrincipal() {
        return this;
      },
      async execute(path: string, args: unknown) {
        if (path === "getDataFrameEntry") {
          return {
            id: dataFrameId,
            insightId: crypto.randomUUID(),
            currentInsightResult: false,
            lastRefreshedAt: 1_723_000_000_000,
            sourceId: providerId,
            storage: { type: "file", key: fakeProjectPath },
            analysis: { credentialRef: `secret:${crypto.randomUUID()}` },
          };
        }
        if (path === "queryDataFrame") {
          queryCalls.push(args);
          return {
            status: "ready",
            schema: [
              { id: dateFieldId, name: "date", type: "date" },
              { id: usersFieldId, name: "users", type: "number" },
              ...extraFields,
            ],
            rows: [
              { date: 1_786_406_400_000, users: 42 },
              { date: 1_786_492_800_000, users: 51 },
            ],
            totalCount: 2,
            page: { offset: 0, limit: 50, returned: 2 },
          };
        }
        throw new Error(`Unexpected call: ${path}`);
      },
    };
    const tool = createMcpTools(
      fakeApp,
      { principal: { kind: "service", credentialId: "test" } },
      "stateless",
    ).find((candidate) => candidate.name === "render_data_frame");

    const result = await tool!.execute({ dataFrameId });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      status: "ready",
      report: {
        title: "DashFrame data report",
        view: "table",
        dataFrameId,
        columnCount: 101,
        rows: [
          { [dateFieldId]: 1_786_406_400_000, [usersFieldId]: 42 },
          { [dateFieldId]: 1_786_492_800_000, [usersFieldId]: 51 },
        ],
        totalCount: 2,
        freshness: { state: "stale", fetchedAt: 1_723_000_000_000 },
        page: { offset: 0, limit: 50, returned: 2 },
      },
    });
    expect(result.structuredContent).toBeDefined();
    expect(
      (result.structuredContent!.report as { schema: unknown[] }).schema,
    ).toHaveLength(100);
    const serialized = JSON.stringify(result);
    expect(serialized.includes(providerId)).toBe(false);
    expect(serialized.includes(fakeProjectPath)).toBe(false);
    expect(serialized.includes("secret:")).toBe(false);
    expect(queryCalls[0]).toEqual({
      dataFrameId,
      offset: 0,
      limit: 10,
      audience: "agent",
    });

    await expect(
      tool!.execute({ dataFrameId, view: "chart" }),
    ).resolves.toMatchObject({
      structuredContent: { status: "ready", report: { view: "chart" } },
    });
  });

  it("keeps server-private frame metadata out of read_artifact", async () => {
    const dataFrameId = crypto.randomUUID();
    const insightId = crypto.randomUUID();
    const fieldId = crypto.randomUUID();
    const sourceId = crypto.randomUUID();
    const definitionId = crypto.randomUUID();
    const storageKey = `/private/project/${crypto.randomUUID()}.arrow`;
    const secretRef = `secret:${crypto.randomUUID()}`;
    const fakeApp: ApplicationOperations = {
      forPrincipal() {
        return this;
      },
      async execute(path: string) {
        if (path !== "getDataFrameEntry")
          throw new Error(`Unexpected read: ${path}`);
        return {
          id: dataFrameId,
          name: "Revenue result",
          insightId,
          fieldIds: [fieldId],
          rowCount: 12,
          columnCount: 1,
          createdAt: 1_723_000_000_000,
          lastRefreshedAt: 1_723_000_001_000,
          currentInsightResult: true,
          storage: { type: "file", key: storageKey },
          primaryKey: "id",
          sourceId,
          definitionId,
          analysis: { credentialRef: secretRef },
        };
      },
    };
    const tool = createMcpTools(
      fakeApp,
      { principal: { kind: "service", credentialId: "test" } },
      "stateless",
    ).find((candidate) => candidate.name === "read_artifact");

    const result = await tool!.execute({
      kind: "dataFrame",
      id: dataFrameId,
    });

    expect(result.structuredContent).toEqual({
      kind: "dataFrame",
      definition: {
        id: dataFrameId,
        name: "Revenue result",
        insightId,
        fieldIds: [fieldId],
        rowCount: 12,
        columnCount: 1,
        createdAt: 1_723_000_000_000,
        lastRefreshedAt: 1_723_000_001_000,
        currentInsightResult: true,
      },
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(storageKey);
    expect(serialized).not.toContain(secretRef);
    expect(serialized).not.toContain(sourceId);
    expect(serialized).not.toContain(definitionId);
  });

  it("fails closed when a ready frame page contradicts the report schema", async () => {
    const dataFrameId = crypto.randomUUID();
    const fakeApp: ApplicationOperations = {
      forPrincipal() {
        return this;
      },
      async execute(path: string) {
        if (path === "getDataFrameEntry") return { id: dataFrameId };
        if (path === "queryDataFrame") {
          return {
            status: "ready",
            schema: [{ id: "value", name: "value", type: "number" }],
            rows: [{ value: 1 }],
            totalCount: 1,
            page: { offset: 0, limit: 50, returned: 2 },
          };
        }
        throw new Error(`Unexpected call: ${path}`);
      },
    };
    const tool = createMcpTools(
      fakeApp,
      { principal: { kind: "service", credentialId: "test" } },
      "stateless",
    ).find((candidate) => candidate.name === "render_data_frame");

    await expect(tool!.execute({ dataFrameId })).resolves.toMatchObject({
      isError: true,
      structuredContent: {
        status: "failed",
        code: "FRAME_UNAVAILABLE",
        message: "The requested DataFrame is unavailable.",
      },
    });
  });

  it("lets a report page itself and tells agents how to write valid commands", async () => {
    const { client, transport } = await connect();
    try {
      const { tools } = await client.listTools();
      const tool = (name: string) => tools.find((item) => item.name === name);
      // A host refuses Previous and Next in a report without both of these.
      expect(tool("query_data_frame")?._meta).toMatchObject({
        ui: { visibility: ["model", "app"] },
        "openai/widgetAccessible": true,
      });
      const description = tool("draft_batch")?.description;
      // An agent told that part of a batch was saved skips those commands.
      expect(description).toContain("resubmit the entire batch");
      expect(description).not.toContain("prefix committed");
      // The server rejects a sum without a column, and a sort by the source
      // column name when the Insight reads another Insight.
      expect(description).toContain(
        "required for sum, avg, min, max, and count_distinct; optional for count",
      );
      expect(description).toContain(
        "field_223e4567_e89b_42d3_a456_426614174000",
      );
    } finally {
      await transport.close();
    }
  });

  it("serves the versioned, network-isolated MCP App resource", async () => {
    const { client, transport } = await connect();
    try {
      const listed = await client.listResources();
      expect(listed.resources).toEqual([
        expect.objectContaining({
          uri: REPORT_APP_URI,
          mimeType: VIEW_MIME_TYPE,
          name: "DashFrame inline data report",
        }),
        expect.objectContaining({ uri: CHART_APP_URI }),
        expect.objectContaining({ uri: DRAFT_APP_URI }),
      ]);
      // Declaring resources makes clients list templates; none, not -32601.
      await expect(client.listResourceTemplates()).resolves.toMatchObject({
        resourceTemplates: [],
      });
      const resource = await client.readResource({ uri: REPORT_APP_URI });
      expect(resource.contents).toHaveLength(1);
      const content = resource.contents[0] as {
        mimeType?: string;
        text?: string;
        _meta?: Record<string, unknown>;
      };
      expect(content.mimeType).toBe(VIEW_MIME_TYPE);
      expect(content._meta).toMatchObject({
        ui: {
          prefersBorder: true,
          csp: { connectDomains: [], resourceDomains: [] },
        },
        "openai/widgetDescription": expect.any(String),
      });
      expect(content.text).toContain('request("ui/initialize"');
      expect(content.text).toContain('protocolVersion: "2026-01-26"');
      expect(content.text).toContain('"ui/notifications/initialized"');
      expect(content.text).toContain('"ui/notifications/size-changed"');
      expect(content.text).toContain('"ui/resource-teardown"');
      expect(content.text).toContain("ui/notifications/tool-result");
      expect(content.text).toContain('callTool("query_data_frame"');
      expect(content.text).toContain('field.type === "number"');
      expect(content.text).toContain("columnCount: report.columnCount");
      expect(content.text).toContain("The host did not answer ui/initialize.");
      expect(content.text).toContain('"openai:set_globals"');
      expect(content.text).not.toMatch(/\bfetch\s*\(/);
      expect(content.text).not.toMatch(
        /Authorization|Bearer|secret:|file:\/\//i,
      );
    } finally {
      await transport.close();
    }
  });

  it("returns data-domain failures as MCP tool errors without exposing internals", async () => {
    const { client, transport } = await connect();
    try {
      const missing = crypto.randomUUID();
      const calls = [
        [
          "fetch_data",
          {
            insight: {
              baseTableId: crypto.randomUUID(),
              selectedFields: [],
              metrics: [],
            },
          },
        ],
        ["run_insight", { insightId: missing }],
        ["query_data_frame", { dataFrameId: missing, limit: 1 }],
      ] as const;
      for (const [name, arguments_] of calls) {
        const result = await client.callTool({ name, arguments: arguments_ });
        expect(result.isError).toBe(true);
        const failure = result.structuredContent as {
          code: string;
          message: string;
        };
        expect(resultText(result)).toBe(
          `${name} failed with ${failure.code}: ${failure.message}`,
        );
        expect(resultText(result)).not.toContain("private-id");
        expect(resultText(result)).not.toContain("private-generation");
        expect(result.structuredContent).toMatchObject({ status: "failed" });
        expect(result.structuredContent).not.toHaveProperty("diagnosticId");
        expect(result.structuredContent).not.toHaveProperty(
          "sourceGenerations",
        );
      }
    } finally {
      await transport.close();
    }
  });

  it("validates fetch_data references and reports missing insights over MCP", async () => {
    const tableId = "60000000-0000-4000-8000-000000000000";
    const project = "60000000-0000-4000-8000-000000000001";
    const amount = "60000000-0000-4000-8000-000000000002";
    const table = {
      id: tableId,
      name: "projects",
      dataFrameId: "60000000-0000-4000-8000-0000000000ff",
      fields: [
        {
          id: project,
          name: "Project",
          columnName: "project_id",
          type: "string",
        },
        { id: amount, name: "Amount", columnName: "amount", type: "number" },
      ].map((field) => ({ ...field, tableId })),
      metrics: [],
      createdAt: 0,
    };
    const total = {
      id: "m1",
      name: "Total",
      sourceTable: tableId,
      columnName: "amount",
      aggregation: "sum" as const,
    };
    let lastSql: string | undefined;
    const hostCtx = {
      principal: userPrincipal,
      metadata: {
        getDataTable: async (id: string) =>
          id === tableId ? table : undefined,
        getInsight: async () => undefined,
        listDataFramesByInsight: async () => [],
      },
    } as unknown as HostContext;
    const { fetchData, runInsight } = createDataFetchFunctions(
      async ({ insight }) => {
        lastSql = productionMaterializerDependencies().compile({
          insight,
          tables: new Map([[tableId, table as never]]),
        } as never);
        return {
          status: "ready",
          dataFrameId: "60000000-0000-4000-8000-0000000000fe",
          schema: [],
          rowCount: 1,
          provenance: { connectorKind: "local", bindingVersion: "1" },
          definitionFingerprint: "test-fp",
          fetchedAt: 1,
        };
      },
    );
    await start("stateless", {
      dataHandler: async (name, input) => {
        // The registry strips the audience before these run.
        const { audience: _audience, ...args } = input as {
          audience?: unknown;
        };
        if (name === "fetchData")
          return fetchData(hostCtx, args as Parameters<typeof fetchData>[1]);
        if (name === "runInsight")
          return runInsight(hostCtx, args as Parameters<typeof runInsight>[1]);
        return {
          status: "failed",
          code: "FRAME_NOT_FOUND",
          message: "The requested DataFrame is unavailable.",
        };
      },
    });
    const { client, transport } = await connect();
    try {
      const badField = await client.callTool({
        name: "fetch_data",
        arguments: {
          insight: {
            baseTableId: tableId,
            selectedFields: ["project_id"],
            metrics: [total],
          },
        },
      });
      expect(badField.isError).toBe(true);
      expect(badField.structuredContent).toMatchObject({
        status: "failed",
        code: "FETCH_INVALID_REFERENCE",
        retryable: false,
      });
      expect(resultText(badField)).toContain(
        `"project_id" (use field id "${project}")`,
      );

      const badSort = await client.callTool({
        name: "fetch_data",
        arguments: {
          insight: {
            baseTableId: tableId,
            selectedFields: [project],
            metrics: [total],
            sorts: [
              { field: "m1", direction: "desc" },
              { field: "nonexistent_field", direction: "asc" },
            ],
          },
        },
      });
      expect(badSort.isError).toBe(true);
      expect(badSort.structuredContent).toMatchObject({
        status: "failed",
        code: "FETCH_INVALID_REFERENCE",
      });
      expect(resultText(badSort)).toContain(
        `"m1" (metric sorts use "metric_m1")`,
      );
      expect(resultText(badSort)).toContain(`"nonexistent_field"`);

      const projectAlias = fieldIdToColumnAlias(project);
      for (const [sortField, direction, expectedOrder] of [
        ["metric_m1", "desc", 'ORDER BY "metric_m1" DESC'],
        [projectAlias, "asc", `ORDER BY "${projectAlias}" ASC`],
        ["project_id", "asc", `ORDER BY "${projectAlias}" ASC`],
      ] as const) {
        lastSql = undefined;
        const ok = await client.callTool({
          name: "fetch_data",
          arguments: {
            insight: {
              baseTableId: tableId,
              selectedFields: [project],
              metrics: [total],
              sorts: [{ field: sortField, direction }],
            },
          },
        });
        expect(ok.isError).not.toBe(true);
        expect(ok.structuredContent).toMatchObject({ status: "ready" });
        expect(lastSql).toContain(expectedOrder);
      }

      const missingInsight = await client.callTool({
        name: "run_insight",
        arguments: { insightId: crypto.randomUUID() },
      });
      expect(missingInsight.isError).toBe(true);
      expect(missingInsight.structuredContent).toMatchObject({
        status: "failed",
        code: "INSIGHT_NOT_FOUND",
        retryable: false,
      });
      expect(resultText(missingInsight)).toMatch(
        /INSIGHT_NOT_FOUND.*unpublished draft.*fetch_data/,
      );
    } finally {
      await transport.close();
    }
  });

  it("keeps a discarded caller-carried draft id unavailable", async () => {
    const { client, transport } = await connect();
    try {
      const write = async (name: string, draftId?: string) =>
        client.callTool({
          name: "draft_batch",
          arguments: {
            ...(draftId === undefined ? {} : { draftId }),
            commands: [
              {
                type: "CreateDataSource",
                args: { id: crypto.randomUUID(), type: "csv", name },
              },
            ],
          },
        });

      const first = await write("Before the discard");
      expect(first.isError).not.toBe(true);
      const firstId = (first.structuredContent as { draftId: string }).draftId;

      await expectToolError(
        client,
        "find_nodes",
        { name: "Before the discard", draftId: {} },
        /validation failed/i,
      );

      // Out of band, as a person: the draft the agent is carrying goes away.
      const discarded = await fetch(`${server!.url}/test/native/discardDraft`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...bearer(USER_TOKEN) },
        body: JSON.stringify({ draftId: firstId }),
      });
      expect(discarded.status).toBe(200);

      await expectToolError(
        client,
        "find_nodes",
        { name: "Before the discard", draftId: firstId },
        /draft (?:is )?unavailable/i,
      );

      await expectToolError(
        client,
        "draft_batch",
        {
          draftId: firstId,
          commands: [
            {
              type: "CreateDataSource",
              args: {
                id: crypto.randomUUID(),
                type: "csv",
                name: "After the discard",
              },
            },
          ],
        },
        /draft (?:is )?unavailable/i,
      );
      expect(
        await native.run((ctx) => ctx.db.query("draftLog").collect()),
      ).toHaveLength(0);
    } finally {
      await transport.close();
    }
  });

  it("rejects unsafe commands, lifecycle names, and caller-supplied secret refs", async () => {
    const { client, transport } = await connect();
    try {
      await expectToolError(
        client,
        "draft_batch",
        {
          commands: [
            {
              type: "DeleteNode",
              args: { id: crypto.randomUUID() },
            },
          ],
        },
        /allowed values/i,
      );
      await expectToolError(
        client,
        "draft_batch",
        {
          commands: [
            {
              type: "GetOrCreateDataSource",
              args: {
                id: crypto.randomUUID(),
                type: "csv",
                name: "Legacy source",
              },
            },
          ],
        },
        /allowed values/i,
      );
      // Lifecycle procedures are not command names, so they are denied by the
      // name-level allow-list rather than by the registry-path check. There is
      // no way to express a raw registry path through this tool at all.
      for (const type of [
        "publishDraft",
        "commitBatch",
        "discardDraft",
        "reviseDraft",
      ]) {
        await expectToolError(
          client,
          "draft_batch",
          { commands: [{ type, args: {} }] },
          /allowed values/i,
        );
      }
      await expectToolError(
        client,
        "draft_batch",
        {
          commands: [
            {
              type: "SetDataSourceConfig",
              args: {
                id: crypto.randomUUID(),
                extra: { headers: { Authorization: "Bearer must-not-land" } },
              },
            },
          ],
        },
        /allowed values/i,
      );
      expect(
        await native.run((ctx) => ctx.db.query("draftLog").collect()),
      ).toHaveLength(0);
      const rejectedRef = `secret:${crypto.randomUUID()}`;
      const refAttempt = await client.callTool({
        name: "draft_batch",
        arguments: {
          commands: [
            {
              type: "CreateDataSource",
              args: {
                id: crypto.randomUUID(),
                type: "csv",
                name: "Ref attempt",
                apiKey: rejectedRef,
              },
            },
          ],
        },
      });
      expect(refAttempt.isError).toBe(true);
      expect(resultText(refAttempt)).toMatch(
        /credential material.*not accepted/i,
      );
      // Error text may name the field, never the value. Asserted as a boolean
      // so a failure does not print the rejected reference.
      expect(resultText(refAttempt).includes(rejectedRef)).toBe(false);
      expect(JSON.stringify(refAttempt).includes(rejectedRef)).toBe(false);
      expect(
        await native.run((ctx) => ctx.db.query("draftLog").collect()),
      ).toHaveLength(0);
    } finally {
      await transport.close();
    }
  });

  it("isolates stateless drafts by credential without leaking handle existence", async () => {
    const owner = await connect();
    let other: Awaited<ReturnType<typeof connect>> | undefined;
    try {
      const sourceId = crypto.randomUUID();
      const opened = await owner.client.callTool({
        name: "draft_batch",
        arguments: {
          commands: [
            {
              type: "CreateDataSource",
              args: { id: sourceId, type: "csv", name: "Owner only" },
            },
          ],
        },
      });
      const draftId = (opened.structuredContent as { draftId: string }).draftId;

      const otherToken = (
        await accessCredentials.issue("Other MCP integration")
      ).token;
      expect(otherToken).not.toBe(serviceToken);
      const ownerCredentialId =
        await accessCredentials.authenticate(serviceToken);
      const otherCredentialId =
        await accessCredentials.authenticate(otherToken);
      expect(otherCredentialId).not.toBe(ownerCredentialId);
      expect(
        (await native.run((ctx) => ctx.db.query("drafts").collect()))[0]?.owner,
      ).toBe(`service:${ownerCredentialId}`);
      const { draftId: humanDraftId } = await native
        .withIdentity({
          subject: "local-user",
          workspaceId: "mcp-workspace",
          principalKind: "user",
          userId: "local-user",
        })
        .mutation(api.app.draftBatch, { commands: [] });
      other = await connect(otherToken);

      await expectToolError(
        other.client,
        "draft_batch",
        {
          draftId,
          commands: [
            {
              type: "CreateDashboard",
              args: { id: crypto.randomUUID(), name: "Must not land" },
            },
          ],
        },
        /^draft unavailable$/i,
      );
      await expectToolError(
        other.client,
        "find_nodes",
        { name: "Owner only", draftId },
        /^draft unavailable: /i,
      );

      const listUrl = new URL(`${server!.url}/test/native/listDrafts`);
      listUrl.searchParams.set("args", JSON.stringify({}));
      const otherList = await fetch(listUrl, { headers: bearer(otherToken) });
      expect((await otherList.json()) as unknown).toMatchObject({ data: [] });

      const humanList = await fetch(listUrl, { headers: bearer(USER_TOKEN) });
      const humanDraftIds = (
        (await humanList.json()) as { data: Array<{ draftId: string }> }
      ).data.map(({ draftId: id }) => id);
      expect(humanDraftIds).toEqual(
        expect.arrayContaining([draftId, humanDraftId]),
      );

      for (const path of ["getDraftLog", "draftPublishReview"]) {
        const url = new URL(`${server!.url}/test/native/${path}`);
        url.searchParams.set("args", JSON.stringify({ draftId }));
        const denied = await fetch(url, { headers: bearer(otherToken) });
        const body = await denied.text();
        expect(body).toMatch(/draft (?:is )?unavailable/i);
        expect(body).not.toContain(draftId);
        expect(body).not.toContain(sourceId);
      }

      const ownerRead = await owner.client.callTool({
        name: "find_nodes",
        arguments: { name: "Owner only", draftId },
      });
      expect(ownerRead.isError).not.toBe(true);

      const humanReview = new URL(
        `${server!.url}/test/native/draftPublishReview`,
      );
      humanReview.searchParams.set("args", JSON.stringify({ draftId }));
      expect(
        await fetch(humanReview, { headers: bearer(USER_TOKEN) }),
      ).toHaveProperty("status", 200);
    } finally {
      await other?.transport.close();
      await owner.transport.close();
    }
  });

  it("rejects credential material inside a table origin", async () => {
    const { client, transport } = await connect();
    const plaintextToken = `tok-${crypto.randomUUID()}`;
    const origin = {
      kind: "definition",
      version: 1,
      definition: {
        dimensions: ["date"],
        metrics: ["sessions"],
        dateRange: { kind: "relative", months: 1 },
        grain: "day",
        apiToken: plaintextToken,
      },
    };
    try {
      for (const command of [
        {
          type: "CreateDataTable",
          args: {
            id: crypto.randomUUID(),
            dataSourceId: crypto.randomUUID(),
            name: "T",
            table: "t",
            origin,
          },
        },
        {
          type: "SetDataTableOrigin",
          args: { id: crypto.randomUUID(), origin },
        },
      ]) {
        const written = await client.callTool({
          name: "draft_batch",
          arguments: { commands: [command] },
        });
        expect(written.isError).toBe(true);
        expect(resultText(written)).toMatch(
          /credential material.*not accepted/i,
        );
        expect(JSON.stringify(written).includes(plaintextToken)).toBe(false);
      }
      expect(
        await native.run((ctx) => ctx.db.query("draftLog").collect()),
      ).toHaveLength(0);
    } finally {
      await transport.close();
    }
  });

  it("keeps the service principal out of canonical commits and draft revision", async () => {
    const { client, transport } = await connect();
    try {
      const drafted = await client.callTool({
        name: "draft_batch",
        arguments: {
          commands: [
            {
              type: "CreateDashboard",
              args: { id: crypto.randomUUID(), name: "Review draft" },
            },
          ],
        },
      });
      const draftId = (drafted.structuredContent as { draftId: string })
        .draftId;
      const commit = await fetch(`${server!.url}/test/native/commitBatch`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...bearer(serviceToken),
        },
        body: JSON.stringify({ commands: [] }),
      });
      expect(commit.status).toBe(403);

      const review = await fetch(
        `${server!.url}/test/native/draftPublishReview?args=${encodeURIComponent(JSON.stringify({ draftId }))}`,
        { headers: bearer(USER_TOKEN) },
      );
      const reviewPayload = (await review.json()) as {
        data: { logSignature: string };
      };
      const revise = await fetch(`${server!.url}/test/native/reviseDraft`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...bearer(serviceToken),
        },
        body: JSON.stringify({
          draftId,
          expectedLogSignature: reviewPayload.data.logSignature,
          ops: [],
        }),
      });
      expect(revise.status).toBe(403);
    } finally {
      await transport.close();
    }
  });

  it("lets an agent find a draft a person sent back and fix it from a new session", async () => {
    await start("stateful");
    const first = await connect();
    const drafted = await first.client.callTool({
      name: "draft_batch",
      arguments: {
        intent: "A dashboard for March revenue",
        commands: [
          {
            type: "CreateDashboard",
            args: { id: crypto.randomUUID(), name: "April revenue" },
          },
        ],
      },
    });
    const { draftId } = drafted.structuredContent as { draftId: string };
    await first.transport.close();
    const sent = await fetch(`${server!.url}/test/native/sendDraftBack`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...bearer(USER_TOKEN) },
      body: JSON.stringify({ draftId, message: "It says April, I need March" }),
    });
    expect(sent.status).toBe(200);

    const { client, transport } = await connect();
    try {
      const listed = await client.callTool({ name: "list_drafts" });
      expect(listed.structuredContent).toMatchObject({
        drafts: [
          {
            draftId,
            title: "A dashboard for March revenue",
            openFeedbackCount: 1,
          },
        ],
      });
      const read = await client.callTool({
        name: "read_draft",
        arguments: { draftId },
      });
      expect(resultText(read)).toContain("It says April, I need March");
      const { logSignature, steps, feedback } = read.structuredContent as {
        logSignature: string;
        steps: { step: number; type: string; args: { id: string } }[];
        feedback: { feedbackId: string }[];
      };
      const fix = {
        draftId,
        logSignature,
        replaceSteps: [
          {
            step: steps[0]!.step,
            type: steps[0]!.type,
            args: { ...steps[0]!.args, name: "March revenue" },
          },
        ],
        replies: [
          { feedbackId: feedback[0]!.feedbackId, reply: "Renamed to March" },
        ],
      };
      await expectToolError(
        client,
        "revise_draft",
        {
          ...fix,
          commands: [{ type: "DeleteNode", args: { id: steps[0]!.args.id } }],
        },
        /commands\/0\/type/,
      );
      const revised = await client.callTool({
        name: "revise_draft",
        arguments: fix,
      });
      expect(revised.structuredContent).toMatchObject({
        draftId,
        stepCount: 1,
      });
      await expectToolError(
        client,
        "revise_draft",
        fix,
        /Call read_draft again/,
      );
      // The session now continues the revised draft rather than a new one.
      const appended = await writeDashboard(client, "Second page");
      expect(appended.structuredContent).toMatchObject({ draftId });
      expect(
        (await client.callTool({ name: "list_drafts" })).structuredContent,
      ).toMatchObject({ drafts: [{ stepCount: 2, openFeedbackCount: 0 }] });
    } finally {
      await transport.close();
    }
  });

  /** Stateful mode keeps one credential-bound session and remembered draft. */
  it("preserves configured stateful sessions and server-carried continuity", async () => {
    await start("stateful");
    const { client, transport } = await connect();
    try {
      expect(transport.sessionId).toEqual(expect.any(String));
      const first = await writeDashboard(client, "Stateful first");
      const second = await writeDashboard(client, "Stateful second");
      const draftId = (first.structuredContent as { draftId: string }).draftId;
      expect(second.structuredContent).toMatchObject({ draftId });
      // The draft keeps the name the client gave when it connected.
      expect(
        await native.run((ctx) => ctx.db.query("drafts").collect()),
      ).toMatchObject([{ draftId, agent: "dashframe-mcp-test" }]);

      const read = await client.callTool({
        name: "find_nodes",
        arguments: { name: "Stateful" },
      });
      expect(read.isError).not.toBe(true);
      expect(
        (read.structuredContent as { hits: Array<{ name: string }> }).hits.map(
          ({ name }) => name,
        ),
      ).toEqual(expect.arrayContaining(["Stateful first", "Stateful second"]));

      const discarded = await fetch(`${server!.url}/test/native/discardDraft`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...bearer(USER_TOKEN) },
        body: JSON.stringify({ draftId }),
      });
      expect(discarded.status).toBe(200);
      // Unnamed, the closed draft gives way to what is published.
      const published = await client.callTool({
        name: "find_nodes",
        arguments: { name: "Stateful" },
      });
      expect(published.isError).not.toBe(true);
      expect(published.structuredContent).toMatchObject({ hits: [] });
      await expectToolError(
        client,
        "find_nodes",
        { name: "Stateful", draftId },
        /^draft unavailable: /i,
      );
      const afterClose = await writeDashboard(client, "Stateful replacement");
      expect(afterClose.isError).not.toBe(true);
      expect(afterClose.structuredContent).not.toMatchObject({ draftId });
    } finally {
      await transport.close();
    }
  });

  it("proposes a whole dashboard in one draft that another session can continue", async () => {
    await start("stateful");
    const sourceId = crypto.randomUUID();
    const tableId = crypto.randomUUID();
    const field = (name: string, type: string) => ({
      id: crypto.randomUUID(),
      name,
      columnName: name,
      tableId,
      type,
    });
    const channel = field("channel", "string");
    const revenue = field("revenue", "number");
    const seeded = await fetch(`${server!.url}/test/native/commitBatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...bearer(USER_TOKEN) },
      body: JSON.stringify({
        commands: [
          cmd("CreateDataSource", {
            id: sourceId,
            type: "local",
            name: "Files",
          }),
          cmd("CreateDataTable", {
            id: tableId,
            dataSourceId: sourceId,
            name: "Sales",
            table: "sales.csv",
            fields: [channel, revenue] as Field[],
          }),
        ],
      }),
    });
    expect(seeded.status).toBe(200);

    const owner = await connect();
    const later = await connect();
    try {
      const call = async (
        client: Client,
        name: string,
        args: Record<string, unknown>,
      ) => {
        const result = await client.callTool({ name, arguments: args });
        expect(resultText(result)).not.toBe("");
        expect(result.isError).not.toBe(true);
        return result.structuredContent as Record<string, unknown>;
      };
      await owner.client.listTools();
      const insight = await call(owner.client, "propose_insight", {
        name: "Revenue by channel",
        sourceType: "dataTable",
        sourceId: tableId,
        selectedFieldIds: [channel.id],
        metrics: [{ name: "Revenue", aggregation: "sum", fieldId: revenue.id }],
        intent: "Show which channel sells most",
      });
      const { draftId } = insight as { draftId: string };
      // No draftId: the session continues its own draft, and sees into it.
      const chart = await call(owner.client, "propose_chart", {
        insightId: insight.insightId,
        name: "Revenue by channel",
        chartType: "barY",
        encoding: {
          x: `field:${channel.id}`,
          y: (insight.metrics as { encoding: string }[])[0]!.encoding,
        },
      });
      expect(chart.draftId).toBe(draftId);
      // A command line opens a new session each time and names the draft.
      await later.client.listTools();
      const dashboard = await call(later.client, "propose_dashboard", {
        name: "Sales",
        draftId,
        items: [
          { visualizationId: chart.visualizationId, width: 8 },
          { note: "Partner revenue is new.", width: 6 },
        ],
      });
      expect(dashboard.draftId).toBe(draftId);
      const read = await call(later.client, "read_draft", { draftId });
      expect(read).toMatchObject({
        intent: "Show which channel sells most",
        steps: [
          { type: "CreateInsight" },
          { type: "CreateVisualization" },
          { type: "CreateDashboard" },
          { type: "AddDashboardItem", args: { item: { x: 0, y: 0 } } },
          { type: "AddDashboardItem", args: { item: { x: 0, y: 6 } } },
        ],
      });
      expect(
        await native.run((ctx) => ctx.db.query("dashboards").collect()),
      ).toHaveLength(0);
      await expectToolError(
        later.client,
        "propose_chart",
        {
          draftId: crypto.randomUUID(),
          insightId: insight.insightId,
          name: "Elsewhere",
          chartType: "barY",
          encoding: {},
        },
        /^draft unavailable: /i,
      );
    } finally {
      await owner.transport.close();
      await later.transport.close();
    }
  });

  it("rolls back all commands after a stateless batch failure", async () => {
    await start("stateless");
    const { client, transport } = await connect();
    try {
      const result = await client.callTool({
        name: "draft_batch",
        arguments: {
          commands: [
            {
              type: "CreateDashboard",
              args: {
                id: crypto.randomUUID(),
                name: "stateless rolled back",
              },
            },
            {
              type: "SetChartType",
              args: { id: crypto.randomUUID(), visualizationType: "barY" },
            },
          ],
        },
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
      expect(resultText(result)).toMatch(/not found/i);
      expect(
        await native.run((ctx) => ctx.db.query("drafts").collect()),
      ).toHaveLength(0);
      expect(
        await native.run((ctx) => ctx.db.query("draftLog").collect()),
      ).toHaveLength(0);
      expect(
        await native.run((ctx) => ctx.db.query("dashboards").collect()),
      ).toHaveLength(0);

      const continued = await client.callTool({
        name: "draft_batch",
        arguments: {
          commands: [
            {
              type: "CreateDashboard",
              args: { id: crypto.randomUUID(), name: "stateless continued" },
            },
          ],
        },
      });
      expect(continued.isError).not.toBe(true);
      expect(continued.structuredContent).toMatchObject({
        draftId: expect.any(String),
      });
      expect(
        await native.run((ctx) => ctx.db.query("draftLog").collect()),
      ).toHaveLength(1);
    } finally {
      await transport.close();
    }
  });

  /** Stateless mode has no GET stream or DELETE lifecycle, so both return 405. */
  it("refuses GET and DELETE with 405 so a connected client stops reopening them", async () => {
    for (const method of ["GET", "DELETE"]) {
      const response = await fetch(`${server!.url}/mcp`, {
        method,
        headers: { Accept: "text/event-stream", ...bearer(serviceToken) },
      });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST");
      await response.body?.cancel();
    }

    // Unauthenticated callers learn nothing about which methods are served.
    const anonymous = await fetch(`${server!.url}/mcp`, {
      method: "GET",
      headers: { Accept: "text/event-stream" },
    });
    expect(anonymous.status).toBe(401);
    await anonymous.body?.cancel();
  });

  it("answers missing and invalid credentials with HTTP 401 and opens no draft", async () => {
    const request = {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      },
    };
    for (const headers of [{}, bearer("not-a-valid-credential")]) {
      const response = await fetch(`${server!.url}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(request),
      });
      expect(response.status).toBe(401);
      expect(response.headers.get("content-type")).toContain(
        "application/json",
      );
      expect(await response.json()).toMatchObject({
        jsonrpc: "2.0",
        error: { code: -32001, message: "Unauthorized MCP request." },
      });
    }
    expect(
      await native.run((ctx) => ctx.db.query("drafts").collect()),
    ).toHaveLength(0);
    expect(
      await native.run((ctx) => ctx.db.query("draftLog").collect()),
    ).toHaveLength(0);
  });
});
