import { MAX_LOCAL_ARROW_BYTES, type UUID } from "@dashframe/types";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { ingestLocalDataFrame } from "./data-frames";

const { mockMutate } = vi.hoisted(() => ({
  mockMutate: vi.fn(),
}));

vi.mock("@/data/host", () => ({
  requestHost: (operation: string, args: unknown) =>
    mockMutate(operation, args),
}));

const DATA_FRAME_ID = "10000000-0000-4000-8000-000000000001" as UUID;
const DATA_TABLE_ID = "10000000-0000-4000-8000-000000000002" as UUID;

describe("server-owned DataFrame access", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("hands local Arrow bytes to the narrow onboarding mutation", async () => {
    mockMutate.mockResolvedValue({
      dataFrameId: DATA_FRAME_ID,
      rowCount: 2,
      columnCount: 1,
    });

    await ingestLocalDataFrame(DATA_TABLE_ID, new Uint8Array([1, 2, 3]), "id");

    expect(mockMutate).toHaveBeenCalledWith("ingestLocalDataFrame", {
      dataTableId: DATA_TABLE_ID,
      operationId: expect.any(String),
      arrow: new Uint8Array([1, 2, 3]),
      primaryKey: "id",
    });
  });

  it("forwards replacement metadata and the expected prior pointer", async () => {
    const replacement = {
      expectedDataFrameId: DATA_FRAME_ID,
      name: "Orders v2",
      table: "orders-v2.csv",
      sourceSchema: { columns: [], version: 1, lastSyncedAt: 1 },
      fields: [],
      metrics: [],
    };
    mockMutate.mockResolvedValue({ dataFrameId: DATA_FRAME_ID });

    await ingestLocalDataFrame(
      DATA_TABLE_ID,
      new Uint8Array([1, 2, 3]),
      undefined,
      replacement,
    );

    expect(mockMutate).toHaveBeenCalledWith("ingestLocalDataFrame", {
      dataTableId: DATA_TABLE_ID,
      operationId: expect.any(String),
      arrow: new Uint8Array([1, 2, 3]),
      primaryKey: undefined,
      replacement,
    });
  });

  it("rejects oversized encoded Arrow before transport", async () => {
    const oversized = {
      byteLength: MAX_LOCAL_ARROW_BYTES + 1,
    } as Uint8Array;

    await expect(
      ingestLocalDataFrame(DATA_TABLE_ID, oversized),
    ).rejects.toThrow(
      "This file is too large to store once imported (limit 250MB).",
    );
    expect(mockMutate).not.toHaveBeenCalled();
  });
});
