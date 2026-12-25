/**
 * What the published `dashframe` package does before it starts the server, so
 * that one command is enough: the checkout's build and setup steps are done by
 * hand there and by this file here.
 */
import {
  backendTarget,
  provisionBackendBinary,
  verifyBackendBinary,
} from "@dashframe/convex-local";
import { randomBytes } from "node:crypto";
import { access, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { EnvHttpProxyAgent, fetch as proxiedFetch } from "undici";

/** Files the published package carries beside its code. */
export interface InstalledApp {
  version: string;
  /** Fixed, so that bookmarks and connected AI clients survive a restart. */
  port: number;
  webRoot: string;
  functionsDirectory: string;
}

/**
 * npm installs without a word when DuckDB's file for this computer could not be
 * downloaded, and npx then keeps using that incomplete copy. Removes the copy,
 * so that the next run downloads it again. `installedPath` is inside it.
 */
export async function ensureComplete(
  installedPath: string,
  loadDuckDB: () => Promise<unknown> = () => import("@dashframe/engine-server"),
): Promise<void> {
  try {
    await loadDuckDB();
  } catch (error) {
    const isMissing =
      error instanceof Error &&
      "code" in error &&
      error.code === "MODULE_NOT_FOUND";
    if (!isMissing) throw error;
    const npxCopy = /^.*[\\/]_npx[\\/][0-9a-f]+(?=[\\/]node_modules[\\/])/.exec(
      installedPath,
    )?.[0];
    if (npxCopy) await rm(npxCopy, { recursive: true, force: true });
    const next = npxCopy ? "run the command again" : "install it again";
    throw new Error(
      `DashFrame was not downloaded completely. Check the connection and ${next}.`,
      { cause: error },
    );
  }
}

/** One updating line in a terminal; elsewhere, such as in a log, a line per tenth. */
function progressReporter() {
  const inPlace = process.stderr.isTTY;
  const step = inPlace ? 1 : 10;
  let shown = -step;
  return (received: number, total: number | undefined): void => {
    if (!total) return;
    const percent = Math.floor((received / total) * 100);
    if (percent < shown + step) return;
    shown = percent - (percent % step);
    const line = `  ${percent}% of ${Math.round(total / 1_000_000)} MB`;
    const end = inPlace && percent < 100 ? "" : "\n";
    process.stderr.write(`${inPlace ? "\r" : ""}${line}${end}`);
  };
}

/** Downloads the pinned database engine the first time, and after a bad copy. */
export async function ensureBackend(
  environment: NodeJS.ProcessEnv,
): Promise<void> {
  if (environment.DASHFRAME_CONVEX_BINARY) return;
  const target = backendTarget();
  if (await verifyBackendBinary().catch(() => undefined)) return;
  console.error("Downloading the local database (first run only)…");
  // Node's own fetch ignores HTTPS_PROXY on the versions we support.
  const dispatcher = new EnvHttpProxyAgent();
  try {
    await provisionBackendBinary(undefined, target, {
      fetch: ((
        url: string,
        init: { signal: AbortSignal; headers: Record<string, string> },
      ) =>
        proxiedFetch(url, { ...init, dispatcher })) as unknown as typeof fetch,
      onProgress: progressReporter(),
    });
  } catch (error) {
    const { message, cause } = error as Error;
    const detail = cause instanceof Error ? cause.message : message;
    throw new Error(
      `Could not download the local database from github.com: ${detail}. ` +
        "Check the connection (HTTPS_PROXY is respected) and run the command again; it continues where it stopped.",
      { cause: error },
    );
  } finally {
    await dispatcher.close();
  }
}

async function exists(file: string): Promise<boolean> {
  return access(file).then(
    () => true,
    () => false,
  );
}

/**
 * Connector passwords are only stored encrypted, so give this computer its own
 * owner-only key. Never makes a second key for secrets that already exist: they
 * were written under one the person holds, and need that one.
 */
export async function withSecretKey(
  dataDir: string,
  environment: NodeJS.ProcessEnv,
): Promise<NodeJS.ProcessEnv> {
  if (
    environment.DASHFRAME_SECRET_KEY !== undefined ||
    environment.DASHFRAME_SECRET_KEY_FILE !== undefined
  )
    return environment;
  const file = path.join(dataDir, "secret.key");
  if (!(await exists(file))) {
    const blobs = path.join(dataDir, "access-credentials", "blobs");
    if ((await readdir(blobs).catch(() => [])).length > 0) return environment;
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    await writeFile(file, `${randomBytes(32).toString("base64")}\n`, {
      mode: 0o600,
      flag: "wx",
    });
  }
  return { ...environment, DASHFRAME_SECRET_KEY_FILE: file };
}

/** Whether a DashFrame server answers at an address an earlier run recorded. */
export async function isDashframe(url: string): Promise<boolean> {
  try {
    const response = await fetch(new URL("/api/runtime", url), {
      signal: AbortSignal.timeout(3_000),
    });
    const body = (await response.json()) as { convexUrl?: unknown };
    return response.ok && typeof body.convexUrl === "string";
  } catch {
    return false;
  }
}
