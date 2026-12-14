import { it, expect, vi } from "vite-plus/test";
import { tableFromIPC } from "apache-arrow";
import { inspectRows, project, subscribe, watchQuery } from "./index";

const query = {
  url: "http://127.0.0.1:35892",
  path: "datasets:rows",
  args: { name: "weekly" },
};
it("projects reviewed fields before Arrow and metadata, retaining nulls and primitive types", () => {
  const snapshot = inspectRows([
    { name: "2025-01-01", count: 2, ok: true, secret: "hidden" },
    { name: null, count: 0, ok: false },
  ]);
  const columns = snapshot.columns
    .slice(0, 3)
    .map(({ name, type }) => ({ name, type }));
  const frame = project(snapshot, columns, "table");
  const table = tableFromIPC(frame.arrowBuffer);
  expect(table.toArray().map((row) => row.toJSON())).toEqual([
    { name: "2025-01-01", count: 2, ok: true },
    { name: null, count: 0, ok: false },
  ]);
  expect(JSON.stringify(frame.fields)).not.toContain("secret");
  const next = inspectRows([{ count: 1, newField: "ignored" }]);
  expect(next.signature).not.toBe(snapshot.signature);
  expect(
    tableFromIPC(project(next, columns, "table").arrowBuffer)
      .get(0)
      ?.toJSON(),
  ).toEqual({ name: null, count: 1, ok: null });
  expect(() =>
    project(inspectRows([{ count: "oops" }]), columns, "table"),
  ).toThrow();
  expect(
    tableFromIPC(project(inspectRows([]), columns, "table").arrowBuffer)
      .numRows,
  ).toBe(0);
});
it("blocks private destinations outside the exact allowed port", async () => {
  await expect(
    subscribe(query, new Set(["127.0.0.1:443"]), vi.fn(), vi.fn()),
  ).rejects.toThrow(/private/);
});
it("retains the last good snapshot through disconnect and invalid updates, then resumes", async () => {
  let emit!: (value: unknown) => void, disconnect!: () => void;
  const close = vi.fn(async () => {});
  let last = 0;
  const error = vi.fn(async () => {});
  const stop = watchQuery(
    query,
    new Set(),
    async (value) => {
      const rows = inspectRows(value);
      project(rows, [{ name: "count", type: "number" }], "t");
      last = Number(rows.rows[0]?.count);
    },
    error,
    async (_query, _allowed, update, fail) => {
      emit = update;
      disconnect = fail;
      return close;
    },
  );
  emit([{ count: 3 }]);
  disconnect();
  await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(1));
  emit([{ count: "bad" }]);
  await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(2));
  expect(last).toBe(3);
  emit([{ count: 4 }]);
  await stop();
  expect(last).toBe(4);
  expect(close).toHaveBeenCalledTimes(1);
});
it("retries a failed initial connection and cancels retries on shutdown", async () => {
  vi.useFakeTimers();
  try {
    const connect = vi.fn(async () => {
      throw new Error("DNS unavailable");
    });
    const error = vi.fn(async () => {});
    const stop = watchQuery(query, new Set(), vi.fn(), error, connect);
    await vi.advanceTimersByTimeAsync(1000);
    expect(error).toHaveBeenCalledTimes(2);
    await stop();
    await vi.runAllTimersAsync();
    expect(connect).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
