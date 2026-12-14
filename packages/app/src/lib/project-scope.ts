import { queryStatus } from "@/data/query-status";
import { getRuntimeConfig } from "@/data/runtime";
import { api } from "@dashframe/convex-backend/api";
import { useQuery_experimental as useQuery } from "convex/react";

/** The signed-in account on a hosted deployment; local mode has none. */
export function hostedAccount(): string | undefined {
  try {
    const config = getRuntimeConfig() as { subject?: unknown };
    return typeof config.subject === "string" ? config.subject : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The open project's id, joined on a hosted deployment with the signed-in
 * account: what separates one project's and one account's things kept in
 * this browser from another's. `null` until the project is known.
 */
export function useProjectScope(skip = false): string | null {
  const { data } = queryStatus(
    useQuery({ query: api.app.projectInfo, args: skip ? "skip" : {} }),
  );
  const projectId = data?.projectId;
  if (!projectId) return null;
  const account = hostedAccount();
  return account ? `${projectId}:${account}` : projectId;
}
