import { frameTableName } from "@dashframe/engine";
import type { UUID } from "@dashframe/types";
import type { SecretRef } from "@wystack/secret-vault";
import {
  resourceReferenceScanCapPayload,
  RESOURCE_REFERENCE_SCAN_CAP_CODE,
} from "@dashframe/convex-backend/model";
import type { HostContext } from "./context";
import type { HostMetadata, LocalRecoveryMetadata } from "./metadata";
import type { HostedLifecycleMetadata } from "./hosted-convex-lifecycle";

export type CleanupMetadata = Pick<
  HostMetadata,
  "listCleanup" | "claimCleanup" | "ackCleanup" | "expireServerSessionFrames"
> &
  (
    | (LocalRecoveryMetadata & Pick<HostMetadata, "settleHostBatch">)
    | Pick<
        HostedLifecycleMetadata,
        "listRecoverableHostBatches" | "recoverHostBatch"
      >
  );

type CleanupContext = Pick<HostContext, "vault" | "dataFrameStorage"> & {
  dataPlaneRuntime?: Pick<
    NonNullable<HostContext["dataPlaneRuntime"]>,
    "unregisterTable"
  >;
  metadata: CleanupMetadata;
};

/**
 * How long an unreferenced ephemeral result stays readable. A chart or an
 * agent may hold its frame id for as long as a tab or conversation is open, so
 * this covers a working day rather than one request.
 */
export const SESSION_FRAME_TTL_MS = 24 * 60 * 60 * 1000;
export const SESSION_FRAME_SWEEP_INTERVAL_MS = 60 * 60 * 1000;
/** A hosted workspace checks this often, in memory, whether a sweep is due. */
export const SWEEP_CHECK_INTERVAL_MS = 60 * 1000;
/** Batches one check may expire; a longer backlog resumes at the next check. */
const SWEEP_BATCHES_PER_CHECK = 40;

interface FrameSweep {
  dueAt: number;
  /** Fixed for one sweep, which runs over as many drains as it has batches. */
  createdBefore?: number;
  resumeAfter?: number;
}
// Hosted builds one HostResourceCleanup per request, so a workspace's pacing
// belongs to its long-lived storage rather than to the instance.
const frameSweeps = new WeakMap<object, FrameSweep>();

function reportCleanupFailure(error: unknown, retained: string): void {
  // Match the structured payload, never the message text: `String(error)` is
  // Convex's internal serialization of the payload, not a contract.
  const cap = resourceReferenceScanCapPayload(error);
  if (cap) {
    console.error(
      `[dashframe] ${RESOURCE_REFERENCE_SCAN_CAP_CODE}: ${cap.message}`,
      error,
    );
    return;
  }
  console.warn(`[dashframe] Resource cleanup deferred; ${retained}`);
}

/** Drain committed cleanup records; retain failures for a later pass or restart. */
export class HostResourceCleanup {
  private active: Promise<void> | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private closed = false;
  /**
   * `retirePriorSession` expires every ephemeral frame that already exists,
   * whatever its age. Only a host whose start is the session boundary may set
   * it: opening a hosted workspace is not one, since its tabs outlive the pool.
   */
  constructor(
    private readonly ctx: CleanupContext,
    options: { retirePriorSession?: boolean } = {},
  ) {
    if (options.retirePriorSession && ctx.dataFrameStorage)
      frameSweeps.set(ctx.dataFrameStorage, {
        dueAt: 0,
        createdBefore: Date.now(),
      });
  }

  async recoverPendingBatches(): Promise<void> {
    const metadata = this.ctx.metadata;
    let cursor: string | null = null;
    // The caller must exclusively fence workspace startup before recovery.
    // Hosted recovery sends only IDs; stored principals and staged secrets stay
    // inside the backend transaction that cancels the abandoned batch.
    if ("listRecoverableHostBatches" in metadata) {
      for (;;) {
        const page = await metadata.listRecoverableHostBatches({
          paginationOpts: { cursor, numItems: 100 },
        });
        for (const batch of page.page)
          await metadata.recoverHostBatch({ operationId: batch.operationId });
        if (page.isDone) return;
        cursor = page.continueCursor;
      }
    }
    for (;;) {
      const page = await metadata.listPendingHostBatches({
        paginationOpts: { cursor, numItems: 100 },
      });
      for (const batch of page.page) {
        await metadata.settleHostBatch({
          operationId: batch.operationId,
          principal: batch.principal,
          requestHash: batch.requestHash,
          stagedRefs: batch.stagedRefs,
        });
      }
      if (page.isDone) return;
      cursor = page.continueCursor;
    }
  }

  start(): void {
    this.timer = setInterval(() => this.run(), 1000);
    this.timer.unref();
  }
  /**
   * Run only while a frame sweep is due. A hosted workspace drains its outbox
   * on writes, so polling the backend every second, as `start` does, would be
   * waste; but a workspace that is only read must still expire its frames.
   */
  startFrameSweeps(): void {
    this.timer = setInterval(() => this.sweepFrames(), SWEEP_CHECK_INTERVAL_MS);
    this.timer.unref();
  }
  private async sweepFrames(): Promise<void> {
    if (this.active) return;
    for (
      let batch = 0;
      batch < SWEEP_BATCHES_PER_CHECK && !this.closed && this.sweepIsDue();
      batch++
    )
      await this.run();
  }
  private sweepIsDue(): boolean {
    const storage = this.ctx.dataFrameStorage;
    return !!storage && Date.now() >= (frameSweeps.get(storage)?.dueAt ?? 0);
  }
  run(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (!this.active) {
      this.active = this.drain()
        .catch((error: unknown) => {
          reportCleanupFailure(error, "durable records retained");
        })
        .finally(() => {
          this.active = undefined;
        });
    }
    return this.active;
  }
  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    await this.active;
  }
  /**
   * Expire one batch of ephemeral frames when a sweep is due. One batch per
   * drain, because a publication waits for the drain that retires its blobs.
   */
  private async expireSessionFrames(): Promise<void> {
    const storage = this.ctx.dataFrameStorage;
    if (!storage) return;
    const now = Date.now();
    const sweep: FrameSweep = frameSweeps.get(storage) ?? { dueAt: 0 };
    if (now < sweep.dueAt) return;
    const createdBefore = sweep.createdBefore ?? now - SESSION_FRAME_TTL_MS;
    // Claim the batch before awaiting, so concurrent requests do not repeat it.
    // A failed sweep keeps its cutoff and starts over at the next interval.
    const dueAt = now + SESSION_FRAME_SWEEP_INTERVAL_MS;
    frameSweeps.set(storage, { dueAt, createdBefore });
    try {
      const resumeAfter = await this.ctx.metadata.expireServerSessionFrames({
        createdBefore,
        ...(sweep.resumeAfter === undefined
          ? {}
          : { resumeAfter: sweep.resumeAfter }),
      });
      frameSweeps.set(
        storage,
        resumeAfter === null
          ? { dueAt }
          : { dueAt: 0, createdBefore, resumeAfter },
      );
    } catch (error: unknown) {
      reportCleanupFailure(error, "ephemeral frames retained");
    }
  }
  private async drain(): Promise<void> {
    await this.expireSessionFrames();
    let cursor: string | null = null;
    for (;;) {
      const page = await this.ctx.metadata.listCleanup({
        paginationOpts: { cursor, numItems: 100 },
      });
      for (const candidate of page.page) {
        if (this.closed) return;
        await this.clean(candidate.cleanupId);
      }
      if (page.isDone) return;
      cursor = page.continueCursor;
    }
  }
  private async clean(cleanupId: string): Promise<void> {
    try {
      const job = await this.ctx.metadata.claimCleanup({
        cleanupId: cleanupId,
      });
      if (!job) return;
      if (job.kind === "frame") {
        if (!this.ctx.dataFrameStorage) return;
        await this.ctx.dataPlaneRuntime?.unregisterTable(
          frameTableName(job.resourceId),
        );
        await this.ctx.dataFrameStorage.delete(job.resourceId as UUID);
      } else {
        if (!this.ctx.vault) return;
        await this.ctx.vault.delete(job.resourceId as SecretRef);
      }
      await this.ctx.metadata.ackCleanup({
        cleanupId: job.cleanupId,
        claimToken: job.claimToken,
      });
    } catch (error: unknown) {
      reportCleanupFailure(error, "durable record retained");
    }
  }
}
