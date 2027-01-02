import { expect, it, vi } from "vite-plus/test";
import { HostedWorkspacePool } from "./hosted-workspace-pool";

function barrier() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

it("reclaims idle capacity only after close and coalesces the replacement startup", async () => {
  const closing = barrier();
  const closeA = vi.fn(() => closing.promise);
  const open = vi.fn(async (id: string) => ({
    resources: id,
    close: id === "a" ? closeA : async () => {},
  }));
  const pool = new HostedWorkspacePool(1, open);
  await pool.run("a", "owner-a", async () => null);
  const first = pool.run("b", "owner-b", async (value) => value);
  const second = pool.run("b", "owner-b", async (value) => value);
  await vi.waitFor(() => expect(closeA).toHaveBeenCalledOnce());
  expect(open).toHaveBeenCalledTimes(1);
  closing.release();
  expect(await Promise.all([first, second])).toEqual(["b", "b"]);
  expect(open).toHaveBeenCalledTimes(2);
  await pool.close();
});

it("shares startup, binds owners, limits allocation, and drains accepted work", async () => {
  const opening = barrier();
  const running = barrier();
  const entered = barrier();
  const close = vi.fn(async () => {});
  const resources = {};
  const open = vi.fn(async () => {
    await opening.promise;
    return { resources, close };
  });
  const pool = new HostedWorkspacePool(1, open);
  const first = pool.run("workspace-a", "owner-a", async (value) => {
    expect(value).toBe(resources);
    entered.release();
    await running.promise;
    return "first";
  });
  const second = pool.run("workspace-a", "owner-a", async (value) => value);
  await expect(
    pool.run("workspace-a", "owner-b", async () => null),
  ).rejects.toThrow("FORBIDDEN");
  await expect(
    pool.run("workspace-b", "owner-b", async () => null),
  ).rejects.toThrow("capacity");
  expect(open).toHaveBeenCalledTimes(1);
  const shutdown = pool.close();
  expect(pool.close()).toBe(shutdown);
  await expect(
    pool.run("workspace-a", "owner-a", async () => null),
  ).rejects.toThrow("shutting down");
  opening.release();
  await entered.promise;
  await expect(second).resolves.toBe(resources);
  expect(close).not.toHaveBeenCalled();
  running.release();
  await expect(first).resolves.toBe("first");
  await shutdown;
  expect(close).toHaveBeenCalledOnce();
});

it("evicts failed startup but keeps resources after a request failure", async () => {
  const close = vi.fn(async () => {});
  const open = vi
    .fn()
    .mockRejectedValueOnce(new Error("startup cleaned up"))
    .mockResolvedValue({ resources: "ready", close });
  const pool = new HostedWorkspacePool(1, open);
  await expect(pool.run("a", "owner", async () => null)).rejects.toThrow(
    "startup cleaned up",
  );
  await expect(
    pool.run("a", "owner", async () => {
      throw new Error("query failed");
    }),
  ).rejects.toThrow("query failed");
  await expect(pool.run("a", "owner", async (value) => value)).resolves.toBe(
    "ready",
  );
  expect(open).toHaveBeenCalledTimes(2);
  await pool.close();
  expect(close).toHaveBeenCalledOnce();
});

it("keeps a workspace active until a streamed response drains", async () => {
  const remaining = barrier();
  let consumerSignal: AbortSignal | undefined;
  const close = vi.fn(async () => {});
  const pool = new HostedWorkspacePool(1, async () => ({
    resources: {},
    close,
  }));
  const response = await pool.runRequest(
    "workspace-a",
    "owner-a",
    new Request("https://app.invalid/api/runtime"),
    Date.now() + 10_000,
    async (_resources, signal) => {
      consumerSignal = signal;
      return new Response(
        new ReadableStream({
          async start(controller) {
            controller.enqueue(new TextEncoder().encode("first"));
            await remaining.promise;
            controller.close();
          },
        }),
      );
    },
    10_000,
  );
  const shutdown = pool.close();
  await Promise.resolve();
  expect(close).not.toHaveBeenCalled();
  const reader = response.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toBe("first");
  remaining.release();
  expect((await reader.read()).done).toBe(true);
  expect(consumerSignal?.aborted).toBe(true);
  await shutdown;
  expect(close).toHaveBeenCalledOnce();
});

it("bounds a response by the verified credential expiry", async () => {
  let consumerSignal: AbortSignal | undefined;
  const pool = new HostedWorkspacePool(1, async () => ({
    resources: {},
    close: async () => {},
  }));
  const response = await pool.runRequest(
    "workspace-a",
    "owner-a",
    new Request("https://app.invalid/api/runtime"),
    Date.now() + 20,
    async (_resources, signal) => {
      consumerSignal = signal;
      return new Response(new ReadableStream({ start() {} }));
    },
    10_000,
  );
  const reader = response.body!.getReader();
  await expect(reader.read()).resolves.toMatchObject({ done: true });
  expect(consumerSignal?.aborted).toBe(true);
  await pool.close();
});
