/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import schema from "@dashframe/convex-backend/schema";
import type { LocalConvex } from "@dashframe/convex-local";
import type { DataFrameStorage } from "@dashframe/engine";

import type { HostContext } from "./context";
import { createHostMetadata } from "./convex-metadata";
import {
  HostResourceCleanup,
  SESSION_FRAME_SWEEP_INTERVAL_MS,
  SESSION_FRAME_TTL_MS,
} from "./resource-cleanup";

const modules = import.meta.glob(
  "../../../../packages/convex-backend/convex/**/*.ts",
);
let native: ReturnType<typeof convexTest>;
let files: Set<string>;
let context: Pick<HostContext, "dataFrameStorage"> & {
  metadata: ReturnType<typeof createHostMetadata>;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-01T00:00:00Z") });
  native = convexTest(schema, modules);
  files = new Set();
  context = {
    metadata: createHostMetadata(
      {
        query: native.query,
        mutation: native.mutation,
      } as unknown as LocalConvex["internalClient"],
      "w",
    ),
    dataFrameStorage: {
      delete: async (id: string) => {
        files.delete(id);
      },
    } as unknown as DataFrameStorage,
  };
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);
async function preview(count = 1) {
  const ids = Array.from({ length: count }, () => crypto.randomUUID());
  for (const id of ids) {
    files.add(id);
    await context.metadata.publishMaterialization({
      target: { kind: "ephemeral" },
      sources: [],
      result: { id, fieldIds: [], rowCount: 0, schema: [] },
      definitionFingerprint: "fingerprint",
      provenance: { connectorKind: "local", bindingVersion: "v1" },
      fetchedAt: Date.now(),
    });
  }
  return ids;
}

it("retires every prior-session preview at a standalone start, across drains, but none made since", async () => {
  await preview(30);
  advance(1);
  const cleanup = new HostResourceCleanup(context, {
    retirePriorSession: true,
  });
  advance(1);
  const current = await preview();
  await cleanup.run();
  await cleanup.run();
  expect([...files]).toEqual(current);
});

// Hosted builds a HostResourceCleanup per request, and opening a workspace is
// not a session boundary: another tab may still be reading a recent frame.
it("expires previews by age on a host whose start is not a session boundary", async () => {
  const run = () => new HostResourceCleanup(context).run();
  const [old] = await preview();
  advance(SESSION_FRAME_TTL_MS - SESSION_FRAME_SWEEP_INTERVAL_MS);
  const [recent] = await preview();
  await run();
  expect([...files]).toEqual([old, recent]);
  advance(SESSION_FRAME_SWEEP_INTERVAL_MS + 1);
  await run();
  expect([...files]).toEqual([recent]);
});

it("still reclaims queued resources when expiry fails, and retries with the same cutoff", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const [prior, queued] = await preview(2);
  advance(1);
  const cleanup = new HostResourceCleanup(context, {
    retirePriorSession: true,
  });
  await context.metadata.removeDataFrame(queued!);
  vi.spyOn(context.metadata, "expireServerSessionFrames").mockRejectedValueOnce(
    new Error("backend unavailable"),
  );
  await cleanup.run();
  expect([...files]).toEqual([prior]);
  advance(SESSION_FRAME_SWEEP_INTERVAL_MS);
  await cleanup.run();
  expect([...files]).toEqual([]);
});
