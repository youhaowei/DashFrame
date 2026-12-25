import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { CONVEX_VERSION } from "./binary.js";
import {
  DeploymentFailure,
  isTransientDeploymentDiagnostic,
  retryDeployment,
} from "./deployment-retry.js";
import { hasErrorCode, isRecord } from "./narrow.js";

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
    if (hasErrorCode(error, "ENOENT")) return undefined;
    throw error;
  }
  const request: unknown = JSON.parse(contents);
  if (!isRecord(request))
    throw new Error(
      `${PUSH_REQUEST_FILE} is damaged. Install DashFrame again.`,
    );
  const hash = createHash("sha256").update(contents).digest("hex");
  return { digest: `${CONVEX_VERSION}:${hash}`, request };
}

const DEADLINE_MS = 120_000;
/** How long the backend holds one request while it checks the documents. */
const SCHEMA_POLL_MS = 10_000;

function schemaProblem(status: Record<string, unknown>): string {
  if (status.type === "raceDetected")
    return "Local Convex function deployment failed: another deployment replaced the schema.";
  if (status.type !== "failed")
    return `Local Convex function deployment failed: unknown schema status ${String(status.type)}.`;
  const table = String(status.tableName ?? "unknown table");
  return `Local Convex function deployment failed: saved data does not fit the new schema (${table}): ${String(status.error)}`;
}

/** The three requests that `convex deploy` makes. */
export async function deployPreparedPush(
  url: string,
  adminKey: string,
  request: PreparedPush["request"],
): Promise<void> {
  await retryDeployment(async () => {
    const deadline = AbortSignal.timeout(DEADLINE_MS);
    const post = async (step: string, body: object) => {
      const response = await fetch(`${url}/api/deploy2/${step}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Convex ${adminKey}`,
        },
        body: JSON.stringify({ ...body, adminKey, dryRun: false }),
        signal: deadline,
      });
      if (response.ok) {
        const answer: unknown = await response.json();
        if (isRecord(answer)) return answer;
        throw new DeploymentFailure(
          `Local Convex function deployment failed: ${step} gave an unexpected answer.`,
          false,
        );
      }
      const text = (await response.text()).replaceAll(adminKey, "[redacted]");
      throw new DeploymentFailure(
        `Local Convex function deployment failed: ${step} answered ${response.status}: ${text}`,
        response.status === 429 || isTransientDeploymentDiagnostic(text),
      );
    };
    try {
      const startPush = await post("start_push", request);
      let status: Record<string, unknown>;
      do {
        status = await post("wait_for_schema", {
          schemaChange: startPush.schemaChange,
          timeoutMs: SCHEMA_POLL_MS,
        });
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
