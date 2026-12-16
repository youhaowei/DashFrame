import type { createHostedWorkspaceResourceFactory } from "./hosted-workspace-resources";
import { type CleanupMetadata, HostResourceCleanup } from "./resource-cleanup";

type HostedWorkspaceResources = Awaited<
  ReturnType<Awaited<ReturnType<typeof createHostedWorkspaceResourceFactory>>>
>["resources"];

/**
 * Expire ephemeral frames for as long as the pool holds the workspace, whether
 * or not requests arrive. Closing stops the timer and waits for a running pass
 * before the engine and stores go away.
 */
export function withFrameSweeps<
  T extends Pick<
    HostedWorkspaceResources,
    "vault" | "dataFrameStorage" | "getEngine"
  >,
>(
  workspace: { resources: T; close(): Promise<void> },
  metadata: CleanupMetadata,
): { resources: T; close(): Promise<void> } {
  const { resources } = workspace;
  const cleanup = new HostResourceCleanup({
    metadata,
    vault: resources.vault,
    dataFrameStorage: resources.dataFrameStorage,
    dataPlaneRuntime: {
      // Resolved per frame: the engine restarts its worker after a failure.
      unregisterTable: async (name) =>
        (await resources.getEngine()).unregisterTable(name),
    },
  });
  cleanup.startFrameSweeps();
  return {
    resources,
    async close() {
      await cleanup.close();
      await workspace.close();
    },
  };
}
