import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { CONVEX_VERSION } from "./binary.js";
import {
  DeploymentFailure,
  isTransientDeploymentDiagnostic,
  retryDeployment,
} from "./deployment-retry.js";

/**
 * What `convex deploy` would send, prepared at build time by the pinned Convex
 * CLI, so that an installed app needs neither the CLI nor a bundler.
 */
export const PUSH_REQUEST_FILE = "push.json";

export interface PreparedPush {
  /** Changes whenever the functions or the Convex version do. */
  digest: string;
  request: Record<string, unknown>;
}

/** Undefined for a source checkout, whose functions the CLI must bundle. */
export async function readPreparedPush(
  directory: string,
): Promise<PreparedPush | undefined> {
  let contents: string;
  try {
    contents = await readFile(path.join(directory, PUSH_REQUEST_FILE), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const hash = createHash("sha256").update(contents).digest("hex");
  return {
    digest: `${CONVEX_VERSION}:${hash}`,
    request: JSON.parse(contents) as Record<string, unknown>,
  };
}

const DEADLINE_MS = 120_000;
/** How long the backend holds one request while it checks the documents. */
const SCHEMA_POLL_MS = 10_000;

type SchemaStatus =
  | { type: "inProgress" | "raceDetected" | "complete" }
  | { type: "failed"; error: string; tableName: string | null };

function schemaProblem(status: SchemaStatus): string {
  if (status.type !== "failed")
    return "Local Convex function deployment failed: another deployment replaced the schema.";
  const table = status.tableName ?? "unknown table";
  return `Local Convex function deployment failed: saved data does not fit the new schema (${table}): ${status.error}`;
}

/** The three requests that `convex deploy` makes. */
export async function deployPreparedPush(
  url: string,
  adminKey: string,
  request: PreparedPush["request"],
): Promise<void> {
  await retryDeployment(async () => {
    const deadline = AbortSignal.timeout(DEADLINE_MS);
    const post = async (step: string, body: object): Promise<unknown> => {
      const response = await fetch(`${url}/api/deploy2/${step}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Convex ${adminKey}`,
        },
        body: JSON.stringify({ ...body, adminKey, dryRun: false }),
        signal: deadline,
      });
      if (response.ok) return response.json();
      const text = (await response.text()).replaceAll(adminKey, "[redacted]");
      throw new DeploymentFailure(
        `Local Convex function deployment failed: ${step} answered ${response.status}: ${text}`,
        response.status === 429 || isTransientDeploymentDiagnostic(text),
      );
    };
    try {
      const startPush = (await post("start_push", request)) as {
        schemaChange: unknown;
      };
      let status: SchemaStatus;
      do {
        status = (await post("wait_for_schema", {
          schemaChange: startPush.schemaChange,
          timeoutMs: SCHEMA_POLL_MS,
        })) as SchemaStatus;
      } while (status.type === "inProgress");
      if (status.type !== "complete")
        throw new DeploymentFailure(schemaProblem(status), false);
      await post("finish_push", { startPush, message: null });
    } catch (error) {
      if (deadline.aborted)
        throw new DeploymentFailure(
          "Local Convex function deployment timed out.",
          false,
        );
      throw error;
    }
  });
}
