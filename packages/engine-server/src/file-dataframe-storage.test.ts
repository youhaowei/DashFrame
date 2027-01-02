import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  Float64,
  Table,
  tableFromIPC,
  tableToIPC,
  Utf8,
  vectorFromArray,
} from "apache-arrow";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { FileDataFrameStorage } from "./file-dataframe-storage";

/** Arrow IPC bytes for one Float64 `value` column. */
function float64Ipc(values: number[]) {
  return tableToIPC(
    new Table({ value: vectorFromArray(values, new Float64()) }),
  );
}

describe("FileDataFrameStorage", () => {
  const roots: string[] = [];

  /** A fresh, not-yet-created frames directory under a removed-after temp root. */
  async function framesDirectory() {
    const root = await mkdtemp(path.join(tmpdir(), "dashframe-frames-"));
    roots.push(root);
    return path.join(root, "frames");
  }

  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(
      roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
    );
  });

  it("persists standalone batches as one restart-compatible IPC stream", async () => {
    const directory = await framesDirectory();
    const id = "11111111-1111-4111-8111-111111111111";
    let pulls = 0;
    const batches = (async function* () {
      for (let start = 0; start < 25_001; start += 2048) {
        pulls += 1;
        const values = Array.from(
          { length: Math.min(2048, 25_001 - start) },
          (_, index) => start + index,
        );
        yield float64Ipc(values);
      }
    })();

    await new FileDataFrameStorage(directory).saveBatches(id, batches);
    expect(pulls).toBe(13);

    const restarted = new FileDataFrameStorage(directory);
    const table = await tableFromIPC(restarted.stream(id));
    expect(table.numRows).toBe(25_001);
    expect(table.getChild("value")?.get(25_000)).toBe(25_000);

    let batchRows = 0;
    let batchCount = 0;
    for await (const payload of restarted.loadBatches(id)) {
      batchRows += tableFromIPC(payload).numRows;
      batchCount += 1;
    }
    expect(batchRows).toBe(25_001);
    expect(batchCount).toBe(13);
  });

  it("keeps the previous generation when incremental persistence fails", async () => {
    const directory = await framesDirectory();
    const storage = new FileDataFrameStorage(directory);
    const id = "11111111-1111-4111-8111-111111111111";
    const original = float64Ipc([7]);
    await storage.save(id, original);

    const failing = (async function* () {
      yield float64Ipc([1, 2]);
      throw new Error("provider failed");
    })();
    await expect(storage.saveBatches(id, failing)).rejects.toThrow(
      "provider failed",
    );
    expect(await storage.load(id)).toEqual(original);
    expect(
      (await readdir(directory)).filter((entry) => entry.endsWith(".tmp")),
    ).toEqual([]);
  });

  it("rejects schema drift without replacing the previous generation", async () => {
    const storage = new FileDataFrameStorage(await framesDirectory());
    const id = "11111111-1111-4111-8111-111111111111";
    const original = float64Ipc([7]);
    await storage.save(id, original);
    const drifting = (async function* () {
      yield float64Ipc([1]);
      yield tableToIPC(
        new Table({ value: vectorFromArray(["wrong"], new Utf8()) }),
      );
    })();

    await expect(storage.saveBatches(id, drifting)).rejects.toThrow(
      "schema does not match",
    );
    expect(await storage.load(id)).toEqual(original);
  });

  it("survives recreation against the same project directory", async () => {
    const directory = await framesDirectory();
    const id = "11111111-1111-4111-8111-111111111111";
    const bytes = new Uint8Array([1, 2, 3, 4]);

    await new FileDataFrameStorage(directory).save(id, bytes);
    const restarted = new FileDataFrameStorage(directory);

    expect(await restarted.load(id)).toEqual(bytes);
    expect(await restarted.exists(id)).toBe(true);
    expect(await restarted.list()).toEqual([id]);
    expect(await restarted.getUsage()).toEqual({ count: 1, totalBytes: 4 });
  });

  it("ignores a frame deleted after usage enumeration", async () => {
    const directory = await framesDirectory();
    const storage = new FileDataFrameStorage(directory);
    const id = "11111111-1111-4111-8111-111111111111";
    await storage.save(id, new Uint8Array([1, 2, 3, 4]));
    vi.spyOn(storage, "list").mockImplementationOnce(async () => {
      await rm(path.join(directory, `${id}.arrow`));
      return [id];
    });

    await expect(storage.getUsage()).resolves.toEqual({
      count: 0,
      totalBytes: 0,
    });
  });

  it("rejects ids that could escape the storage directory", async () => {
    const storage = new FileDataFrameStorage(await framesDirectory());

    await expect(storage.save("../escape", new Uint8Array())).rejects.toThrow(
      "Invalid DataFrame id",
    );
  });
});
