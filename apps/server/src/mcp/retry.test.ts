/// <reference types="vite/client" />
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { convexTest } from "convex-test";
import { makeFunctionReference } from "convex/server";
import { api } from "@dashframe/convex-backend/api";
import schema from "@dashframe/convex-backend/schema";
import type { LocalConvex } from "@dashframe/convex-local";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Hono } from "hono";
import { createConvexIdentity } from "../convex-identity";
import type { ApplicationOperations } from "../host/application";
import { createHostMetadata } from "../host/convex-metadata";
import { createApplicationOperations } from "../host/dispatch";
import { RecentProposals } from "./recent-proposals";
import { createMcpRoute, type McpMode } from "./route";

const modules = import.meta.glob(
  "../../../../packages/convex-backend/convex/**/*.ts",
);

const principal = { kind: "service", credentialId: "mcp-test" } as const;

async function startHost(root: string, mode: McpMode) {
  const native = convexTest(schema, modules);
  const metadata = createHostMetadata(
    {
      query: native.query,
      mutation: native.mutation,
    } as unknown as LocalConvex["internalClient"],
    "w",
  );
  const host = createApplicationOperations({
    convexUrl: "http://unused.test",
    identity: await createConvexIdentity(root, "w"),
    context: (caller) => ({
      principal: caller,
      metadata,
      getServerEndpoint: () => undefined,
    }),
  });
  // Everything but a draft write goes to Convex over HTTP, which has no server
  // here, so those calls run in process.
  const inProcess = native.withIdentity({
    subject: principal.credentialId,
    issuer: "https://mcp.test",
    workspaceId: "w",
    principalKind: principal.kind,
    credentialId: principal.credentialId,
  });
  const app: ApplicationOperations = {
    forPrincipal: () => app,
    execute(name, input, context) {
      if (name === "draftBatch") return host.execute(name, input, context);
      const args = { ...Object(input) };
      return name === "discardDraft"
        ? inProcess.mutation(api.app.discardDraft, args)
        : inProcess.query(makeFunctionReference<"query">(`app:${name}`), {
            ...args,
            ...(context?.draftId ? { draftId: context.draftId } : {}),
          });
    },
  };
  const http = new Hono();
  http.all(
    "/mcp",
    createMcpRoute({ app, mode, resolveContext: async () => ({ principal }) }),
  );
  /** What the review page does when a person takes a change out. */
  async function removeFirstStep(draftId: string) {
    const person = native.withIdentity({
      subject: "person",
      issuer: "https://mcp.test",
      workspaceId: "w",
      principalKind: "user",
      userId: "person",
    });
    const { logSignature } = await person.query(api.app.getDraft, { draftId });
    await person.mutation(api.app.reviseDraft, {
      draftId,
      expectedLogSignature: logSignature,
      ops: [{ type: "removeCommand", commandIndex: 0 }],
    });
  }
  return {
    app,
    metadata,
    removeFirstStep,
    /** `drop` loses the answer to a tool call the host already carried out. */
    async connect(drop = false) {
      const client = new Client({ name: "retry-test", version: "1" });
      await client.connect(
        new StreamableHTTPClientTransport(new URL("http://mcp.test/mcp"), {
          fetch: async (input, init) => {
            const response = await http.fetch(new Request(input, init));
            if (drop && String(init?.body).includes("tools/call"))
              throw new Error("connection dropped");
            return response;
          },
        }),
      );
      return client;
    },
    stored: () =>
      native.run(async (ctx) => ({
        drafts: await ctx.db.query("drafts").collect(),
        log: await ctx.db.query("draftLog").collect(),
        batches: await ctx.db.query("hostBatches").collect(),
      })),
  };
}

/** The batch is saved, but neither its answer nor the first checks arrive. */
function loseNextOutcome({
  metadata,
}: Awaited<ReturnType<typeof startHost>>): void {
  let failNextObservation = false;
  const getHostBatch = metadata.getHostBatch.bind(metadata);
  vi.spyOn(metadata, "getHostBatch").mockImplementation(async (input) => {
    if (failNextObservation) {
      failNextObservation = false;
      throw new Error("backend unavailable");
    }
    return getHostBatch(input);
  });
  const execute = metadata.executeHostBatch.bind(metadata);
  vi.spyOn(metadata, "executeHostBatch").mockImplementationOnce(
    async (input) => {
      await execute(input);
      failNextObservation = true;
      throw new Error("lost response after commit");
    },
  );
  vi.spyOn(metadata, "settleHostBatch").mockRejectedValueOnce(
    new Error("backend unavailable"),
  );
}

describe("MCP durable batch retries", () => {
  let root = "";
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "dashframe-mcp-retry-"));
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  });

  it("stateless returns a lost-acknowledgement retry ID without duplicating commands", async () => {
    const host = await startHost(root, "stateless");
    const client = await host.connect();
    loseNextOutcome(host);
    const commands = [
      {
        type: "CreateDashboard",
        args: { id: crypto.randomUUID(), name: "One draft command" },
      },
    ];
    const first = await client.callTool({
      name: "draft_batch",
      arguments: { commands },
    });
    expect(first.isError).toBe(true);
    expect(first.structuredContent).toMatchObject({
      code: "HOST_BATCH_OUTCOME_UNKNOWN",
      operationId: expect.any(String),
    });
    const { operationId } = Object(first.structuredContent);
    const second = await client.callTool({
      name: "draft_batch",
      arguments: { commands, operationId },
    });
    expect(second.isError).not.toBe(true);
    const state = await host.stored();
    expect(state.drafts).toHaveLength(1);
    expect(state.log).toHaveLength(1);
    expect(state.batches).toEqual([
      expect.objectContaining({ operationId, status: "completed" }),
    ]);
    expect(second.structuredContent).toMatchObject({
      draftId: state.drafts[0]?.draftId,
    });
  });

  const proposal = {
    name: "propose_dashboard",
    arguments: {
      name: "Sales",
      intent: "Follow sales",
      items: [{ note: "Hi" }],
    },
  };

  it("confirms a proposal whose acknowledgement was lost by itself", async () => {
    const host = await startHost(root, "stateful");
    const client = await host.connect();
    loseNextOutcome(host);
    const result = await client.callTool(proposal);
    expect(result.isError).not.toBe(true);
    const { drafts, log } = await host.stored();
    expect(result.structuredContent).toMatchObject({
      draftId: drafts[0]?.draftId,
    });
    expect([drafts.length, log.length]).toEqual([1, 2]);
  });

  it.each<[string, McpMode, { name: string; arguments: object }]>([
    ["a proposal", "stateful", proposal],
    ["a proposal", "stateless", proposal],
    [
      "a batch",
      "stateful",
      {
        name: "draft_batch",
        arguments: {
          commands: [
            {
              type: "CreateDashboard",
              args: { id: crypto.randomUUID(), name: "Sales" },
            },
          ],
        },
      },
    ],
  ])(
    "answers %s sent again after a dropped connection with the first draft (%s)",
    async (_what, mode, request) => {
      const host = await startHost(root, mode);
      const call = { name: request.name, arguments: { ...request.arguments } };
      await expect(
        host.connect(true).then((client) => client.callTool(call)),
      ).rejects.toThrow("connection dropped");
      const client = await host.connect();
      const again = await client.callTool(call);
      const before = await host.stored();
      expect(before.drafts).toHaveLength(1);
      const { draftId } = before.drafts[0]!;
      expect(again.structuredContent).toMatchObject({ draftId });
      expect(JSON.stringify(again.content)).toContain("nothing was added");

      // Once a person has discarded it, the same request is a new one.
      await host.app.execute("discardDraft", { draftId }, { principal });
      const fresh = await client.callTool(call);
      expect(fresh.isError).not.toBe(true);
      expect(Object(fresh.structuredContent).draftId).not.toBe(draftId);
    },
  );

  it("saves a repeated proposal anew once its steps or the session's draft changed", async () => {
    const host = await startHost(root, "stateful");
    const client = await host.connect();
    const note = (text: string, draftId?: string) => ({
      name: "propose_dashboard",
      arguments: { name: text, items: [], ...(draftId ? { draftId } : {}) },
    });
    const draftOf = async (request: ReturnType<typeof note>) =>
      Object((await client.callTool(request)).structuredContent).draftId;
    const names = async (draftId: string) =>
      (await host.stored()).log
        .filter((entry) => entry.draftId === draftId)
        .map(({ command }) => Object(command.args).name);

    const first = await draftOf(note("A"));
    // Later additions leave what the call saved in place.
    await draftOf(note("B"));
    expect(await draftOf(note("A"))).toBe(first);
    expect(await names(first)).toEqual(["A", "B"]);

    await host.removeFirstStep(first);
    expect(await draftOf(note("A"))).toBe(first);
    expect(await names(first)).toEqual(["B", "A"]);

    // Another session opened a second draft, and this one moves on to it.
    const second = Object(
      (await (await host.connect()).callTool(note("C"))).structuredContent,
    ).draftId;
    expect(await draftOf(note("D", second))).toBe(second);
    expect(await draftOf(note("A"))).toBe(second);
    expect(await names(second)).toEqual(["C", "D", "A"]);
  });

  it("saves for a waiting repeat when the first attempt fails", async () => {
    const proposals = new RecentProposals();
    const call = { principal: "p", tool: "propose_dashboard", args: {} };
    const result = { content: [], structuredContent: { draftId: "d" } };
    const stopped = Promise.withResolvers<typeof result>();
    let saves = 0;
    const save = async () => {
      saves += 1;
      return result;
    };
    const readSteps = async () => [];
    const attempts = Promise.allSettled([
      proposals.run(call, readSteps, () => stopped.promise),
      proposals.run(call, readSteps, save),
      proposals.run(call, readSteps, save),
    ]);
    stopped.reject(new Error("connection closed"));
    expect((await attempts).map(({ status }) => status)).toEqual([
      "rejected",
      "fulfilled",
      "fulfilled",
    ]);
    expect(saves).toBe(1);
  });
});
