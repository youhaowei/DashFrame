import { expect, it, vi } from "vite-plus/test";

import { loadTableOnce } from "./load-table-once";

it("retries a failed load once for everyone who waited on it", async () => {
  let loaded = false;
  const load = vi
    .fn<() => Promise<void>>()
    .mockRejectedValueOnce(new Error("aborted"))
    .mockImplementation(async () => {
      loaded = true;
    });
  const scope = {};
  const read = () =>
    loadTableOnce({ hasTable: () => loaded }, scope, "frame", load);

  const results = await Promise.allSettled([read(), read(), read()]);

  expect(results.map(({ status }) => status)).toEqual([
    "rejected",
    "fulfilled",
    "fulfilled",
  ]);
  expect(load).toHaveBeenCalledTimes(2);
});
