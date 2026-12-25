/**
 * How a command finds the server on this computer. `serve` picks a free port by
 * default, so it records its address, never its token, in the data directory.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { UsageError } from "./args";

export interface Endpoint {
  url: string;
  pid: number;
  project?: string;
}

const endpointFile = (dataDir: string) => path.join(dataDir, "server.json");

// A server that was killed leaves its record; its port may now be another
// program's, which must not receive a token.
function isRunning({ pid }: Endpoint) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Running servers, newest first: each project can have its own. */
export function readEndpoints(dataDir: string): Endpoint[] {
  try {
    const value: unknown = JSON.parse(
      readFileSync(endpointFile(dataDir), "utf8"),
    );
    if (!Array.isArray(value)) return [];
    return (value as (Partial<Endpoint> | null)[]).filter(
      (entry): entry is Endpoint =>
        typeof entry?.url === "string" &&
        typeof entry.pid === "number" &&
        isRunning(entry as Endpoint),
    );
  } catch {
    return [];
  }
}

function writeEndpoints(dataDir: string, endpoints: Endpoint[]) {
  writeFileSync(endpointFile(dataDir), `${JSON.stringify(endpoints)}\n`, {
    mode: 0o600,
  });
}

/**
 * The server a command should use. With several projects open, only the person
 * knows which one they mean: a wrong guess would import into the other project.
 */
export function chooseEndpoint(
  running: Endpoint[],
  project?: string,
): Endpoint | undefined {
  const matching =
    project === undefined
      ? running
      : running.filter((endpoint) => endpoint.project === project);
  if (matching.length < 2 && (matching.length || !running.length))
    return matching[0];
  let reason = `No running server has the project ${project}. Open now:`;
  if (project === undefined)
    reason = "More than one project is open. Name one with --project <folder>:";
  // A killed server's record can outlive it when its process id is reused.
  else if (matching.length)
    reason = `More than one server is recorded for ${project}. Name one with --url <address>:`;
  throw new UsageError(
    [
      reason,
      ...(matching.length ? matching : running).map(
        ({ url, project: dir }) => `  ${dir ?? "unknown"}  ${url}`,
      ),
    ].join("\n"),
  );
}

/** Best effort: a server still works when nothing can find it by itself. */
export function recordEndpoint(
  dataDir: string,
  url: string,
  project: string,
): () => void {
  const others = () =>
    readEndpoints(dataDir).filter(({ pid }) => pid !== process.pid);
  try {
    mkdirSync(dataDir, { recursive: true });
    writeEndpoints(dataDir, [{ url, pid: process.pid, project }, ...others()]);
  } catch {
    console.warn(
      "[dashframe] could not record the server address; pass --url to commands",
    );
  }
  return () => {
    const running = others();
    if (running.length > 0) writeEndpoints(dataDir, running);
    else rmSync(endpointFile(dataDir), { force: true });
  };
}
