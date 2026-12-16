import { describe, expect, it } from "vite-plus/test";

import { createInsightScheduler } from "./insight-scheduler";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("framed report Insight scheduler", () => {
  it("runs one at a time, chart presentations first, FIFO within each tier", async () => {
    const scheduler = createInsightScheduler();
    const order: string[] = [];
    const gate = deferred();
    let running = 0;
    const job = (name: string, wait?: Promise<void>) => async () => {
      running += 1;
      expect(running).toBe(1);
      order.push(name);
      await wait;
      running -= 1;
    };

    const all = [
      scheduler.schedule(job("active", gate.promise)),
      scheduler.schedule(job("normal1")),
      scheduler.schedule(job("normal2")),
      scheduler.schedule(job("normal3")),
      scheduler.schedule(job("high1"), "high"),
      scheduler.schedule(job("high2"), "high"),
    ];
    gate.resolve();
    await Promise.all(all);

    expect(order).toEqual([
      "active",
      "high1",
      "high2",
      "normal1",
      "normal2",
      "normal3",
    ]);
  });

  it("rejects every queued request on close without starting it", async () => {
    const scheduler = createInsightScheduler();
    const gate = deferred();
    const started: string[] = [];
    const active = scheduler.schedule(async () => {
      await gate.promise;
      return "done";
    });
    const queued = [
      scheduler.schedule(async () => started.push("normal")),
      scheduler.schedule(async () => started.push("high"), "high"),
    ];

    scheduler.close();
    for (const request of queued)
      await expect(request).rejects.toThrow("Report closed");
    await expect(
      scheduler.schedule(async () => started.push("late"), "high"),
    ).rejects.toThrow("Report closed");
    gate.resolve();
    await expect(active).resolves.toBe("done");
    expect(started).toEqual([]);
  });
});
