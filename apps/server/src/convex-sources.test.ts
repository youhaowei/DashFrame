import { afterEach, beforeEach, it, expect, vi } from "vite-plus/test";
import {
  inspectRows,
  runQuery,
  firstResult,
} from "@dashframe/connector-convex";
import type { InternalClient } from "@dashframe/convex-local";
import type { HostContext } from "./host/context";
import { convexSources } from "./convex-sources";
import type { Binding } from "./convex-supervisor";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("./host/data-fetch/production", () => ({
  createProductionFetchExecutor: () => refresh,
}));
vi.mock("@dashframe/connector-convex", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dashframe/connector-convex")>()),
  runQuery: vi.fn(),
  firstResult: vi.fn(),
}));

const query = { url: "http://127.0.0.1:3210", path: "datasets:rows", args: {} };
const rows = [{ count: 1 }];
const signature = inspectRows(rows).signature;
const columns = [{ name: "count", type: "number" as const }];
const sourceId = crypto.randomUUID();
const tableId = crypto.randomUUID();
function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
});
afterEach(() => vi.useRealTimers());
const flush = () => vi.advanceTimersByTimeAsync(0);

function fixture(initial?: Binding) {
  let binding: Binding = initial ?? { query, columns, signature, tableId };
  const statuses: string[] = [];
  const frames: string[][] = [];
  const streams: Array<{
    signal: AbortSignal;
    emit: (value: unknown) => void;
    disconnect: () => void;
  }> = [];
  vi.mocked(runQuery).mockImplementation(
    (_query, _allowed, signal, emit) =>
      new Promise<void>((resolve) => {
        streams.push({ signal, emit, disconnect: resolve });
        signal.addEventListener("abort", () => resolve(), { once: true });
      }),
  );
  const client = {
    query: async () => [{ id: sourceId, binding: JSON.stringify(binding) }],
    mutation: async (_ref: unknown, input: { status?: string }) => {
      if (input.status) statuses.push(input.status);
    },
  } as unknown as InternalClient;
  const read = vi.fn(async (): Promise<{ dataSourceId: string } | null> => ({
    dataSourceId: sourceId,
  }));
  const ctx = {
    metadata: {
      getDataTable: read,
      getDataSource: async () => ({
        kind: "convex",
        config: {
          sourceBindingVersion: "convex-v1",
          binding: JSON.stringify(binding),
        },
      }),
    },
  } as unknown as HostContext;
  const live = convexSources(client, "w", ctx);
  refresh.mockImplementation(async ({ context }: { context: HostContext }) => {
    const update = context.convexUpdate!;
    frames.push(update.frame.fields.map((f) => f.name));
    if (update.review) binding = JSON.parse(update.review.binding);
    live.prune();
    return { status: "ready" };
  });
  return {
    live,
    saved: () => binding,
    streams,
    frames,
    statuses,
    read,
    edit: (path: string) => {
      binding = { ...binding, query: { ...query, path } };
      live.prune();
    },
  };
}
it("applies selections on one stream, retries a failed cleanup read, and accepts later reviews", async () => {
  const { live, streams, frames, statuses, read } = fixture();
  await live.restore();
  const stream = streams[0]!;
  stream.emit([{ count: 1, region: "West" }]);
  await flush();
  expect(statuses.at(-1)).toBe("review");
  const request = {
    sourceId,
    signature: inspectRows([{ count: 1, region: "West" }]).signature,
    previous: signature,
    selected: [...columns, { name: "region", type: "string" }],
  };
  read.mockRejectedValueOnce(new Error("metadata unavailable"));
  await live.handle(request);
  await flush();
  expect(statuses.at(-1)).toBe("error");
  expect(stream.signal.aborted).toBe(false);
  stream.emit([{ count: 2, region: "East" }]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(statuses.at(-1)).toBe("live");
  expect(frames.at(-1)).toEqual(["count", "region"]);
  await expect(live.handle(request)).rejects.toThrow("expired");
  const next = [{ count: 3, region: "East", ok: true }];
  stream.emit(next);
  await flush();
  await live.handle({
    ...request,
    previous: request.signature,
    signature: inspectRows(next).signature,
    selected: [...request.selected, { name: "ok", type: "boolean" }],
  });
  await flush();
  expect(streams).toHaveLength(1);
  expect(frames.at(-1)).toEqual(["count", "region", "ok"]);
  expect(statuses.at(-1)).toBe("live");
  await live.close();
});
it("retires a deleted table from publication cleanup without joining its own queue", async () => {
  const { live, streams, read } = fixture();
  await live.restore();
  const committed = gate(),
    remove = gate();
  refresh.mockImplementationOnce(async () => {
    committed.release();
    await remove.promise;
    live.prune();
    return { status: "ready" };
  });
  streams[0]!.emit(rows);
  await committed.promise;
  read.mockResolvedValue(null);
  remove.release();
  await flush();
  expect(streams[0]!.signal.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(60000);
  expect(streams).toHaveLength(1);
  await live.close();
});
it("does not wait for a hung preview or a connecting stream on close", async () => {
  const { live, streams } = fixture();
  await live.restore();
  let preview!: AbortSignal;
  vi.mocked(firstResult).mockImplementationOnce((_query, _hosts, signal) => {
    preview = signal;
    return new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
    });
  });
  const pending = live.handle(query);
  await live.close();
  await expect(pending).rejects.toThrow();
  expect(preview.aborted).toBe(true);
  expect(streams[0]!.signal.aborted).toBe(true);
  await vi.runAllTimersAsync();
  expect(streams).toHaveLength(1);
});
it("bounds shutdown during first import even if the writer ignores cancellation", async () => {
  const { live, streams } = fixture();
  vi.mocked(firstResult).mockResolvedValueOnce(inspectRows(rows));
  const publishing = gate(),
    finish = gate();
  refresh.mockImplementationOnce(async () => {
    publishing.release();
    await finish.promise;
    return { status: "ready" };
  });
  const imported = live.handle({ ...query, selected: columns, signature });
  await publishing.promise;
  const closed = live.close();
  await vi.advanceTimersByTimeAsync(2000);
  await closed;
  await expect(live.handle(query)).rejects.toThrow();
  finish.release();
  await expect(imported).rejects.toThrow();
  expect(streams).toHaveLength(0);
});
it("retries disconnects and read failures with backoff and ignores stale callbacks", async () => {
  const { live, streams, statuses, frames, read } = fixture();
  await live.restore();
  const first = streams[0]!;
  first.emit(rows);
  await flush();
  expect(statuses.at(-1)).toBe("live");
  first.disconnect();
  await flush();
  expect(statuses.at(-1)).toBe("error");
  read.mockRejectedValueOnce(new Error("temporary"));
  await vi.advanceTimersByTimeAsync(1000);
  expect(streams).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(2000);
  expect(streams).toHaveLength(2);
  first.emit(rows);
  await flush();
  expect(frames).toHaveLength(1);
  streams[1]!.emit(rows);
  await flush();
  expect(statuses.at(-1)).toBe("live");
  streams[1]!.disconnect();
  await flush();
  await live.close();
  await vi.runAllTimersAsync();
  expect(streams).toHaveLength(2);
});

it("changes streams only when the persisted query changes, and retries a rejected publication", async () => {
  const { live, streams, edit, statuses, frames } = fixture();
  await live.restore();
  streams[0]!.emit(rows);
  await flush();
  edit("other:rows");
  await flush();
  expect(streams).toHaveLength(2);
  expect(streams[0]!.signal.aborted).toBe(true);
  expect(statuses.at(-1)).toBe("connecting");
  refresh.mockResolvedValueOnce({ status: "failed" });
  streams[1]!.emit(rows);
  await flush();
  expect(statuses.at(-1)).toBe("error");
  await vi.advanceTimersByTimeAsync(1000);
  expect(frames).toHaveLength(2);
  expect(statuses.at(-1)).toBe("live");
  expect(streams).toHaveLength(2);
  await live.close();
});

it("stops an idle subscription after a direct metadata deletion without host cleanup", async () => {
  const { live, streams, read } = fixture();
  await live.restore();
  streams[0]!.emit(rows);
  await flush();
  read.mockResolvedValue(null);
  await vi.advanceTimersByTimeAsync(30000);
  expect(streams[0]!.signal.aborted).toBe(true);
  await live.close();
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps a legacy week refreshing until review, and holds invalid dates for a reverse review", async () => {
  const weeks = [{ week: "2026-10-26" }];
  const signature = inspectRows(weeks).signature;
  const { live, streams, saved, frames, statuses } = fixture({
    query,
    tableId,
    signature,
    columns: [{ name: "week", type: "string" }],
  });
  await live.restore();
  const stream = streams[0]!;
  async function apply(type: string, previousType: string) {
    expect(statuses.at(-1)).toBe("review");
    expect(await live.handle({ sourceId })).toMatchObject({
      columns: [{ name: "week", type, previousType, selected: true }],
    });
    expect(
      await live.handle({
        sourceId,
        previous: signature,
        signature,
        selected: [{ name: "week", type }],
      }),
    ).toEqual({ tableId });
    await flush();
    expect(saved().columns[0]?.type).toBe(type);
    expect(statuses.at(-1)).toBe("live");
  }
  stream.emit(weeks);
  await flush();
  expect(frames).toHaveLength(1);
  await apply("date", "string");
  stream.emit([{ week: null }]);
  await flush();
  expect(statuses.at(-1)).toBe("live");
  expect(frames).toHaveLength(3);
  stream.emit([...weeks, { week: "pending" }]);
  await flush();
  expect(frames).toHaveLength(3);
  await apply("string", "date");
  expect(frames).toHaveLength(4);
  expect(streams).toHaveLength(1);
  await live.close();
});
