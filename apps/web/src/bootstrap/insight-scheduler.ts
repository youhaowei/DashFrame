import type { InsightPriority } from "@dashframe/app";

type Job = {
  run: () => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
};

/**
 * Runs one Insight transfer at a time for a framed report. A tile's chart
 * presentation call is `high`, so it overtakes other tiles' waiting canonical
 * calls; each tier stays FIFO. `close` rejects everything still queued.
 */
export function createInsightScheduler() {
  const queues: Record<InsightPriority, Job[]> = { high: [], normal: [] };
  let active = false;
  let closed = false;

  async function start(job: Job) {
    active = true;
    try {
      // The run starts here, so its caller's deadline starts on dequeue.
      job.resolve(await job.run());
    } catch (error) {
      job.reject(error);
    } finally {
      active = false;
      next();
    }
  }

  function next() {
    if (active || closed) return;
    const job = queues.high.shift() ?? queues.normal.shift();
    if (job) void start(job);
  }

  return {
    schedule<T>(
      run: () => Promise<T>,
      priority: InsightPriority = "normal",
    ): Promise<T> {
      if (closed) return Promise.reject(new Error("Report closed"));
      return new Promise<T>((resolve, reject) => {
        queues[priority].push({
          run,
          resolve: resolve as (value: unknown) => void,
          reject,
        });
        next();
      });
    },
    close() {
      closed = true;
      const error = new Error("Report closed");
      for (const job of [...queues.high.splice(0), ...queues.normal.splice(0)])
        job.reject(error);
    },
  };
}
