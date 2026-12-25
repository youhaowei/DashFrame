import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { ConvexClient, ConvexHttpClient } from "convex/browser";
import { api } from "@dashframe/convex-backend/api";
import { metricIdToColumnAlias } from "@dashframe/engine";
import { NativeDuckDBEngine } from "@dashframe/engine-server";
import { FileDataFrameStorage } from "@dashframe/engine-server/file-dataframe-storage";
import {
  ApiAccessCredentials,
  CREDENTIAL_CLASS,
  FileMappingStore,
  openLocalProject,
} from "@dashframe/server-core";
import {
  SecretRegistry,
  SecretVault,
  TestBackend,
} from "@wystack/secret-vault";
import { cmd } from "@dashframe/types";
import { mkdtemp, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { createDashframeServer, type DashframeServer } from "./app";
import { createHostAuthenticator } from "./host/auth";

it("fails closed for non-loopback hosts and does not grant tokenless credential management", async () => {
  expect(() => createHostAuthenticator({ hostname: "0.0.0.0" })).toThrow(
    "requires authentication",
  );
  expect(() =>
    createHostAuthenticator({ hostname: "0.0.0.0", insecure: true } as never),
  ).toThrow("requires authentication");
  expect(
    await createHostAuthenticator({ hostname: "127.0.0.1" })(
      new Request("http://127.0.0.1"),
    ),
  ).toEqual({ kind: "user", userId: "loopback-anonymous" });
  await expect(
    createHostAuthenticator({ hostname: "127.0.0.1", authToken: "primary" })(
      new Request("http://127.0.0.1"),
    ),
  ).rejects.toThrow("Unauthorized");
});

const live = process.env.DASHFRAME_CONVEX_INTEGRATION === "1";
describe.runIf(live)("native host and local Convex integration", () => {
  let dir: string;
  let engine: NativeDuckDBEngine;
  let server: DashframeServer;
  let project: Awaited<ReturnType<typeof openLocalProject>>;
  let vault: SecretVault;
  let credentials: ApiAccessCredentials;
  const token = randomUUID();
  let user: ConvexHttpClient;
  const sourceId = randomUUID(),
    tableId = randomUUID(),
    fieldId = randomUUID();
  let importedId: string;
  const host = async (
    name: string,
    args: unknown = {},
    bearer: string = token,
  ) => {
    const { arrow, ...input } = args as { arrow?: Uint8Array<ArrayBuffer> };
    const form = new FormData();
    form.set("input", JSON.stringify(input));
    if (arrow) form.set("arrow", new Blob([arrow]));
    const response = await fetch(`${server.url}/api/host/${name}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${bearer}`,
        ...(arrow ? {} : { "content-type": "application/json" }),
      },
      body: arrow ? form : JSON.stringify(args),
    });
    // An operation that answers nothing sends an empty body.
    const body = await response.text();
    if (!response.ok) throw new Error(body);
    return body ? (JSON.parse(body) as unknown) : undefined;
  };
  const jwt = async (bearer: string = token) => {
    const response = await fetch(`${server.url}/api/convex-token`, {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(response.status).toBe(200);
    return ((await response.json()) as { token: string }).token;
  };
  async function start() {
    server = await createDashframeServer({
      project,
      authToken: token,
      // The packaged desktop renderer sends both file:// origin spellings.
      corsOrigin: ["https://native-qa.localhost", "null", "file://"],
      vault,
      accessCredentials: credentials,
      arrowEngine: engine,
      dataFrameStorage: new FileDataFrameStorage(path.join(dir, "frames")),
    });
    user = new ConvexHttpClient(`${server.url}/api/convex`);
    user.setAuth(await jwt());
  }
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "dashframe-convex-host-"));
    project = await openLocalProject({ dir, name: "Native integration" });
    const registry = new SecretRegistry();
    registry.register("test", new TestBackend());
    for (const credentialClass of Object.values(CREDENTIAL_CLASS))
      registry.setClassDefault(credentialClass, "test");
    vault = new SecretVault(
      registry,
      new FileMappingStore(path.join(dir, "vault-mappings.json")),
    );
    credentials = new ApiAccessCredentials(
      vault,
      path.join(dir, "credentials"),
    );
    engine = new NativeDuckDBEngine();
    await engine.initialize();
    await start();
  }, 120_000);
  afterAll(async () => {
    await server?.stop();
    await engine?.dispose();
    if (dir) await rm(dir, { recursive: true, force: true });
  }, 30_000);

  it("requires host identity and native JWT, and never proxies admin endpoints", async () => {
    expect((await fetch(`${server.url}/api/runtime`)).status).toBe(401);
    expect(
      (await fetch(`${server.url}/api/runtime`, { method: "POST" })).status,
    ).toBe(401);
    const runtime = await fetch(`${server.url}/api/runtime`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        origin: "https://native-qa.localhost",
      },
    });
    expect(runtime.headers.get("cache-control")).toBe("no-store");
    // The server names its own address, not the caller's Origin: a client that
    // reaches it directly must not be sent back to its own page origin.
    expect(await runtime.json()).toEqual({
      mode: "local",
      status: "local-ready",
      config: { convexUrl: `${server.url}/api/convex` },
    });
    expect(
      (
        await fetch(`${server.url}/api/runtime`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            origin: "https://foreign.invalid",
          },
        })
      ).status,
    ).toBe(403);

    expect(
      (await fetch(`${server.url}/api/convex/api/run`, { method: "POST" }))
        .status,
    ).toBe(404);
    const anonymous = new ConvexHttpClient(`${server.url}/api/convex`);
    await expect(
      anonymous.query(api.app.listDataSources, {
        paginationOpts: { cursor: null, numItems: 10 },
      }),
    ).rejects.toThrow();
    expect(await host("getAccessCapabilities")).toEqual({
      canManageCredentials: true,
    });
    expect(await user.query(api.app.projectInfo, {})).toMatchObject({
      name: "Native integration",
    });
    const allowed = await fetch(`${server.url}/api/convex-token`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        origin: "https://native-qa.localhost",
      },
    });
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(
      "https://native-qa.localhost",
    );
    const denied = await fetch(`${server.url}/api/convex-token`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        origin: "https://untrusted.example",
      },
    });
    expect(denied.status).toBe(403);
  });

  it("accepts a packaged renderer's fetch and sync-socket origins but not others", async () => {
    const tokenWith = (origin: string) =>
      fetch(`${server.url}/api/convex-token`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, origin },
      });
    const allowedFetch = await tokenWith("null");
    expect(allowedFetch.status).toBe(200);
    expect(allowedFetch.headers.get("access-control-allow-origin")).toBe(
      "null",
    );
    expect((await tokenWith("https://attacker.example")).status).toBe(403);
    // Chromium sends Origin: file:// (not null) on a file:// page's upgrade.
    const upgrade = (origin: string) =>
      new Promise<number>((resolve, reject) => {
        const socket = new WebSocket(
          `${server.url.replace(/^http/, "ws")}/api/convex/api/1.37.0/sync`,
          { origin },
        );
        socket.once("upgrade", (response) => {
          socket.terminate();
          resolve(response.statusCode ?? 0);
        });
        socket.once("unexpected-response", (_request, response) => {
          socket.terminate();
          resolve(response.statusCode ?? 0);
        });
        socket.once("error", reject);
      });
    expect(await upgrade("file://")).toBe(101);
    expect(await upgrade("https://attacker.example")).toBe(403);
  });

  it("gives agents the address they connect at and names the one that did", async () => {
    const endpoint = `${server.url}/mcp`;
    expect(await host("getAccessConnectionInfo")).toEqual({
      endpoint,
      authentication: "Bearer",
      lastClient: null,
    });
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: {
            name: "claude-ai (via mcp-remote 0.19.1)",
            version: "0.1.0",
          },
        },
      }),
    });
    expect(response.status).toBe(200);
    expect(await host("getAccessConnectionInfo")).toMatchObject({
      lastClient: { name: "Claude Desktop" },
    });
  });

  it("allows stateful MCP reconnect headers on cross-origin preflights", async () => {
    const response = await fetch(`${server.url}/mcp`, {
      method: "OPTIONS",
      headers: {
        origin: "https://native-qa.localhost",
        "access-control-request-method": "GET",
        "access-control-request-headers":
          "authorization,mcp-session-id,last-event-id",
      },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe(
      "https://native-qa.localhost",
    );
    expect(
      response.headers
        .get("access-control-allow-headers")
        ?.toLowerCase()
        .split(",")
        .map((header) => header.trim()),
    ).toContain("last-event-id");
  });

  it("stores metadata natively and rehydrates host-owned Arrow after restart", async () => {
    await user.mutation(api.app.commitBatch, {
      commands: [
        cmd("GetOrCreateDataSource", {
          id: sourceId,
          type: "local",
          name: "Local",
        }),
        cmd("CreateDataTable", {
          id: tableId,
          dataSourceId: sourceId,
          name: "Numbers",
          table: "numbers",
          fields: [
            {
              id: fieldId,
              tableId,
              name: "value",
              columnName: "value",
              type: "number",
              sensitivity: "cleared",
            },
          ],
        }),
      ],
    });
    const arrow = await engine.queryArrow(
      "SELECT 1::double AS value UNION ALL SELECT 2::double",
    );
    const importRequest = {
      dataTableId: tableId,
      arrow,
      operationId: randomUUID(),
    };
    const [imported, retry] = (await Promise.all([
      host("ingestLocalDataFrame", importRequest),
      host("ingestLocalDataFrame", importRequest),
    ])) as Array<{ dataFrameId: string }>;
    expect(retry).toEqual(imported);
    importedId = imported!.dataFrameId;
    expect(
      await host("queryDataFrame", { dataFrameId: importedId }),
    ).toMatchObject({
      status: "ready",
      rows: [{ value: 1 }, { value: 2 }],
      totalCount: 2,
    });
    const insightId = randomUUID(),
      filterId = randomUUID();
    await user.mutation(api.app.commitBatch, {
      commands: [
        cmd("CreateInsight", {
          id: insightId,
          name: "Filtered numbers",
          source: { sourceType: "dataTable", sourceId: tableId },
          selectedFields: [fieldId],
        }),
        cmd("SetInsightFilter", {
          id: insightId,
          filters: [
            {
              id: filterId,
              field: "value",
              operator: "gte",
              value: 1,
            },
          ],
        }),
        cmd("SetInsightRuntimeControls", {
          id: insightId,
          runtimeControls: {
            filters: [{ key: "min", filterId, label: "Minimum" }],
          },
        }),
      ],
    });
    const run = (runtime?: object) =>
      host("runInsight", {
        insightId,
        ...(runtime ? { runtime } : {}),
      }) as Promise<{ status: string; dataFrameId: string; rowCount: number }>;
    const saved = await run();
    expect(saved).toMatchObject({ status: "ready", rowCount: 2 });
    const filtered = await run({ filters: { min: 2 } });
    expect(filtered).toMatchObject({ status: "ready", rowCount: 1 });
    const currentResult = async () =>
      (await user.query(api.app.getDataFrameByInsight, { insightId }))?.id;
    expect(await currentResult()).toBe(saved.dataFrameId);
    await server.stop();
    await engine.dispose();
    engine = new NativeDuckDBEngine();
    await engine.initialize();
    await start();
    expect(
      await host("queryDataFrame", { dataFrameId: importedId }),
    ).toMatchObject({ status: "ready", rows: [{ value: 1 }, { value: 2 }] });
    // The restart ends the session that produced the filtered result.
    const storage = new FileDataFrameStorage(path.join(dir, "frames"));
    expect(await storage.exists(filtered.dataFrameId)).toBe(false);
    expect(
      await host("queryDataFrame", { dataFrameId: filtered.dataFrameId }),
    ).toMatchObject({ status: "failed", code: "FRAME_NOT_FOUND" });
    expect(await currentResult()).toBe(saved.dataFrameId);
    expect(await storage.exists(saved.dataFrameId)).toBe(true);
    expect(await host("ingestLocalDataFrame", importRequest)).toEqual(imported);
    await expect(
      host("ingestLocalDataFrame", { ...importRequest, primaryKey: "value" }),
    ).rejects.toThrow();
    expect(
      await user.query(api.app.getDataTable, { id: tableId }),
    ).toMatchObject({ dataFrameId: importedId });
  }, 120_000);

  it("withholds restricted columns from agents on every read, and follows a later mark", async () => {
    const peopleId = randomUUID(),
      insightId = randomUUID(),
      filteredInsightId = randomUUID(),
      cityId = randomUUID(),
      payId = randomUUID();
    const field = (id: string, columnName: string, type: string) => ({
      id,
      tableId: peopleId,
      name: columnName === "pay" ? "Renamed pay" : columnName,
      columnName,
      type,
    });
    const savedMax = {
      id: randomUUID(),
      name: "Saved",
      sourceTable: peopleId,
      columnName: "pay",
      aggregation: "max",
    };
    await user.mutation(api.app.commitBatch, {
      commands: [
        cmd("CreateDataTable", {
          id: peopleId,
          dataSourceId: sourceId,
          name: "People",
          table: "people",
          fields: [
            { ...field(cityId, "city", "string"), sensitivity: "cleared" },
            { ...field(payId, "pay", "number"), sensitivity: "sensitive" },
          ] as never,
        }),
        cmd("CreateInsight", {
          id: insightId,
          name: "Pay by city",
          source: { sourceType: "dataTable", sourceId: peopleId },
          selectedFields: [cityId],
          metrics: [savedMax] as never,
        }),
        cmd("CreateInsight", {
          id: filteredInsightId,
          name: "Cities by hidden pay",
          source: { sourceType: "dataTable", sourceId: peopleId },
          selectedFields: [cityId],
        }),
        cmd("SetInsightFilter", {
          id: filteredInsightId,
          filters: [{ field: "pay", operator: "gt", value: 7301 }] as never,
        }),
      ],
    });
    const arrow = await engine.queryArrow(
      "SELECT 'Oslo' AS city, 7301::double AS pay UNION ALL SELECT 'Rome', 7302::double",
    );
    const imported = (await host("ingestLocalDataFrame", {
      dataTableId: peopleId,
      arrow,
      operationId: randomUUID(),
    })) as { dataFrameId: string };

    const client = new Client({ name: "agent", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(
      new URL(`${server.url}/mcp`),
      { requestInit: { headers: { authorization: `Bearer ${token}` } } },
    );
    await client.connect(transport);
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args });
      return {
        content: result.structuredContent as Record<string, unknown> & {
          dataFrameId: string;
        },
        text: JSON.stringify(result),
      };
    };
    const fetchInsight = (insight: Record<string, unknown>) =>
      call("fetch_data", {
        insight: {
          baseTableId: peopleId,
          selectedFields: [],
          metrics: [],
          ...insight,
        },
      });
    const maxPay = {
      id: randomUUID(),
      name: "Harmless",
      sourceTable: peopleId,
      columnName: "pay",
      aggregation: "max",
    };
    const payFilter = [{ field: "pay", operator: "gt", value: 7301 }];
    try {
      const saved = await call("run_insight", { insightId });
      const metric = await fetchInsight({
        selectedFields: [cityId],
        metrics: [maxPay],
      });
      const chained = await fetchInsight({
        baseTableId: insightId,
        selectedFields: [cityId],
        metrics: [
          {
            ...savedMax,
            id: randomUUID(),
            sourceTable: insightId,
            columnName: metricIdToColumnAlias(savedMax.id),
          },
        ],
      });
      for (const dataFrameId of [
        imported.dataFrameId,
        saved.content.dataFrameId,
        metric.content.dataFrameId,
        chained.content.dataFrameId,
      ])
        for (const tool of ["query_data_frame", "render_data_frame"]) {
          const read = await call(tool, { dataFrameId });
          expect(read.content.status).toBe("ready");
          expect(read.text).toContain("Oslo");
          expect(read.text).toContain("People.Renamed pay");
          expect(read.text).not.toMatch(/730[12]/);
        }

      const sorted = await call("query_data_frame", {
        dataFrameId: imported.dataFrameId,
        sort: [{ fieldId: payId, direction: "desc" }],
      });
      expect(sorted.content.code).toBe("QUERY_SORT_NOT_ALLOWED");

      // A held column that only splits or orders the rows is left out, and the
      // agent keeps the rest. It is told which one.
      for (const narrowed of [
        await fetchInsight({ selectedFields: [cityId, payId] }),
        await fetchInsight({
          selectedFields: [cityId],
          metrics: [maxPay],
          sorts: [
            { field: metricIdToColumnAlias(maxPay.id), direction: "desc" },
          ],
        }),
      ]) {
        expect(narrowed.content).toMatchObject({ rowCount: 2 });
        expect(narrowed.content.withheld).toContain("People.Renamed pay");
        const read = await call("query_data_frame", {
          dataFrameId: narrowed.content.dataFrameId,
        });
        expect(read.text).toMatch(/Oslo.*Rome|Rome.*Oslo/);
        expect(read.text).not.toMatch(/730[12]/);
      }

      // Counting the rows would answer the filter, or count the hidden values.
      const filtered = await fetchInsight({
        selectedFields: [cityId],
        filters: payFilter,
      });
      const hidden = await fetchInsight({ selectedFields: [payId] });
      for (const { content } of [filtered, hidden]) {
        expect(content.status).toBe("ready");
        expect(content).not.toHaveProperty("rowCount");
        const refused = await call("query_data_frame", {
          dataFrameId: content.dataFrameId,
        });
        expect(refused.content.code).toBe("FRAME_RESTRICTED");
        expect(refused.text).not.toMatch(/Oslo|Rome/);
      }
      const sampled = await host("runInsight", {
        insightId: filteredInsightId,
        sampleRows: 1,
        audience: "agent",
      });
      expect(sampled).toMatchObject({ status: "ready" });
      expect(sampled).not.toHaveProperty("rowCount");
      expect(sampled).not.toHaveProperty("totalRowCount");
      const { dataFrameId } = filtered.content;
      const described = await call("read_artifact", {
        kind: "dataFrame",
        id: dataFrameId,
      });
      expect(described.content.definition).not.toHaveProperty("rowCount");

      const draftInsight = randomUUID(),
        draftChart = randomUUID();
      const drafted = await call("draft_batch", {
        commands: [
          {
            type: "CreateInsight",
            args: {
              id: draftInsight,
              name: "Guess",
              source: { sourceType: "dataTable", sourceId: peopleId },
              selectedFields: [cityId],
              metrics: [maxPay],
            },
          },
          {
            type: "SetInsightFilter",
            args: { id: draftInsight, filters: payFilter },
          },
          {
            type: "CreateVisualization",
            args: {
              id: draftChart,
              insightId: draftInsight,
              name: "Guess",
              visualizationType: "barY",
              spec: {},
              encoding: { x: `field:${cityId}`, y: `metric:${maxPay.id}` },
            },
          },
        ],
      });
      expect(drafted.content.charts).toEqual([
        { visualizationId: draftChart, status: "unchecked" },
      ]);

      const lifted = await call("draft_batch", {
        commands: [
          {
            type: "UpdateField",
            args: {
              nodeId: peopleId,
              fieldId: payId,
              updates: { sensitivity: "cleared" },
            },
          },
        ],
      });
      expect(lifted.text).toContain("cannot mark a column");

      // An agent can ask for an undecided column, and asking reveals nothing.
      const setPay = (sensitivity: "unclassified" | "sensitive") =>
        user.mutation(api.app.commitBatch, {
          commands: [
            cmd("UpdateField", {
              nodeId: peopleId,
              fieldId: payId,
              updates: { sensitivity },
            }),
          ],
        });
      const ask = (fieldId: string) =>
        call("request_column_review", {
          tableId: peopleId,
          fieldIds: [fieldId],
          reason: "Compare pay between cities",
        });
      await setPay("unclassified");
      const undecided = await call("query_data_frame", {
        dataFrameId: metric.content.dataFrameId,
      });
      expect(undecided.content.withheld).toContain(payId);
      expect((await ask(payId)).content).toMatchObject({
        status: "pending",
        columns: [{ id: payId }],
      });
      expect(
        (
          await call("query_data_frame", {
            dataFrameId: metric.content.dataFrameId,
          })
        ).text,
      ).not.toMatch(/730[12]/);
      expect((await ask("missing")).text).toContain("No column missing");
      await setPay("sensitive");
      expect((await ask(payId)).content.status).toBe("nothing_to_review");

      const issued = (await host("issueAccessCredential", {
        name: "direct",
      })) as { credential: { id: string }; accessCredential: string };
      expect(
        JSON.stringify(
          await host(
            "queryDataFrame",
            { dataFrameId: imported.dataFrameId },
            issued.accessCredential,
          ),
        ),
      ).not.toMatch(/730[12]/);
      // Chart density counts an axis's distinct values.
      const density = (accessCredential?: string) =>
        host(
          "measureFrameDensity",
          {
            dataFrameId: imported.dataFrameId,
            visualizationType: "barY",
            x: { column: payId },
            y: { column: cityId },
          },
          accessCredential,
        );
      expect(await density()).toMatchObject({ count: 2 });
      expect(await density(issued.accessCredential)).toBeUndefined();
      await host("revokeAccessCredential", { id: issued.credential.id });

      // The app itself still shows people their own data.
      expect(
        JSON.stringify(await host("queryDataFrame", { dataFrameId })),
      ).toContain("Rome");

      await user.mutation(api.app.commitBatch, {
        commands: [
          cmd("UpdateField", {
            nodeId: peopleId,
            fieldId: payId,
            updates: { sensitivity: "cleared" },
          }),
        ],
      });
      expect(
        (
          await call("query_data_frame", {
            dataFrameId: metric.content.dataFrameId,
          })
        ).text,
      ).toMatch(/7301/);
      expect(
        (await call("query_data_frame", { dataFrameId })).content,
      ).toMatchObject({ status: "ready", totalCount: 1 });
    } finally {
      await transport.close();
    }
  }, 120_000);

  it("delivers metadata updates through two native WebSocket subscriptions", async () => {
    const left = new ConvexClient(`${server.url}/api/convex`),
      right = new ConvexClient(`${server.url}/api/convex`);
    left.setAuth(() => jwt());
    right.setAuth(() => jwt());
    const renamed = "Numbers updated";
    const changed = (client: ConvexClient) =>
      new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error("Native subscription timed out")),
          15_000,
        );
        const unsubscribe = client.onUpdate(
          api.app.getDataTable,
          { id: tableId },
          (value) => {
            if (value?.name === renamed) {
              clearTimeout(timeout);
              unsubscribe();
              resolve();
            }
          },
          reject,
        );
      });
    try {
      const both = Promise.all([changed(left), changed(right)]);
      await user.mutation(api.app.commitBatch, {
        commands: [cmd("RenameNode", { id: tableId, name: renamed })],
      });
      await expect(both).resolves.toEqual([undefined, undefined]);
    } finally {
      await left.close();
      await right.close();
    }
  }, 30_000);

  it("lets a service draft but denies publication and immediately revokes its JWT", async () => {
    const issued = (await host("issueAccessCredential", { name: "agent" })) as {
      credential: { id: string };
      accessCredential: string;
    };
    const service = new ConvexHttpClient(`${server.url}/api/convex`);
    service.setAuth(await jwt(issued.accessCredential));
    const draft = await service.mutation(api.app.draftBatch, {
      commands: [cmd("RenameNode", { id: tableId, name: "Draft name" })],
    });
    await expect(
      service.mutation(api.app.publishDraft, { draftId: draft.draftId }),
    ).rejects.toThrow();
    await host("revokeAccessCredential", { id: issued.credential.id });
    await expect(
      service.query(api.app.listDataSources, {
        paginationOpts: { cursor: null, numItems: 10 },
      }),
    ).rejects.toThrow();
    const review = await user.query(api.app.draftPublishReview, {
      draftId: draft.draftId,
    });
    await user.mutation(api.app.publishDraft, {
      draftId: draft.draftId,
      expectedLogSignature: review.logSignature,
      expectedCommandCount: review.commandCount,
    });
    expect(
      await user.query(api.app.getDataTable, { id: tableId }),
    ).toMatchObject({ name: "Draft name" });
  });

  it("allows the OAuth callback capability route without bypassing ordinary host auth", async () => {
    const callback = await fetch(
      `${server.url}/api/connectors/oauth/callback?state=invalid&code=invalid`,
    );
    expect(callback.status).toBe(400);
    expect(
      (await callback.text()).includes("Connection could not be completed"),
    ).toBe(true);
    const ordinary = await fetch(
      `${server.url}/api/host/listAccessCredentials`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      },
    );
    expect(ordinary.status).toBe(401);
  });
  it("cleans Arrow, DuckDB and vault resources after a direct native DeleteNode", async () => {
    const deletedSourceId = randomUUID(),
      deletedTableId = randomUUID();
    const stored = vi.spyOn(vault, "store");
    try {
      await host("commitBatch", {
        commands: [
          cmd("CreateDataSource", {
            id: deletedSourceId,
            name: "Disposable",
            type: "local",
            apiKey: "synthetic-disposable-key",
          }),
          cmd("CreateDataTable", {
            id: deletedTableId,
            dataSourceId: deletedSourceId,
            name: "Disposable table",
            table: "disposable",
            fields: [
              {
                id: randomUUID(),
                tableId: deletedTableId,
                name: "value",
                columnName: "value",
                type: "number",
                sensitivity: "cleared",
              },
            ],
          }),
        ],
      });
      const ref = await stored.mock.results[0]!.value;
      expect(await vault.has(ref)).toBe(true);
      const arrow = await engine.queryArrow("SELECT 42::double AS value");
      const imported = (await host("ingestLocalDataFrame", {
        dataTableId: deletedTableId,
        arrow,
        operationId: randomUUID(),
      })) as { dataFrameId: string };
      await host("queryDataFrame", { dataFrameId: imported.dataFrameId });
      const storage = new FileDataFrameStorage(path.join(dir, "frames"));
      expect(await storage.exists(imported.dataFrameId)).toBe(true);
      await user.mutation(api.app.commitBatch, {
        commands: [cmd("DeleteNode", { id: deletedSourceId })],
      });
      await expect
        .poll(() => storage.exists(imported.dataFrameId), { timeout: 10_000 })
        .toBe(false);
      await expect.poll(() => vault.has(ref), { timeout: 10_000 }).toBe(false);
      await expect(
        engine.queryArrow(
          `SELECT * FROM df_${imported.dataFrameId.replaceAll("-", "_")}`,
        ),
      ).rejects.toThrow();
      expect(
        await user.query(api.app.getDataFrameEntry, {
          id: imported.dataFrameId,
        }),
      ).toBeNull();
    } finally {
      stored.mockRestore();
    }
  }, 30_000);
});
