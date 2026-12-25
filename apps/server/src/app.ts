/** Native host + local Convex composition, shared by desktop and standalone web. */
import { convexSources } from "./convex-sources";
import type { standaloneEmbed } from "./standalone-embed";
import { createStaticWebSurface } from "./host/web-surface";
import { applyEmbedHeaders } from "../../web/lib/embed-headers";
import { MAX_LOCAL_ARROW_BYTES } from "@dashframe/types";
import type { AccessConnectionInfo } from "@dashframe/types";
import type { DataFrameStorage, QueryEngine } from "@dashframe/engine";
import { createArrowDataPath } from "@dashframe/engine-server/arrow-data-path";
import type {
  ApiAccessCredentials,
  LocalProjectHandle,
} from "@dashframe/server-core";
import { startLocalConvex } from "@dashframe/convex-local";
import { internal } from "@dashframe/convex-backend/api";
import { serve as nodeServe } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import type { SecretRef, SecretVault } from "@wystack/secret-vault";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { bodyLimit } from "hono/body-limit";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Socket } from "node:net";
import { createConvexIdentity } from "./convex-identity";
import { createHostAuthenticator } from "./host/auth";
import type { HostContext } from "./host/context";
import { createDashboardRefresh } from "./host/data-fetch/embed-refresh";
import { createProductionFetchExecutor } from "./host/data-fetch/production";
import { createHostMetadata } from "./host/convex-metadata";
import { createApplicationOperations } from "./host/dispatch";
import { hostOperationByName } from "./host/registry";
import { NativeTableLifecycle } from "./host/native-tables";
import { mountConvexProxy } from "./host/convex-proxy";
import { HostBatchOutcomeUnknownError } from "./host/commands";
import { readOperationInput } from "./host/operation-input";
import { HostResourceCleanup } from "./host/resource-cleanup";
import { retryConvexMutation } from "./host/retry-convex-mutation";
import { closeHostServer } from "./host/server-lifecycle";
import { createMcpRoute, type McpMode } from "./mcp/route";
import {
  handleConnectorOAuthCallback,
  handleConnectorSetupResume,
  handleConnectorResumeLanding,
  type WebAppHref,
} from "./connector-oauth-callback";
import {
  readOptionalGoogleOAuthConfig,
  type GoogleOAuthConfig,
} from "./connector-setup/oauth-provider";
import { sweep as sweepConnectorSetup } from "./connector-setup/session-store";
import { isLoopbackHost } from "./bind-host";
import { LOCAL_USER_ID } from "./permissions";

type CorsOrigin =
  | string
  | string[]
  | ((
      origin: string,
      c: Context,
    ) => Promise<string | undefined | null> | string | undefined | null);
export interface DashframeServerOptions {
  project: Pick<LocalProjectHandle, "dir" | "workspaceId" | "name">;
  dataFrameStorage?: DataFrameStorage;
  standalone?: ReturnType<typeof standaloneEmbed>;
  web?: { root: string; origins: readonly string[] };
  hostname?: string;
  port?: number;
  /**
   * Listen here, or on any free port when it is taken. Agents save the MCP
   * address, so a host whose user never picks a port must keep the same one.
   */
  preferredPort?: number;
  authToken?: string;
  authRef?: SecretRef;
  /**
   * Supplies the host token once this server owns the project — after local
   * Convex holds `.convex/runtime.lock` and before any route exists. A launch
   * that loses the lock never calls it, so provisioning here cannot disturb the
   * live owner's credentials. Exclusive with `authToken` and `authRef`.
   */
  provisionAuth?: () => Promise<HostAuth>;
  vault?: SecretVault;
  accessCredentials?: ApiAccessCredentials;
  corsOrigin?: CorsOrigin;
  /**
   * Address clients should use to reach this server, when that differs from
   * the one requests arrive on — a dev proxy rewrites Host, so the server
   * cannot see it. Its own request origin is used when unset, which is right
   * for every client that connects directly.
   */
  publicOrigin?: string;
  arrowEngine?: QueryEngine;
  googleOAuth?: GoogleOAuthConfig;
  mcpMode?: McpMode;
  mcpMaxStatefulSessions?: number;
  mcpStatefulSessionTtlMs?: number;
  mcpSessionNow?: () => number;
  convexRuntime?: { binaryPath?: string; functionsDirectory?: string };
}
/** Rejects anything that is not an exact origin, so clients never get a path or query. */
function normalizePublicOrigin(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`publicOrigin is not a valid URL: ${value}`);
  }
  if (parsed.origin !== value)
    throw new Error(`publicOrigin must be an exact origin: ${value}`);
  // A non-HTTP scheme parses and round-trips through URL.origin, but the client
  // would be handed a Convex URL it cannot fetch — fail at startup instead of
  // on every client's access screen.
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    throw new Error(`publicOrigin must be http or https: ${value}`);
  return parsed.origin;
}

/**
 * Where the OAuth callback page links back into the web app. A server that
 * serves the app (`web`) links on its own origin; a dev proxy in front of the
 * app names its origin as `publicOrigin`, already validated as an exact HTTP(S)
 * origin. The desktop server has neither: its app is not in a browser, so the
 * page shows no link.
 */
export function localWebAppHref(
  servesWeb: boolean,
  publicOrigin: string | undefined,
): WebAppHref | undefined {
  if (publicOrigin) return (route) => `${publicOrigin}${route}`;
  return servesWeb ? (route) => route : undefined;
}

/** Exactly one host credential: a vault ref, or a process-memory token. */
export type HostAuth =
  | { authRef: SecretRef; authToken?: undefined }
  | { authToken: string; authRef?: undefined };

export interface DashframeServer {
  url: string;
  port: number;
  convexUrl: string;
  stop(): Promise<void>;
}
export async function createDashframeServer(
  options: DashframeServerOptions,
): Promise<DashframeServer> {
  const serveWeb = await loadStandaloneWeb(options.web);
  const hostname = options.hostname ?? "127.0.0.1";
  // Validate before anything starts: a bad origin must not surface as a
  // client that cannot reach Convex after the server is already up.
  const publicOrigin = normalizePublicOrigin(options.publicOrigin);
  if (options.provisionAuth && (options.authToken || options.authRef))
    throw new Error(
      "provisionAuth cannot be combined with authToken or authRef",
    );
  // Fails closed on a non-loopback bind without a token before any child
  // process starts. A provisioned token is checked once it exists, below.
  const staticAuthenticator = options.provisionAuth
    ? undefined
    : createHostAuthenticator({ ...options, hostname });
  const identity = await createConvexIdentity(
    path.join(options.project.dir, ".convex"),
    options.project.workspaceId,
  );
  let stop: (() => Promise<void>) | undefined;
  const convex = await startLocalConvex({
    projectDir: options.project.dir,
    functionsDirectory:
      options.convexRuntime?.functionsDirectory ??
      path.dirname(
        fileURLToPath(
          import.meta.resolve("@dashframe/convex-backend/package.json"),
        ),
      ),
    binaryPath: options.convexRuntime?.binaryPath,
    auth: identity,
    onUnexpectedExit: () => {
      stop?.().catch(() =>
        console.error("Failed to stop the host after Convex exited"),
      );
    },
  });
  let live: ReturnType<typeof convexSources> | undefined;
  let cleanup: HostResourceCleanup | undefined;
  const native = options.arrowEngine
    ? new NativeTableLifecycle(options.arrowEngine)
    : undefined;
  try {
    // startLocalConvex returned, so this launch holds the project's runtime
    // lock: only now may it provision credentials in the project's vault.
    const auth: { authToken?: string; authRef?: SecretRef } =
      options.provisionAuth
        ? await options.provisionAuth()
        : { authToken: options.authToken, authRef: options.authRef };
    if (options.provisionAuth && !auth.authRef && !auth.authToken) {
      throw new Error(
        "provisionAuth must return a non-empty authRef or authToken",
      );
    }
    const authenticate =
      staticAuthenticator ??
      createHostAuthenticator({ ...options, ...auth, hostname });
    await initializeProject(() =>
      convex.internalClient.mutation(internal.host.initializeProject, {
        workspaceId: options.project.workspaceId,
        projectId: options.project.workspaceId,
        name: options.project.name,
      }),
    );
    try {
      const repaired = await retryConvexMutation(() =>
        convex.internalClient.mutation(
          internal.host.repairGa4MeasureContracts,
          { workspaceId: options.project.workspaceId },
        ),
      );
      if (!repaired.complete)
        console.info(
          "Repaired the first batch of GA4 measure contracts; the backend continues the rest",
          repaired,
        );
    } catch (error) {
      console.error("Failed to repair GA4 measure contracts", error);
    }
    const metadata = createHostMetadata(
      convex.internalClient,
      options.project.workspaceId,
    );
    const serverState: {
      endpoint?: string;
      /** Set once the server listens and its address is known. */
      connection?: AccessConnectionInfo;
    } = {};
    cleanup = new HostResourceCleanup(
      {
        metadata,
        vault: options.vault,
        dataFrameStorage: options.dataFrameStorage,
        dataPlaneRuntime: native?.engine,
      },
      { retirePriorSession: true },
    );
    await cleanup.recoverPendingBatches();
    await cleanup.run();
    const createContext = (
      principal: HostContext["principal"],
    ): HostContext => ({
      principal,
      fetchRestTable: options.standalone?.fetchTable,
      metadata,
      cleanupResources: async () => {
        await cleanup!.run();
        live?.prune();
      },
      vault: options.vault,
      accessCredentials: options.accessCredentials,
      getServerEndpoint: () => serverState.endpoint,
      accessConnectionInfo: serverState.connection,
      dataFrameStorage: options.dataFrameStorage,
      dataPlaneRuntime: native?.engine,
      googleOAuth: options.googleOAuth ?? readOptionalGoogleOAuthConfig(),
    });
    const application = createApplicationOperations({
      convexUrl: convex.url,
      identity,
      context: createContext,
    });
    // Callback and resume requests carry no caller credential. Bind the local
    // server-owned identity at the mount; hosted passes its admitted bound app.
    const connectorCallbackApplication = application.forPrincipal({
      kind: "user",
      userId: LOCAL_USER_ID,
    });
    const resolveContext = async (request: Request) => ({
      principal: await authenticate(request),
    });
    const app = new Hono();
    const sockets = new Set<Socket>();
    const { upgradeWebSocket, injectWebSocket, wss } = createNodeWebSocket({
      app,
    });
    const allowedOrigin = async (
      origin: string,
      c: Context,
    ): Promise<string | undefined> => {
      const configured = options.corsOrigin;
      if (typeof configured === "function")
        return (await configured(origin, c)) ?? undefined;
      if (typeof configured === "string")
        return configured === "*" || configured === origin ? origin : undefined;
      if (Array.isArray(configured))
        return configured.includes(origin) ? origin : undefined;
      try {
        const parsed = new URL(origin);
        return parsed.protocol === "http:" && isLoopbackHost(parsed.hostname)
          ? origin
          : undefined;
      } catch {
        return undefined;
      }
    };
    app.use("*", async (c, next) => {
      // Reject DNS rebinding on tokenless loopback hosts before any public route.
      if (
        isLoopbackHost(hostname) &&
        !auth.authToken &&
        !auth.authRef &&
        !isLoopbackHost(new URL(c.req.url).hostname.replace(/^\[|\]$/g, ""))
      )
        return c.json({ error: "Invalid host" }, 403);
      const origin = c.req.header("origin");
      if (origin && !(await allowedOrigin(origin, c)))
        return c.json({ error: "Origin is not allowed" }, 403);
      c.header("Cache-Control", "no-store");
      await next();
    });
    app.use(
      "*",
      cors({
        origin: allowedOrigin,
        allowHeaders: [
          "Authorization",
          "Content-Type",
          "Mcp-Session-Id",
          "Mcp-Protocol-Version",
          "Last-Event-ID",
        ],
        allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
        exposeHeaders: ["Mcp-Session-Id", "Mcp-Protocol-Version"],
      }),
    );
    app.use(
      "/api/host/*",
      bodyLimit({ maxSize: MAX_LOCAL_ARROW_BYTES + 1024 * 1024 }),
    );
    mountConvexProxy(app, upgradeWebSocket, convex.url);
    app.get("/api/runtime", async (c) => {
      try {
        await authenticate(c.req.raw);
        return c.json({
          convexUrl: `${publicOrigin ?? new URL(c.req.url).origin}/api/convex`,
        });
      } catch {
        return c.json({ error: "Unauthorized" }, 401);
      }
    });
    app.post("/api/runtime", async (c) => {
      try {
        await authenticate(c.req.raw);
        // The server names its own address. Echoing the caller's Origin was
        // wrong for any client that is not proxied same-origin: a desktop
        // renderer dials the loopback port directly while its page origin is
        // the dev server, and a packaged one sends Origin: null.
        return c.json({
          mode: "local",
          status: "local-ready",
          config: {
            convexUrl: `${publicOrigin ?? new URL(c.req.url).origin}/api/convex`,
          },
        });
      } catch {
        return c.json({ error: "Unauthorized" }, 401);
      }
    });
    app.post("/api/convex-token", async (c) => {
      try {
        return c.json(identity.issue(await authenticate(c.req.raw)));
      } catch {
        return c.json({ error: "Unauthorized" }, 401);
      }
    });
    app.post("/api/host/:operation", async (c) => {
      let principal;
      try {
        principal = await authenticate(c.req.raw);
      } catch {
        return c.json({ error: "Unauthorized" }, 401);
      }
      const operation = c.req.param("operation");
      // Only explicitly published native HTTP operations are reachable here.
      if (!hostOperationByName(operation))
        return c.json({ error: "Unknown host operation" }, 404);
      try {
        return c.json(
          await application.execute(
            operation,
            await readOperationInput(c.req.raw),
            {
              principal,
              signal: c.req.raw.signal,
            },
          ),
        );
      } catch (error) {
        if (error instanceof HostBatchOutcomeUnknownError) {
          return c.json(
            {
              error: error.message,
              code: error.code,
              operationId: error.operationId,
            },
            503,
          );
        }
        const message =
          error instanceof Error ? error.message : "Host operation failed";
        return c.json({ error: message }, message === "FORBIDDEN" ? 403 : 400);
      }
    });
    if (native)
      app.route(
        "/data",
        createArrowDataPath({
          engine: native.engine,
          dataFrameStorage: options.dataFrameStorage,
          isFrameAvailable: async (id) => {
            const row = await metadata.getDataFrame(id);
            const location = row?.storage as
              | { type?: string; key?: string }
              | undefined;
            return location?.type === "file" && location.key === id;
          },
          ...(auth.authRef && options.vault
            ? { authRef: auth.authRef, vault: options.vault }
            : { authToken: auth.authToken }),
        }),
      );
    const mcp = createMcpRoute({
      app: application,
      mode: options.mcpMode,
      maxStatefulSessions: options.mcpMaxStatefulSessions,
      statefulSessionTtlMs: options.mcpStatefulSessionTtlMs,
      now: options.mcpSessionNow,
      draftReviewUrl: (draftId) => {
        const href = localWebAppHref(
          serveWeb !== undefined,
          publicOrigin,
        )?.(`/drafts/${draftId}`);
        return href && new URL(href, serverState.endpoint).href;
      },
      appOrigin: (request) =>
        publicOrigin ?? (serveWeb ? new URL(request.url).origin : undefined),
      onClientConnected: (name) => {
        if (serverState.connection)
          serverState.connection.lastClient = { name, connectedAt: Date.now() };
      },
      resolveContext,
    });
    app.all("/mcp", mcp);
    app.get("/api/connectors/oauth/callback", (c) =>
      handleConnectorOAuthCallback(
        c,
        connectorCallbackApplication,
        localWebAppHref(serveWeb !== undefined, publicOrigin),
      ),
    );
    app.get("/api/connectors/setup/:sessionId/resume", (c) =>
      handleConnectorSetupResume(c, connectorCallbackApplication),
    );
    live = convexSources(
      convex.internalClient,
      options.project.workspaceId,
      createContext({ kind: "user", userId: LOCAL_USER_ID }),
    );
    app.post(
      "/api/sources/convex",
      bodyLimit({ maxSize: 65536 }),
      async (c) => {
        try {
          const principal = await authenticate(c.req.raw);
          if (principal.kind !== "user")
            return c.json({ error: "Forbidden" }, 403);
        } catch {
          return c.json({ error: "Unauthorized" }, 401);
        }
        if (!c.req.header("Content-Type")?.startsWith("application/json"))
          return c.json({ error: "Expected JSON" }, 415);
        try {
          return c.json(await live!.handle(await c.req.json()));
        } catch {
          return c.json(
            {
              error:
                "Check the deployment, allowed hosts, query and arguments, then review fields again.",
            },
            400,
          );
        }
      },
    );
    await live.restore();
    mountStandaloneRoutes(
      app,
      options,
      serveWeb,
      authenticate,
      createContext,
      connectorCallbackApplication,
    );
    await sweepConnectorSetup(metadata.connectorSetup, new Date(), 0);
    const { server, port } = await listen(app.fetch, hostname, options);
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    injectWebSocket(server);
    cleanup.start();
    const address = hostname.includes(":") ? `[${hostname}]` : hostname;
    const url = `http://${address}:${port}`;
    serverState.endpoint = `${url}/api`;
    serverState.connection = {
      endpoint: mcpEndpoint(hostname, port, publicOrigin),
      authentication: requiredAuthentication(auth),
      lastClient: null,
    };
    let stopping: Promise<void> | undefined;
    stop = () =>
      (stopping ??= (async () => {
        await live?.close();
        await cleanup?.close();
        native?.close();
        try {
          await closeHostServer(server, wss.clients, sockets);
        } finally {
          await convex.stop();
        }
      })());
    return { url, port, convexUrl: convex.url, stop };
  } catch (error) {
    await live?.close();
    await cleanup?.close();
    native?.close();
    await convex.stop();
    throw error;
  }
}

/** Only a loopback host may start without a credential. */
function requiredAuthentication(auth: {
  authToken?: string;
  authRef?: SecretRef;
}): AccessConnectionInfo["authentication"] {
  return auth.authToken || auth.authRef ? "Bearer" : "none";
}

/** Binds `port`, or `preferredPort` with any free port as its fallback. */
async function listen(
  fetch: Hono["fetch"],
  hostname: string,
  {
    port,
    preferredPort,
  }: Pick<DashframeServerOptions, "port" | "preferredPort">,
) {
  const bind = (requested: number) =>
    new Promise<{ server: ReturnType<typeof nodeServe>; port: number }>(
      (resolve, reject) => {
        const server = nodeServe({ fetch, hostname, port: requested }, (info) =>
          resolve({ server, port: info.port }),
        );
        server.on("error", reject);
      },
    );
  if (preferredPort === undefined) return bind(port ?? 0);
  try {
    return await bind(preferredPort);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    return bind(0);
  }
}

/**
 * The MCP address to hand to a client. A loopback host is dialled directly: the
 * agent runs on the same machine, and a dev proxy in front of the app does not
 * forward `/mcp`. Otherwise the public origin is the address others can reach,
 * and a wildcard bind, which is not an address, reads as this machine.
 */
export function mcpEndpoint(
  hostname: string,
  port: number,
  publicOrigin: string | undefined,
): string {
  if (publicOrigin && !isLoopbackHost(hostname)) return `${publicOrigin}/mcp`;
  const reachable = ["0.0.0.0", "::"].includes(hostname)
    ? "127.0.0.1"
    : hostname;
  const address = reachable.includes(":") ? `[${reachable}]` : reachable;
  return `http://${address}:${port}/mcp`;
}

/** initializeProject is idempotent; a freshly deployed backend may briefly throttle it. */
async function initializeProject(run: () => Promise<unknown>): Promise<void> {
  await retryConvexMutation(run);
}

async function loadStandaloneWeb(web: DashframeServerOptions["web"]) {
  return web ? createStaticWebSurface(web.root) : undefined;
}

function mountStandaloneRoutes(
  app: Hono,
  { standalone, web, publicOrigin, hostname }: DashframeServerOptions,
  serveWeb: Awaited<ReturnType<typeof createStaticWebSurface>> | undefined,
  authenticate: ReturnType<typeof createHostAuthenticator>,
  createContext: (principal: HostContext["principal"]) => HostContext,
  connectorCallbackApplication: ReturnType<typeof createApplicationOperations>,
) {
  if (standalone) {
    const refresh = createDashboardRefresh(createProductionFetchExecutor());
    app.post("/api/embed/dashboards/:id/refresh", async (c) => {
      let principal;
      try {
        principal = await authenticate(c.req.raw);
      } catch {
        return c.json({ error: "Unauthorized" }, 401);
      }
      if (principal.kind !== "user") return c.json({ error: "Forbidden" }, 403);
      const id = c.req.param("id");
      const ids = standalone.tableIds(id);
      const result = await refresh(
        id,
        { ...createContext(principal), requestSignal: c.req.raw.signal },
        ids,
      );
      return c.json(result, result.refreshed === ids.length ? 200 : 502);
    });
  }
  app.get("/", (c, next) =>
    serveWeb && !c.req.query("resumeConnector")
      ? next()
      : handleConnectorResumeLanding(c, connectorCallbackApplication),
  );
  if (serveWeb && web)
    app.get("*", async (c) => {
      if (/^\/(api|data|mcp)(?:\/|$)/.test(c.req.path)) return c.notFound();
      const response = await serveWeb(c.req.raw);
      applyEmbedHeaders(
        response.headers,
        new URL(c.req.url).pathname,
        web.origins,
        publicOrigin,
      );
      // Safari also upgrades loopback addresses, where nothing answers HTTPS.
      // Decided by the bind, never by the request's own Host.
      if (isLoopbackHost(hostname) && !publicOrigin) {
        const csp = response.headers.get("Content-Security-Policy") ?? "";
        response.headers.set(
          "Content-Security-Policy",
          csp.replace("upgrade-insecure-requests", ""),
        );
      }
      // Hono keeps a header already set on the context over the response's own,
      // so without this the API's no-store default would apply to every asset.
      c.header("Cache-Control", response.headers.get("Cache-Control") ?? "");
      return response;
    });
}
