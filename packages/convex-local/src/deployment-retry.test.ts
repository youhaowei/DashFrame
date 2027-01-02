import { describe, expect, it } from "vite-plus/test";
import {
  DeploymentFailure,
  isTransientDeploymentDiagnostic,
  retryDeployment,
} from "./deployment-retry.js";

const schemaTimeout =
  "Error fetching POST http://127.0.0.1:62065/api/deploy2/start_push 400 Bad Request: Error: Hit an error while pushing: Hit an error while evaluating your schema: Function execution timed out (maximum duration: 1s).";
const rateLimited =
  "Error fetching POST http://127.0.0.1:62065/api/deploy2/start_push 429 Too Many Requests: Try again later";

describe("bounded local deployment retries", () => {
  it.each([schemaTimeout, rateLimited])(
    "retries a recognized cold-start failure after cleanup",
    async (diagnostic) => {
      const events: string[] = [];
      const result = await retryDeployment(
        async () => {
          events.push("attempt");
          try {
            if (events.length === 1)
              throw new DeploymentFailure(
                diagnostic,
                isTransientDeploymentDiagnostic(diagnostic),
              );
            return "deployed";
          } finally {
            events.push("stopped");
          }
        },
        async (ms) => {
          events.push(`wait:${ms}`);
        },
      );
      expect(result).toBe("deployed");
      expect(events).toEqual([
        "attempt",
        "stopped",
        "wait:1000",
        "attempt",
        "stopped",
      ]);
    },
  );
});
