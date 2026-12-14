import { it, expect, vi } from "vite-plus/test";
import {
  inspectRows,
  subscribe,
  watchQuery,
} from "@dashframe/connector-convex";
import type { InternalClient } from "@dashframe/convex-local";
import type { HostContext } from "./host/context";
import { convexSources } from "./convex-sources";

const { connect, refresh } = vi.hoisted(() => ({
  connect: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("./host/data-fetch/production", () => ({
  createProductionFetchExecutor: () => refresh,
}));
vi.mock("@dashframe/connector-convex", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@dashframe/connector-convex")>();
  return {
    ...actual,
    subscribe: vi.fn(),
    watchQuery: vi.fn((...args: Parameters<typeof watchQuery>) =>
      actual.watchQuery(args[0], args[1], args[2], args[3], connect),
    ),
  };
});
const query = { url: "http://127.0.0.1:3210", path: "datasets:rows", args: {} };
const rows = [{ count: 1 }];
const signature = inspectRows(rows).signature;
const columns = [{ name: "count", type: "number" }];
function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
it("deleting a table inside publication cleanup unsubscribes without waiting on the caller", async () => {
  let emit!: (value: unknown) => void;
  const close = vi.fn(async () => {});
  connect.mockImplementationOnce(async (_q, _hosts, update) => {
    emit = update;
    return close;
  });
  const client = {
    query: async () => [
      {
        id: "s",
        binding: JSON.stringify({ query, columns, signature, tableId: "t" }),
      },
    ],
  } as unknown as InternalClient;
  let deleted = false;
  const ctx = {
    metadata: {
      getDataTable: async () => (deleted ? null : { dataSourceId: "s" }),
      getDataSource: async () => null,
    },
  } as unknown as HostContext;
  const live = convexSources(client, "w", ctx);
  const committed = gate(),
    remove = gate(),
    finished = gate();
  refresh.mockImplementationOnce(async () => {
    committed.release();
    await remove.promise;
    await live.prune();
    finished.release();
    return { status: "ready" };
  });
  await live.restore();
  emit(rows);
  await committed.promise;
  deleted = true;
  remove.release();
  await finished.promise;
  await live.close();
  expect(close).toHaveBeenCalledOnce();
});
it("close drains a first publication and prevents a late subscription", async () => {
  vi.mocked(watchQuery).mockClear();
  vi.mocked(subscribe).mockImplementationOnce(async (_q, _hosts, update) => {
    update(rows);
    return async () => {};
  });
  let sourceId: string | undefined;
  const client = {
    mutation: async (_op: unknown, input: { id: string }) => {
      sourceId = input.id;
    },
  } as unknown as InternalClient;
  const ctx = {
    metadata: {
      getDataTable: async () => ({ dataSourceId: sourceId }),
      getDataSource: async () => null,
    },
  } as unknown as HostContext;
  const live = convexSources(client, "w", ctx);
  const publishing = gate(),
    finish = gate();
  refresh.mockImplementationOnce(async () => {
    publishing.release();
    await finish.promise;
    return { status: "ready" };
  });
  const imported = live.handle({ ...query, selected: columns, signature });
  await publishing.promise;
  const order: string[] = [];
  const closed = live.close().then(() => order.push("closed"));
  await expect(live.handle(query)).rejects.toThrow("closed");
  finish.release();
  await imported;
  order.push("imported");
  await closed;
  expect(order).toEqual(["imported", "closed"]);
  expect(watchQuery).not.toHaveBeenCalled();
});
