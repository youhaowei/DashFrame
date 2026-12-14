import type { UUID } from "@dashframe/types";
import type { HostContext } from "../context";
import type { LiveFetchExecutor } from "../data-fetch";
import { CoalescedOperation } from "./streaming";
import { TableRefreshError } from "./materializer";
import { PublicationOutcomeUnknownError } from "./publisher";

/** Only the standalone mount supplies the table list, never the request body. */
export async function refreshEmbeddedTables(
  execute: LiveFetchExecutor,
  context: HostContext,
  ids: readonly UUID[],
) {
  const first = ids[0];
  if (!first) return { refreshed: 0, tables: [] };
  try {
    const result = await execute({
      context,
      insight: { baseTableId: first, selectedFields: [], metrics: [] },
      target: { kind: "refresh", restTableIds: ids },
    });
    if (result.status !== "ready") throw new Error("REFRESH_FAILED");
    return {
      refreshed: ids.length,
      tables: ids.map((tableId) => ({ tableId, status: "refreshed" })),
    };
  } catch (error) {
    // A lost acknowledgement cannot prove that the transaction rolled back.
    const fallback =
      error instanceof PublicationOutcomeUnknownError ? "unknown" : "unchanged";
    const failed =
      error instanceof TableRefreshError ? error.tableId : undefined;
    return {
      refreshed: 0,
      tables: ids.map((tableId) => ({
        tableId,
        status: tableId === failed ? "failed" : fallback,
      })),
    };
  }
}

/** One in-flight batch per dashboard in this standalone workspace. */
export function createDashboardRefresh(execute: LiveFetchExecutor) {
  type Result = Awaited<ReturnType<typeof refreshEmbeddedTables>>;
  const pending = new Map<string, CoalescedOperation<Result>>();
  return async function refresh(
    id: string,
    context: HostContext,
    ids: readonly UUID[],
  ): Promise<Result> {
    const signal = context.requestSignal;
    signal?.throwIfAborted();
    const existing = pending.get(id);
    if (existing) {
      if (existing.joinable) return existing.wait(signal);
      // The last viewer left. Let its cancelled batch release the transfer slot.
      await existing.promise;
      return refresh(id, context, ids);
    }
    const operation = new CoalescedOperation((requestSignal) =>
      refreshEmbeddedTables(
        execute,
        { ...context, requestSignal },
        ids,
      ).finally(() => pending.delete(id)),
    );
    pending.set(id, operation);
    return operation.wait(signal);
  };
}
