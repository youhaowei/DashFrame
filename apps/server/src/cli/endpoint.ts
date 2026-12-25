/**
 * How a command finds the server on this computer. `serve` picks a free port by
 * default, so it records its address, never its token, in the data directory.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

interface Endpoint {
  url: string;
  pid: number;
  project?: string;
}

const endpointFile = (dataDir: string) => path.join(dataDir, "server.json");

export function readEndpoint(dataDir: string): Endpoint | undefined {
  try {
    const value = JSON.parse(
      readFileSync(endpointFile(dataDir), "utf8"),
    ) as Partial<Endpoint>;
    if (typeof value.url !== "string" || typeof value.pid !== "number")
      return undefined;
    // A server that was killed leaves its record; its port may now be another
    // program's, which must not receive a token.
    process.kill(value.pid, 0);
    return { url: value.url, pid: value.pid, project: value.project };
  } catch {
    return undefined;
  }
}

/** Best effort: a server still works when nothing can find it by itself. */
export function recordEndpoint(
  dataDir: string,
  url: string,
  project: string,
): () => void {
  // Another project's server may be running; it is found again after this one.
  const previous = readEndpoint(dataDir);
  try {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(
      endpointFile(dataDir),
      `${JSON.stringify({ url, pid: process.pid, project })}\n`,
      { mode: 0o600 },
    );
  } catch {
    console.warn(
      "[dashframe] could not record the server address; pass --url to commands",
    );
  }
  return () => {
    if (readEndpoint(dataDir)?.pid !== process.pid) return;
    if (previous)
      writeFileSync(endpointFile(dataDir), `${JSON.stringify(previous)}\n`);
    else rmSync(endpointFile(dataDir), { force: true });
  };
}
