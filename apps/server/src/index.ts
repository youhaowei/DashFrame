#!/usr/bin/env bun
/**
 * `dashframe serve` — Bun CLI entry for the headless DashFrame server.
 *
 * Starts the same Convex-backed native host the Electron main process uses, backed
 * by an on-disk DashFrame project. Web dev can point `VITE_DASHFRAME_URL` at the
 * printed URL.
 */
import type { QueryEngine } from "@dashframe/engine";
import { FileDataFrameStorage } from "@dashframe/engine-server/file-dataframe-storage";
import {
  ApiAccessCredentials,
  CREDENTIAL_CLASS,
  FileMappingStore,
  openLocalProject,
  type LocalProjectHandle,
} from "@dashframe/server-core";
import { SecretRegistry, SecretVault } from "@wystack/secret-vault";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import {
  createDashframeServer,
  mcpEndpoint,
  type DashframeServer,
  type DashframeServerOptions,
} from "./app";
import { standaloneEmbed } from "./standalone-embed";
import { embedOrigins } from "../../web/lib/embed-headers";
import { isLoopbackHost } from "./bind-host";
import { readOptionalGoogleOAuthConfig } from "./connector-setup/oauth-provider";
import type { McpMode } from "./mcp/route";
import { recordEndpoint } from "./cli/endpoint";
import type { InstalledApp } from "./cli/installed";
import { resolveDataDir } from "./data-dir";
import {
  ENCRYPTED_FILE_BACKEND_NAME,
  EncryptedFileSecretBackend,
  loadSecretKeyring,
} from "./secret-file-backend";

export { resolveDataDir };

export interface CliOptions {
  hostname?: string;
  port?: number;
  mcpMode?: McpMode;
  project?: string;
  dataDir?: string;
  name?: string;
  corsOrigin?: string | string[];
  publicOrigin?: string;
  token?: string;
  help?: boolean;
}

const DEFAULT_WEB_PROJECT_DIR = path.join(
  homedir(),
  ".DashFrame",
  "web-project",
);
function printHelp(): void {
  console.log(`dashframe serve

Starts a DashFrame server. Run "dashframe help" for the commands that work with
a running one.

Options:
  --project <dir>         Project directory (default: DASHFRAME_PROJECT_DIR or ~/.DashFrame/web-project)
  --data-dir <dir>        Host-local data directory (default: DASHFRAME_DATA_DIR or ~/.DashFrame/data)
  --bind <addr>           Bind address as host[:port] (default: 127.0.0.1:0)
  --token <token>         Require Bearer token auth (or set DASHFRAME_AUTH_TOKEN)
  --host <host>           Bind host alias (default: 127.0.0.1)
  --port <port>           Bind port alias (default: 0, OS-assigned)
  --mcp-mode <mode>       MCP transport: stateful (default) or stateless
  --name <name>           Project display name when initializing
  --cors-origin <origin>  Allowed browser origin; repeat or comma-separate for multiple
  --public-origin <origin>  Address clients use to reach this server, when a proxy
                          sits in front of it; defaults to the request's own origin
  --help                  Show this help

Optional local web serving:
  DASHFRAME_WEB_ROOT            Built web directory (apps/web/dist).
  DASHFRAME_EMBED_ORIGINS       Comma-separated exact parent origins (default deny).
  DASHFRAME_EMBED_REST          JSON map of report ID to {imported table ID: GET URL}.
  DASHFRAME_REST_ALLOWED_HOSTS  Private REST exceptions as comma-separated host:port.
                                For private DNS, allow both name and resolved IPs.

Security boundary:
  The server exposes the selected local DashFrame project over HTTP and WebSocket.
  The default bind is loopback-only and safe to run without a token. Binding to
  0.0.0.0 or another network interface makes the project reachable from that
  network, so a non-loopback bind requires --token or DASHFRAME_AUTH_TOKEN.
  A token is not TLS and not multi-user authorization.

Secret encryption:
  Set DASHFRAME_SECRET_KEY_FILE to an owner-only key file (the group and world
  mode bits must be clear; 0600 is the usual choice), or DASHFRAME_SECRET_KEY
  directly. The value must be canonical padded base64 encoding of 32 bytes; one
  trailing newline is allowed in either spelling.

  DASHFRAME_SECRET_KEY_PREVIOUS holds a comma-separated list of retired keys in
  the same encoding. They are used only to DECRYPT blobs written before a
  rotation; new secrets are always written with the active key. Dropping a key
  from this list permanently loses access to any secret still stored under it.

  To rotate: generate a new key, set it as DASHFRAME_SECRET_KEY, and move the
  old value into DASHFRAME_SECRET_KEY_PREVIOUS. Rotation does NOT re-encrypt
  existing secrets — they stay under the key that wrote them, so rotating limits
  future exposure but does not remediate a compromised key. Full remediation
  means revoking and re-issuing the affected access credentials.

  All three variables are read once at startup; restart the server after
  changing any of them.

  With no key configured the server fails closed. Named access credentials are
  unavailable, nothing is written to disk in the clear, and credential-bearing
  writes are refused outright: there is no plaintext fallback.
`);
}

function readValue(args: string[], index: number, flag: string): string {
  const value = args[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${flag} requires a value`);
  }
  return value;
}

function parseMcpMode(raw: string): McpMode {
  if (raw === "stateful" || raw === "stateless") return raw;
  throw new Error(
    `Invalid --mcp-mode "${raw}": expected "stateful" or "stateless"`,
  );
}

export function parsePort(raw: string): number {
  if (!raw.trim()) {
    throw new Error(`Invalid --port "${raw}"`);
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid --port "${raw}"`);
  }
  return port;
}

function appendCorsOrigins(
  current: CliOptions["corsOrigin"],
  raw: string,
): string[] {
  const values = raw
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  let existing: string[] = [];
  if (Array.isArray(current)) {
    existing = current;
  } else if (current) {
    existing = [current];
  }
  return [...existing, ...values];
}

function applyBind(opts: CliOptions, raw: string): void {
  if (!raw.trim()) {
    throw new Error("--bind requires a non-empty address");
  }

  // A full-form IPv6 literal (e.g. `::1`, `fe80::1`) has multiple colons and
  // must be bracketed to disambiguate the host from a `:port` suffix. Catch it
  // before the port-only branch below, which would otherwise misread `::1:4000`
  // as port `:1:4000`.
  if (!raw.startsWith("[") && raw.indexOf(":") !== raw.lastIndexOf(":")) {
    throw new Error(
      `Invalid --bind "${raw}": bracket IPv6 addresses as [host]:port, e.g. [::1]:4000`,
    );
  }

  if (raw.startsWith(":")) {
    opts.port = parsePort(raw.slice(1));
    return;
  }

  if (raw.startsWith("[")) {
    const end = raw.indexOf("]");
    if (end === -1) {
      throw new Error(`Invalid --bind "${raw}"`);
    }
    opts.hostname = raw.slice(1, end);
    const suffix = raw.slice(end + 1);
    if (suffix) {
      if (!suffix.startsWith(":")) {
        throw new Error(`Invalid --bind "${raw}"`);
      }
      opts.port = parsePort(suffix.slice(1));
    }
    return;
  }

  const colon = raw.lastIndexOf(":");
  if (colon > 0 && raw.indexOf(":") === colon) {
    opts.hostname = raw.slice(0, colon);
    opts.port = parsePort(raw.slice(colon + 1));
    return;
  }

  opts.hostname = raw;
}

export function parseArgs(args: string[]): CliOptions {
  const opts: CliOptions = {};

  const normalizedArgs = args[0] === "serve" ? args.slice(1) : args;

  let i = 0;
  while (i < normalizedArgs.length) {
    i = parseArgAt(opts, normalizedArgs, i);
    i += 1;
  }

  return opts;
}

function parseArgAt(opts: CliOptions, args: string[], index: number): number {
  const arg = args[index]!;

  switch (arg) {
    case "--help":
    case "-h":
      opts.help = true;
      return index;
    case "--bind":
      applyBind(opts, readValue(args, index, arg));
      return index + 1;
    case "--host":
      opts.hostname = readValue(args, index, arg);
      return index + 1;
    case "--port":
      opts.port = parsePort(readValue(args, index, arg));
      return index + 1;
    case "--mcp-mode":
      opts.mcpMode = parseMcpMode(readValue(args, index, arg));
      return index + 1;
    case "--project":
      opts.project = readValue(args, index, arg);
      return index + 1;
    case "--data-dir":
      opts.dataDir = readValue(args, index, arg);
      return index + 1;
    case "--name":
      opts.name = readValue(args, index, arg);
      return index + 1;
    case "--cors-origin":
      opts.corsOrigin = appendCorsOrigins(
        opts.corsOrigin,
        readValue(args, index, arg),
      );
      return index + 1;
    case "--public-origin":
      opts.publicOrigin = readValue(args, index, arg);
      return index + 1;
    case "--token":
      opts.token = readValue(args, index, arg);
      return index + 1;
    default:
      throw new Error(`Unknown argument "${arg}"`);
  }
}

/**
 * Fail-closed auth gate. Loopback binds are reachable only from this machine,
 * so a token is optional there. A non-loopback bind exposes the project to the
 * network and must carry a CLI or environment token; there is no opt-out.
 * Throws (rather than warns) so a forgotten token never silently exposes data.
 */
export function assertBindIsSafe(opts: CliOptions): void {
  if (isLoopbackHost(opts.hostname) || opts.token) {
    return;
  }
  throw new Error(
    `Refusing to bind ${opts.hostname} without an authentication token: ` +
      `a non-loopback bind exposes this project to the network. Pass ` +
      `--token <token> or set DASHFRAME_AUTH_TOKEN.`,
  );
}

export interface StandaloneSecretServices {
  vault?: SecretVault;
  accessCredentials?: ApiAccessCredentials;
}

interface NativeEngineModule {
  NativeDuckDBEngine: new () => QueryEngine;
}

type LoadNativeEngineModule = () => Promise<NativeEngineModule>;

/**
 * Load and initialize the native engine only when `dashframe serve` starts.
 *
 * Keeping the value import dynamic preserves the server app's transport-only
 * import boundary: code that imports `@dashframe/server/app` for tests or an
 * alternate host does not load a platform native addon. The standalone CLI,
 * however, has one supported execution engine. If the binding is absent or
 * cannot initialize, startup fails explicitly; there is no WASM fallback.
 */
export async function createStandaloneArrowEngine(
  loadModule: LoadNativeEngineModule = () => import("@dashframe/engine-server"),
): Promise<QueryEngine> {
  let engine: QueryEngine | undefined;
  try {
    const { NativeDuckDBEngine } = await loadModule();
    engine = new NativeDuckDBEngine();
    await engine.initialize();
    return engine;
  } catch (error) {
    try {
      await engine?.dispose();
    } catch {
      // Preserve the startup failure as the operator-facing cause. Disposal is
      // best-effort here; NativeDuckDBEngine also releases partial init state.
    }
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Native DuckDB is required by dashframe serve but failed to initialize: ${reason}`,
      { cause: error },
    );
  }
}

export function resolveProjectDirectory(
  opts: CliOptions,
  environment: NodeJS.ProcessEnv = process.env,
): string {
  return (
    opts.project ?? environment.DASHFRAME_PROJECT_DIR ?? DEFAULT_WEB_PROJECT_DIR
  );
}

/** Prefer an explicit CLI token, with an environment fallback for hosted runtimes. */
export function resolveAuthToken(
  opts: CliOptions,
  environment: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const token = opts.token ?? environment.DASHFRAME_AUTH_TOKEN;
  return token === "" ? undefined : token;
}

/** Refuse any configuration that places host-local access data in the project. */
export function assertAccessRootOutsideProject(
  projectDir: string,
  dataDir: string,
): void {
  const projectRoot = resolveExistingPathSegments(projectDir);
  const accessRoot = resolveExistingPathSegments(
    path.join(dataDir, "access-credentials"),
  );
  // macOS (APFS/HFS+) and Windows are case-insensitive by default, so a
  // byte-wise compare lets `--data-dir /Project/data` slip past a project at
  // `/project` — the same directory, spelled differently. Case-fold both sides
  // there so the containment check matches what the filesystem actually does.
  const foldCase =
    process.platform === "darwin" || process.platform === "win32";
  const relative = path.relative(
    foldCase ? projectRoot.toLowerCase() : projectRoot,
    foldCase ? accessRoot.toLowerCase() : accessRoot,
  );
  if (
    relative === "" ||
    (!relative.startsWith(`..${path.sep}`) &&
      relative !== ".." &&
      !path.isAbsolute(relative))
  ) {
    throw new Error(
      "Refusing to place host-local access credentials inside the project directory. " +
        "Choose a separate --data-dir or DASHFRAME_DATA_DIR.",
    );
  }
}

/** Resolve symlinks in existing ancestors while preserving missing suffixes. */
function resolveExistingPathSegments(targetPath: string): string {
  let candidate = path.resolve(targetPath);
  const missingSegments: string[] = [];
  while (true) {
    let resolved: string;
    try {
      // Resolved into a local before the `path.join` below, purely so the
      // throwing call and the array handling read as separate steps. Both
      // orders are correct — arguments evaluate left to right, so an inlined
      // `realpathSync` would throw before `reverse()` ever ran.
      resolved = realpathSync(candidate);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") {
        // ENOTDIR (a file used as a directory), EACCES (unreadable ancestor):
        // real misconfigurations that deserve an operator-legible message
        // rather than a bare syscall error from deep in the CLI.
        throw new Error(
          `cannot resolve --data-dir "${targetPath}": ${code ?? "unknown error"}`,
          { cause: error },
        );
      }
      const parent = path.dirname(candidate);
      if (parent === candidate) return path.resolve(targetPath);
      missingSegments.push(path.basename(candidate));
      candidate = parent;
      continue;
    }
    // Copy before reversing — `reverse()` mutates in place.
    return path.join(resolved, ...[...missingSegments].reverse());
  }
}

/** Compose the optional standalone-server vault when key material is present. */
export async function createStandaloneSecretServices(
  dataDir: string,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<StandaloneSecretServices> {
  const keyring = await loadSecretKeyring(environment);
  if (!keyring) return {};

  const accessRoot = path.join(dataDir, "access-credentials");
  const registry = new SecretRegistry();
  const backend = new EncryptedFileSecretBackend(
    path.join(accessRoot, "blobs"),
    keyring,
  );
  // Permanent mapping identifier: NEVER change after secrets may exist under it.
  // Registered WITHOUT `fallback: true`: only explicitly configured classes
  // may land in this host-local encrypted store; classes without a default
  // stay fail-closed.
  registry.register(ENCRYPTED_FILE_BACKEND_NAME, backend);
  registry.setClassDefault(
    CREDENTIAL_CLASS.ServeToken,
    ENCRYPTED_FILE_BACKEND_NAME,
  );
  // OAuth connector onboarding stores its token bundle through this vault, so
  // connector keys need a default here or `serve` cannot complete a connection
  // at all.
  //
  // Credential blobs and mappings belong to this host. Convex stores only refs;
  // copying a project to another host does not transfer secret authority.
  registry.setClassDefault(
    CREDENTIAL_CLASS.ConnectorKey,
    ENCRYPTED_FILE_BACKEND_NAME,
  );

  const vault = new SecretVault(
    registry,
    new FileMappingStore(path.join(accessRoot, "mappings.json")),
  );
  return {
    vault,
    accessCredentials: new ApiAccessCredentials(vault, accessRoot),
  };
}

export function createStandaloneServerOptions(
  opts: CliOptions,
  project: LocalProjectHandle,
  secretServices: StandaloneSecretServices,
  arrowEngine: QueryEngine,
  installed?: InstalledApp,
): DashframeServerOptions {
  const webRoot = process.env.DASHFRAME_WEB_ROOT || installed?.webRoot;
  return {
    project,
    dataFrameStorage: new FileDataFrameStorage(
      path.join(project.dir, "dataframes"),
    ),
    standalone: standaloneEmbed(process.env),
    convexRuntime: installed && {
      functionsDirectory: installed.functionsDirectory,
    },
    web: webRoot
      ? {
          root: webRoot,
          origins: embedOrigins(process.env.DASHFRAME_EMBED_ORIGINS),
        }
      : undefined,
    hostname: opts.hostname,
    port: opts.port,
    preferredPort: opts.port === undefined ? installed?.port : undefined,
    mcpMode: opts.mcpMode,
    corsOrigin: opts.corsOrigin,
    publicOrigin: opts.publicOrigin,
    authToken: opts.token,
    arrowEngine,
    ...secretServices,
    googleOAuth: readOptionalGoogleOAuthConfig(),
  };
}

const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/**
 * A signal's default action skips "exit" handlers, and with them the one that
 * stops Convex. Covers startup, before there is a server to close.
 */
function exitOnSignal(): () => void {
  const exit = () => process.exit(1);
  for (const signal of STOP_SIGNALS) process.on(signal, exit);
  return () => {
    for (const signal of STOP_SIGNALS) process.off(signal, exit);
  };
}

function closeOnSignal(
  project: LocalProjectHandle,
  server: DashframeServer,
  engine: QueryEngine,
): void {
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    await shutdownStandaloneResources({ project, server, engine });
  };
  // SIGHUP is the terminal window closing.
  for (const signal of STOP_SIGNALS) process.on(signal, () => void close());
}

export interface StandaloneShutdownResources {
  project: Pick<LocalProjectHandle, "close">;
  server: Pick<DashframeServer, "stop">;
  engine: Pick<QueryEngine, "dispose">;
}

/** Stop the host and Convex before disposing the native engine. */
export async function shutdownStandaloneResources(
  resources: StandaloneShutdownResources,
  exit: (code: number) => void = (code) => process.exit(code),
): Promise<void> {
  let exitCode = 0;
  for (const stop of [
    () => resources.server.stop(),
    () => resources.engine.dispose(),
    () => resources.project.close(),
  ]) {
    try {
      await stop();
    } catch {
      exitCode = 1;
      console.error("[dashframe] resource shutdown failed");
    }
  }
  exit(exitCode);
}

async function disposeEngineAfterStartupFailure(
  engine: QueryEngine | undefined,
): Promise<void> {
  try {
    await engine?.dispose();
  } catch (error) {
    console.error(
      "[dashframe] error disposing native DuckDB engine after startup failure:",
      error,
    );
  }
}

async function closeProjectAfterStartupFailure(
  project: LocalProjectHandle,
): Promise<void> {
  try {
    await project.close();
  } catch {
    console.error("[dashframe] closing project after startup failure failed");
  }
}

/** Starts the server and returns its address, or nothing after `--help`. */
export async function main(
  args = process.argv.slice(2),
  installed?: InstalledApp,
): Promise<string | undefined> {
  const parsedOptions = parseArgs(args);
  if (parsedOptions.help) {
    printHelp();
    return undefined;
  }
  const opts = {
    ...parsedOptions,
    token: resolveAuthToken(parsedOptions),
  };

  assertBindIsSafe(opts);

  const projectDir = resolveProjectDirectory(opts);
  const dataDir = resolveDataDir(opts);
  let environment = process.env;
  if (installed) {
    const setup = await import("./cli/installed");
    await setup.ensureBackend(environment);
    environment = await setup.withSecretKey(dataDir, environment);
    console.log("Starting DashFrame…");
  }
  const secretServices = await createStandaloneSecretServices(
    dataDir,
    environment,
  );
  // Only meaningful once a vault exists: the check guards where host-local
  // access-credential blobs land, and a keyless serve never writes any. Running
  // it unconditionally would hard-fail an unusual --project/--data-dir layout
  // over a feature that host never enabled.
  if (secretServices.vault) {
    assertAccessRootOutsideProject(projectDir, dataDir);
  }

  const startupDone = exitOnSignal();
  const project = await openLocalProject({
    dir: projectDir,
    name: opts.name,
  });

  let engine: QueryEngine | undefined;
  let server: DashframeServer;
  try {
    engine = await createStandaloneArrowEngine();
    if (!installed) console.log("[dashframe] native DuckDB engine ready");
    server = await createDashframeServer(
      createStandaloneServerOptions(
        opts,
        project,
        secretServices,
        engine,
        installed,
      ),
    );
  } catch (error) {
    await disposeEngineAfterStartupFailure(engine);
    await closeProjectAfterStartupFailure(project);
    throw error;
  }

  startupDone();
  closeOnSignal(project, server, engine);
  // A wildcard bind address is not one every system can connect to.
  const port = Number(new URL(server.url).port || 80);
  const { origin } = new URL(
    mcpEndpoint(opts.hostname ?? "127.0.0.1", port, undefined),
  );
  process.on("exit", recordEndpoint(dataDir, origin, project.dir));

  if (installed) {
    console.log(`\nDashFrame is running at ${origin}`);
    if (opts.port === undefined && server.port !== installed.port)
      console.log(
        `Another program is using port ${installed.port}, so this address will change next time. ` +
          "Pass --port <port> to choose a fixed one.",
      );
    console.log(`Your data stays on this computer, in ${project.dir}`);
    console.log("Press Ctrl+C to stop.\n");
    return origin;
  }

  console.log(`[dashframe] project: ${project.dir}`);
  // Enabled/disabled only — never key material, and never a key ID derived
  // from it.
  //
  // Three states, not two. A key with no `--token` encrypts at rest but leaves
  // named access credentials inert: issuing one needs a credential to
  // authenticate with, and presenting one cannot authenticate you either,
  // because the resolver only joins the chain behind a primary auth mechanism.
  // Reporting that as plain "enabled" would promise a capability the server
  // does not have.
  if (!secretServices.vault) {
    console.log(
      "[dashframe] secret encryption: disabled (no DASHFRAME_SECRET_KEY/_FILE; named access credentials unavailable)",
    );
  } else if (opts.token) {
    console.log(
      "[dashframe] secret encryption: enabled (named access credentials available)",
    );
  } else {
    console.log(
      "[dashframe] secret encryption: enabled at rest, but named access " +
        "credentials require --token; without one this server accepts " +
        "unauthenticated loopback requests, as it does with no key set.",
    );
  }
  console.log(`[dashframe] listening: ${server.url}`);
  console.log("[dashframe] ready");
  return server.url;
}

if (import.meta.main) {
  try {
    await main();
  } catch (err) {
    // Operator-facing CLI: print a one-line reason and exit non-zero rather
    // than dumping a stack trace for expected failures like the auth gate.
    console.error(`[dashframe] ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  }
}
